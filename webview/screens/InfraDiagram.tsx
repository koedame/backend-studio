import { useState, useEffect, useMemo, type ReactNode } from "react";
import { Boxes, Network, HardDrive, Loader, X, ArrowUp, ShieldAlert } from "lucide-react";
import type { ScreenProps, Semantic } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice } from "../ui";
import { DiagramCanvas, DiagramNode, NODE_CHAR_W, wrapLines, type Edge, type Placed } from "../diagram";
import { layoutNested, INFRA_OPTIONS, type NestedGroup, type NestedLayout, type LayoutNode } from "../erd-layout";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";
import { notCheckedText } from "../online";
import { imageKey, worstSeverity, type ImageVulns } from "../image-vuln";

type ServiceStatus = "running" | "stopped" | "unknown" | "absent";
interface InfraService {
  name: string;
  image: string;
  ports: string[];
  dependsOn: string[];
  networks: string[];
  volumes: string[];
  profiles: string[];
  status: ServiceStatus;
}
interface InfraVolume {
  name: string;
  size?: string;
}
interface InfraGraph {
  services: InfraService[];
  networks: string[];
  volumes: InfraVolume[];
}
/** Async overlay: which services are up, and per-volume disk usage. `absent` =
 *  no container exists (declared in compose but not created), which is why the
 *  diagram can show more services than the Docker resource list has containers. */
interface InfraRuntime {
  services: Record<string, ServiceStatus>;
  volumes: Record<string, string>;
}
type Bump = "major" | "minor" | "patch" | "";
/** Async overlay: newer Docker Hub tags for service base images, keyed by service.
 *  `available:false` = every probe failed (offline) → "unknown", not "all current".
 *  Only services with a real newer tag appear (built / non-Hub images are absent). */
interface ImageUpdates {
  available: boolean;
  updates: Record<string, { tag: string; bump: Bump }>;
}

// Node dimensions are derived from content (not fixed) so a long image name or
// volume name is never clipped — the box grows, and very long strings wrap to
// more lines rather than overflowing. Heights are estimated to match the wrapped
// HTML so the layout doesn't overlap the nodes it places.
const CHAR = NODE_CHAR_W;
const NODE_PAD = 26; // horizontal text padding inside a service node
const MIN_W = 200,
  MAX_W = 360;
const HEAD_H = 24,
  META_LINE = 17,
  SVC_VPAD = 22,
  CHIP_ROW = 26;
const VOL_PAD = 22,
  VOL_ICON = 20,
  VOL_MIN_W = 160,
  VOL_MAX_W = 300;

const portsText = (s: InfraService) => s.ports.join(", ") || "—";

const serviceWidth = (s: InfraService) => {
  const longest = Math.max(s.name.length + 5, s.image.length, portsText(s).length);
  return Math.min(MAX_W, Math.max(MIN_W, Math.round(longest * CHAR) + NODE_PAD));
};
const serviceHeight = (s: InfraService) => {
  const innerW = serviceWidth(s) - NODE_PAD;
  const lines = wrapLines(s.image || "—", innerW) + wrapLines(portsText(s), innerW);
  return SVC_VPAD + HEAD_H + lines * META_LINE + (s.networks.length > 1 ? CHIP_ROW : 0);
};
const volumeWidth = (v: InfraVolume) =>
  Math.min(VOL_MAX_W, Math.max(VOL_MIN_W, Math.round((v.name.length + 2) * CHAR) + VOL_PAD + VOL_ICON));
const volumeHeight = (v: InfraVolume) => {
  const nameLines = wrapLines(v.name, volumeWidth(v) - VOL_PAD - VOL_ICON);
  return 20 + nameLines * META_LINE + META_LINE; // pads + name line(s) + meta row
};

const statusColor = (s: ServiceStatus): Semantic => (s === "running" ? "green" : s === "stopped" ? "red" : "slate");

export function InfraDiagram({ screen, tabs, context }: ScreenProps) {
  // Two-phase: structure from compose.yml renders instantly; the live overlay
  // (docker ps / system df) loads asynchronously and fills in status + sizes.
  const graph = useAsync(() => request<InfraGraph>("infra.graph"), []);
  const runtime = useAsync(() => request<InfraRuntime>("infra.runtime"), []);
  const overlay = runtime.status === "ready" ? runtime.data : undefined;
  // Third async overlay (off the render path, like runtime): newer base-image tags
  // from Docker Hub. Doesn't re-layout — only adds a marker to the placed nodes.
  const imageState = useAsync(() => request<ImageUpdates>("infra.imageUpdates"), []);
  const images = imageState.status === "ready" ? imageState.data : undefined;
  // Fourth overlay: base-image vulnerabilities from a local scanner (keyed by
  // image, looked up via the service's image). Unavailable → no badges, no claim.
  const vulnState = useAsync(() => request<ImageVulns>("image.vulns"), []);
  const vulns = vulnState.status === "ready" ? vulnState.data : undefined;

  return (
    <ScreenFrame
      screen={screen}
      tabs={tabs}
      context={context}
      actions={
        <>
          {runtime.status === "loading" && (
            <span className="infra-runtime-loading">
              <Loader size={12} /> {t("infra.runtimeLoading")}
            </span>
          )}
          {imageState.status === "loading" && (
            <span className="infra-img-checking">
              <ArrowUp size={12} /> {t("infra.imageChecking")}
            </span>
          )}
          {images && !images.available && (
            <span className="infra-img-unavail" title={notCheckedText("infra.imageUnavailable")}>
              <ArrowUp size={12} /> {notCheckedText("infra.imageUnavailable.short", true)}
            </span>
          )}
        </>
      }
    >
      {graph.status === "loading" && <Skeleton variant="diagram" />}
      {graph.status === "error" && <ErrorState message={graph.error} />}
      {graph.status === "ready" && graph.data.services.length === 0 && (
        <Notice icon={Network} color="slate" title={t("infra.empty.title")} message={t("infra.empty.hint")} />
      )}
      {graph.status === "ready" && graph.data.services.length > 0 && (
        <Graph graph={graph.data} runtime={overlay} images={images} vulns={vulns} />
      )}
    </ScreenFrame>
  );
}

function Graph({
  graph,
  runtime,
  images,
  vulns,
}: {
  graph: InfraGraph;
  runtime?: InfraRuntime;
  images?: ImageUpdates;
  vulns?: ImageVulns;
}) {
  // A network is drawn as a box enclosing its member services (membership =
  // containment). A service on several networks sits in its first network's box
  // and shows the others as chips. Volumes are attached nodes (mounts).
  //
  // Placement uses the same layered engine as the ERD (hierarchical: services
  // are laid out inside their network box by their depends_on graph, cross-network
  // edges minimized) so a large compose reads cleanly instead of as one long row.
  const groups = useMemo(() => {
    const networks = graph.networks.length ? graph.networks : ["default"];
    const byNet = networks
      .map((net) => ({ net, services: graph.services.filter((s) => (s.networks[0] ?? networks[0]) === net) }))
      .filter((g) => g.services.length);
    const grouped = new Set(byNet.flatMap((g) => g.services.map((s) => s.name)));
    const orphans = graph.services.filter((s) => !grouped.has(s.name));
    if (orphans.length) byNet.push({ net: networks[0], services: orphans });
    return byNet;
  }, [graph]);

  const edges: Edge[] = useMemo(
    () => [
      ...graph.services.flatMap((s) => s.dependsOn.map((d) => ({ from: `svc:${s.name}`, to: `svc:${d}` }))),
      ...graph.services.flatMap((s) => s.volumes.map((v) => ({ from: `svc:${s.name}`, to: `vol:${v}` }))),
    ],
    [graph],
  );

  // Lay out asynchronously (the layout returns a Promise); positions depend only on the
  // structure, so the live runtime overlay re-renders without re-laying-out.
  const [layout, setLayout] = useState<NestedLayout | null>(null);
  useEffect(() => {
    const nestedGroups: NestedGroup[] = groups.map((g) => ({
      id: `net:${g.net}`,
      children: g.services.map((s) => ({ id: `svc:${s.name}`, w: serviceWidth(s), h: serviceHeight(s) })),
    }));
    const loose: LayoutNode[] = graph.volumes.map((v) => ({
      id: `vol:${v.name}`,
      w: volumeWidth(v),
      h: volumeHeight(v),
    }));
    let alive = true;
    layoutNested(nestedGroups, loose, edges, INFRA_OPTIONS).then((r) => {
      if (alive) setLayout(r);
    });
    return () => {
      alive = false;
    };
  }, [groups, edges, graph.volumes]);

  // Single-click highlights; double-click opens the detail panel below the canvas.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);

  if (!layout) return <Skeleton variant="diagram" />;
  const placed = new Map<string, Placed>([...layout.nodes, ...layout.loose]);

  return (
    <div className="infra-layout">
      <div className="infra-diagram-area">
        <DiagramCanvas
          width={layout.width}
          height={layout.height}
          edges={edges}
          placed={placed}
          selected={selectedId}
          onSelectedChange={(id) => {
            setSelectedId(id);
            if (id === null) setDetailId(null);
          }}
          onActivate={setDetailId}
          fitOnMount
        >
          {groups.map((g) => {
            const box = layout.groups.get(`net:${g.net}`);
            if (!box) return null;
            return (
              <div
                className="infra-net-box"
                key={`box:${g.net}`}
                style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
              >
                <span className="infra-net-label">
                  <Network size={11} color="var(--green)" /> {g.net}
                  <span className="infra-net-kind">{t("infra.network")}</span>
                </span>
              </div>
            );
          })}
          {graph.services.map((s) => {
            const place = placed.get(`svc:${s.name}`);
            if (!place) return null;
            const status = runtime?.services[s.name] ?? s.status;
            const color = statusColor(status);
            const absent = status === "absent";
            const extraNets = s.networks.slice(1);
            const upd = images?.updates[s.name];
            const vc = vulns?.vulns?.[imageKey(s.image)];
            const worst = vc ? worstSeverity(vc) : null;
            return (
              <DiagramNode key={`svc:${s.name}`} place={place}>
                <div className={absent ? "infra-node absent" : "infra-node"} style={{ borderColor: `var(--${color})` }}>
                  <div className="infra-node-head">
                    <Boxes size={14} color="var(--blue)" />
                    <span className="infra-node-name">{s.name}</span>
                    {s.profiles.length > 0 && (
                      <span className="infra-profile-tag" title={t("infra.profileHint")}>
                        {s.profiles.join(",")}
                      </span>
                    )}
                    <span className="infra-head-right">
                      {worst && vc && (
                        <span
                          className={`infra-img-vuln pkg-sev-${worst}`}
                          title={t("image.vuln.detail", {
                            c: vc.critical,
                            h: vc.high,
                            m: vc.medium,
                            l: vc.low,
                            u: vc.unknown,
                          })}
                        >
                          <ShieldAlert size={11} />
                          {vc.total}
                        </span>
                      )}
                      {upd && (
                        <span
                          className={`infra-img-update pkg-bump-${upd.bump}`}
                          title={t("infra.imageUpdate", { tag: upd.tag, bump: t(`packages.outdated.${upd.bump}`) })}
                        >
                          <ArrowUp size={11} />
                        </span>
                      )}
                      {absent ? (
                        <span className="infra-absent-tag">{t("infra.notCreated")}</span>
                      ) : (
                        <span className="dot" style={{ background: `var(--${color})` }} />
                      )}
                    </span>
                  </div>
                  <div className="infra-node-meta mono">{s.image}</div>
                  <div className="infra-node-meta mono muted">{portsText(s)}</div>
                  {extraNets.length > 0 && (
                    <div className="infra-chips">
                      {extraNets.map((n) => (
                        <span className="chip" style={{ color: "var(--green)" }} key={`n:${n}`}>
                          <Network size={10} /> {n}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </DiagramNode>
            );
          })}
          {graph.volumes.map((v) => {
            const place = placed.get(`vol:${v.name}`);
            if (!place) return null;
            const size = runtime?.volumes[v.name] ?? v.size;
            return (
              <DiagramNode key={`vol:${v.name}`} place={place}>
                <div className="infra-res" style={{ borderColor: "var(--purple)" }}>
                  <div className="infra-res-head">
                    <HardDrive size={13} color="var(--purple)" />
                    <span className="mono infra-res-name">{v.name}</span>
                  </div>
                  <div className="infra-res-meta">
                    {size && <span className="infra-res-size mono">{size}</span>}
                    <span className="infra-res-kind">{t("infra.volume")}</span>
                  </div>
                </div>
              </DiagramNode>
            );
          })}
        </DiagramCanvas>
      </div>
      {detailId ? (
        <InfraDetailPanel
          id={detailId}
          graph={graph}
          runtime={runtime}
          images={images}
          vulns={vulns}
          onClose={() => setDetailId(null)}
        />
      ) : (
        <div className="infra-detail-hint">{t("infra.detail.hint")}</div>
      )}
    </div>
  );
}

/** Detail panel below the diagram for the double-clicked service or volume — full,
 *  selectable text (no truncation), like the ERD's detail panel. */
function InfraDetailPanel({
  id,
  graph,
  runtime,
  images,
  vulns,
  onClose,
}: {
  id: string;
  graph: InfraGraph;
  runtime?: InfraRuntime;
  images?: ImageUpdates;
  vulns?: ImageVulns;
  onClose: () => void;
}) {
  if (id.startsWith("svc:")) {
    const s = graph.services.find((x) => x.name === id.slice(4));
    if (!s) return null;
    const status = runtime?.services[s.name] ?? s.status;
    const upd = images?.updates[s.name];
    const vc = vulns?.vulns?.[imageKey(s.image)];
    const worst = vc ? worstSeverity(vc) : null;
    return (
      <DetailShell icon={<Boxes size={14} color="var(--blue)" />} title={s.name} onClose={onClose}>
        <Row k={t("infra.detail.status")}>
          <StatusPill status={status} />
        </Row>
        <Row k={t("infra.detail.image")} mono>
          {s.image || "—"}
        </Row>
        {upd && (
          <Row k={t("infra.detail.imageLatest")}>
            <span className={`infra-img-latest pkg-bump-${upd.bump}`}>
              <ArrowUp size={12} />
              {upd.tag}
              <span className="infra-img-bump">{t(`packages.outdated.${upd.bump}`)}</span>
            </span>
          </Row>
        )}
        {worst && vc && (
          <Row k={t("infra.detail.vulns")}>
            <span className={`infra-img-vuln pkg-sev-${worst}`}>
              <ShieldAlert size={12} />
              {t("image.vuln.detail", { c: vc.critical, h: vc.high, m: vc.medium, l: vc.low, u: vc.unknown })}
            </span>
          </Row>
        )}
        <Row k={t("infra.detail.ports")} mono>
          {s.ports.length ? s.ports.join(", ") : "—"}
        </Row>
        <Row k={t("infra.detail.networks")}>{s.networks.length ? s.networks.join(", ") : "—"}</Row>
        <Row k={t("infra.detail.dependsOn")} mono>
          {s.dependsOn.length ? s.dependsOn.join(", ") : "—"}
        </Row>
        <Row k={t("infra.detail.volumes")} mono>
          {s.volumes.length ? s.volumes.join(", ") : "—"}
        </Row>
        {s.profiles.length > 0 && (
          <Row k={t("infra.detail.profiles")} mono>
            {s.profiles.join(", ")}
          </Row>
        )}
      </DetailShell>
    );
  }
  const name = id.slice(4);
  const v = graph.volumes.find((x) => x.name === name);
  const size = runtime?.volumes[name] ?? v?.size;
  const mountedBy = graph.services.filter((s) => s.volumes.includes(name)).map((s) => s.name);
  return (
    <DetailShell icon={<HardDrive size={14} color="var(--purple)" />} title={name} onClose={onClose}>
      <Row k={t("infra.detail.size")} mono>
        {size || "—"}
      </Row>
      <Row k={t("infra.detail.mountedBy")} mono>
        {mountedBy.length ? mountedBy.join(", ") : "—"}
      </Row>
    </DetailShell>
  );
}

function DetailShell({
  icon,
  title,
  onClose,
  children,
}: {
  icon: ReactNode;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="infra-detail">
      <div className="infra-detail-head">
        {icon}
        <span className="infra-detail-title mono">{title}</span>
        <button type="button" className="infra-detail-close" onClick={onClose} aria-label="Close">
          <X size={14} />
        </button>
      </div>
      <dl className="infra-detail-body">{children}</dl>
    </div>
  );
}

function Row({ k, mono, children }: { k: string; mono?: boolean; children: ReactNode }) {
  return (
    <div className="infra-detail-row">
      <dt>{k}</dt>
      <dd className={mono ? "mono" : ""}>{children}</dd>
    </div>
  );
}

function StatusPill({ status }: { status: ServiceStatus }) {
  return (
    <span className={`infra-status infra-status-${status}`}>
      <span className="dot" style={{ background: `var(--${statusColor(status)})` }} />
      {t(`infra.status.${status}`)}
    </span>
  );
}
