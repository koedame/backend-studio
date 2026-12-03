import { useState } from "react";
import {
  Play,
  Square,
  RotateCcw,
  Container as ContainerIcon,
  Network,
  HardDrive,
  Layers,
  ArrowUp,
  ShieldAlert,
  ShieldOff,
  Server,
  TriangleAlert,
} from "lucide-react";
import type { ScreenProps } from "../screens";
import { ScreenFrame, StatusBadge, SearchBox, Skeleton, ErrorState, Notice } from "../ui";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";
import { notCheckedText, onlineChecksOff } from "../online";
import {
  imageKey,
  worstSeverity,
  type ImageUpdates,
  type ImageUpdate,
  type ImageVulns,
  type SeverityCounts,
} from "../image-vuln";

/** Where docker commands go (the current docker context, or DOCKER_HOST). */
interface DockerTarget {
  context: string;
  host: string;
  remote: boolean;
}

/** A stop / restart / create the user has asked for and not yet confirmed. */
interface PendingAction {
  kind: "stop" | "restart" | "up";
  name: string;
  /** Container id for stop / restart; absent for "up" (a service with no container). */
  id?: string;
}

interface Container {
  id: string;
  name: string;
  image: string;
  ports: string;
  state: string;
  status: string;
  cpu?: string;
  memory?: string;
  /** Present on "not created" rows: a compose service with no container yet. */
  profiles?: string[];
}
interface DockerNetwork {
  name: string;
  driver: string;
  scope: string;
}
interface DockerVolume {
  name: string;
  driver: string;
  mountpoint: string;
}
interface DockerImage {
  repository: string;
  tag: string;
  id: string;
  size: string;
}
interface Overview {
  containers: Container[];
  networks: DockerNetwork[];
  volumes: DockerVolume[];
  images: DockerImage[];
}

const isRunning = (c: Container) => c.state === "running" || c.status.startsWith("Up");

/** Base-image overlay badges next to an image ref: known vulnerabilities (red,
 *  by worst severity) and a newer Docker Hub tag (bump-coloured). Renders nothing
 *  when the image has neither (or the overlays haven't loaded / aren't matched). */
function ImageBadges({ imageRef, updates, vulns }: { imageRef: string; updates?: ImageUpdates; vulns?: ImageVulns }) {
  const k = imageKey(imageRef);
  const upd: ImageUpdate | undefined = updates?.updates?.[k];
  const counts: SeverityCounts | undefined = vulns?.vulns?.[k];
  const worst = counts ? worstSeverity(counts) : null;
  if (!upd && !worst) return null;
  return (
    <>
      {worst && counts && (
        <span
          className={`docker-img-vuln pkg-sev-${worst}`}
          title={t("image.vuln.detail", {
            c: counts.critical,
            h: counts.high,
            m: counts.medium,
            l: counts.low,
            u: counts.unknown,
          })}
        >
          <ShieldAlert size={10} />
          {t("image.vuln.badge", { n: counts.total })}
        </span>
      )}
      {upd && (
        <span
          className={`docker-img-update pkg-bump-${upd.bump}`}
          title={t("docker.imageUpdate", { tag: upd.tag, bump: t(`packages.outdated.${upd.bump}`) })}
        >
          <ArrowUp size={10} />
          {upd.tag}
        </span>
      )}
    </>
  );
}

export function DockerManager({ screen, tabs }: ScreenProps) {
  const [tick, setTick] = useState(0);
  const refresh = () => setTick((n) => n + 1);
  // keepPreviousData: a start/stop refreshes the data in place instead of
  // blinking the whole screen back to a skeleton on every action.
  const state = useAsync(() => request<Overview>("docker.overview"), [tick], { keepPreviousData: true });
  const data = state.status === "ready" ? state.data : null;
  // Base-image overlays (off the main render path, like the infra diagram):
  // newer Docker Hub tags and local-scanner vulnerabilities, keyed by imageKey.
  const updatesState = useAsync(() => request<ImageUpdates>("docker.imageUpdates"), []);
  const vulnState = useAsync(() => request<ImageVulns>("image.vulns"), []);
  const updates = updatesState.status === "ready" ? updatesState.data : undefined;
  const vulns = vulnState.status === "ready" ? vulnState.data : undefined;
  const [query, setQuery] = useState("");
  // Stop / restart / create change a running system — possibly on another machine
  // when the docker context points there — so they wait for a confirmation that
  // names the container and where it runs. Start is harmless and goes straight through.
  const [pending, setPending] = useState<PendingAction | null>(null);
  const targetState = useAsync(() => request<DockerTarget>("docker.target"), []);
  const target = targetState.status === "ready" ? targetState.data : undefined;

  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const setBusyFor = (id: string, on: boolean) =>
    setBusy((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  async function act(id: string, action: "start" | "stop" | "restart") {
    setBusyFor(id, true);
    try {
      await request("docker.action", { id, action });
    } finally {
      setBusyFor(id, false);
      refresh();
    }
  }

  // A "not created" service has no container id; bring it up via compose, which
  // creates + starts it. Keyed by `svc:<name>` so its busy state is independent.
  async function up(service: string) {
    const key = `svc:${service}`;
    setBusyFor(key, true);
    try {
      await request("docker.composeUp", { service });
    } finally {
      setBusyFor(key, false);
      refresh();
    }
  }

  function confirmPending() {
    if (!pending) return;
    const p = pending;
    setPending(null);
    if (p.kind === "up") void up(p.name);
    else if (p.id) void act(p.id, p.kind);
  }

  // Filter every resource list by name (and the obvious secondary field) so the
  // search box actually narrows the view; a list with no matches is hidden.
  const q = query.trim().toLowerCase();
  const has = (...parts: (string | undefined)[]) => !q || parts.some((p) => p?.toLowerCase().includes(q));
  const containers = data ? data.containers.filter((c) => has(c.name, c.image)) : [];
  const images = data ? data.images.filter((i) => has(i.repository, i.tag, i.id)) : [];
  const networks = data ? data.networks.filter((n) => has(n.name, n.driver)) : [];
  const volumes = data ? data.volumes.filter((v) => has(v.name, v.driver)) : [];
  const noMatch = Boolean(q) && containers.length + images.length + networks.length + volumes.length === 0;

  return (
    <ScreenFrame
      screen={screen}
      tabs={tabs}
      actions={<SearchBox placeholder={t("docker.search")} value={query} onChange={setQuery} />}
    >
      {target && (target.remote || target.context !== "default") && <TargetBanner target={target} />}
      {pending && (
        <ConfirmAction pending={pending} target={target} onCancel={() => setPending(null)} onConfirm={confirmPending} />
      )}
      {state.status === "loading" && <Skeleton />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {data && data.containers.length === 0 && (
        <Notice icon={ContainerIcon} color="slate" title={t("docker.empty.title")} message={t("docker.empty.hint")} />
      )}
      {data && data.containers.length > 0 && (
        <>
          {/* Scanner-off is an area-level fact (no Trivy/Grype on PATH): surface it
              once, above every panel, so the absence of vuln badges on the
              Containers list reads as "not scanned", never as "scanned, clean".
              vulns.available === false means the scan couldn't run, not no-vulns. */}
          {vulns && !vulns.available && (
            <div
              className="docker-scan-banner"
              title={onlineChecksOff() ? t("online.off") : t("image.vuln.noScanner.hint")}
            >
              <ShieldOff size={13} />
              <span>{onlineChecksOff() ? t("online.off.short") : t("image.vuln.noScanner")}</span>
            </div>
          )}
          {/* Same honesty for the newer-tag lookup: unavailable is "not checked", not "all
              current". When online checks are off the banner above already says so. */}
          {updates && !updates.available && !onlineChecksOff() && (
            <div className="docker-scan-banner" title={notCheckedText("infra.imageUnavailable")}>
              <ArrowUp size={13} />
              <span>{notCheckedText("infra.imageUnavailable.short", true)}</span>
            </div>
          )}
          {noMatch ? (
            <Notice
              icon={ContainerIcon}
              color="slate"
              title={t("docker.noMatch")}
              message={t("docker.noMatch.hint", { query })}
            />
          ) : (
            <>
              {containers.length > 0 && (
                <ContainersPanel
                  containers={containers}
                  busy={busy}
                  act={act}
                  ask={setPending}
                  updates={updates}
                  vulns={vulns}
                />
              )}
              {images.length > 0 && <ImagesPanel images={images} updates={updates} vulns={vulns} />}
              {networks.length > 0 && <NetworksPanel networks={networks} />}
              {volumes.length > 0 && <VolumesPanel volumes={volumes} />}
            </>
          )}
        </>
      )}
    </ScreenFrame>
  );
}

/** Names the machine docker commands go to, in warning colour when it is not local. */
function TargetBanner({ target }: { target: DockerTarget }) {
  return (
    <div
      className={`docker-target${target.remote ? " remote" : ""}`}
      data-docker-target={target.remote ? "remote" : "context"}
    >
      {target.remote ? <TriangleAlert size={13} /> : <Server size={13} />}
      <span>
        {target.remote
          ? t("docker.target.remote", { host: target.host, context: target.context })
          : t("docker.target.context", { context: target.context, host: target.host })}
      </span>
    </div>
  );
}

function ConfirmAction({
  pending,
  target,
  onCancel,
  onConfirm,
}: {
  pending: PendingAction;
  target?: DockerTarget;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const where = target?.remote ? target.host : t("docker.confirm.here");
  return (
    <div className="docker-confirm" role="alertdialog" data-docker-confirm={pending.kind}>
      <TriangleAlert size={14} />
      <span className="docker-confirm-text">{t(`docker.confirm.${pending.kind}`, { name: pending.name, where })}</span>
      <button type="button" className="btn-ghost" onClick={onCancel}>
        {t("docker.confirm.cancel")}
      </button>
      <button type="button" className="btn-danger" onClick={onConfirm}>
        {t(pending.kind === "up" ? "docker.confirm.up.go" : `docker.action.${pending.kind}`)}
      </button>
    </div>
  );
}

function ContainersPanel({
  containers,
  busy,
  act,
  ask,
  updates,
  vulns,
}: {
  containers: Container[];
  busy: ReadonlySet<string>;
  act: (id: string, action: "start" | "stop" | "restart") => void;
  ask: (p: PendingAction) => void;
  updates?: ImageUpdates;
  vulns?: ImageVulns;
}) {
  return (
    <div className="panel">
      <div className="panel-header">
        <ContainerIcon size={16} color="var(--orange)" />
        <span className="name">{t("docker.containers")}</span>
      </div>
      <table>
        <thead>
          <tr>
            <th>{t("docker.col.status")}</th>
            <th>{t("docker.col.name")}</th>
            <th>{t("docker.col.image")}</th>
            <th>{t("docker.col.ports")}</th>
            <th>{t("docker.col.cpu")}</th>
            <th>{t("docker.col.memory")}</th>
            <th>{t("docker.col.actions")}</th>
          </tr>
        </thead>
        <tbody>
          {containers.map((c) => {
            // "absent" = a compose service with no container yet (state set by the
            // host). It has no id, so there's nothing to start/stop/restart.
            const absent = c.state === "absent";
            const running = !absent && isRunning(c);
            const isBusy = busy.has(c.id);
            return (
              <tr key={c.id || `svc:${c.name}`}>
                <td>
                  {absent ? (
                    <StatusBadge color="slate" label={t("docker.status.notCreated")} />
                  ) : (
                    <StatusBadge
                      color={running ? "green" : "red"}
                      label={running ? t("docker.status.running") : t("docker.status.stopped")}
                    />
                  )}
                </td>
                <td>
                  {c.name}
                  {c.profiles && c.profiles.length > 0 && (
                    <span className="docker-profile-tag" title={t("docker.profileHint")}>
                      {c.profiles.join(", ")}
                    </span>
                  )}
                </td>
                <td className="muted mono">
                  <span className="docker-img-cell">
                    {c.image}
                    <ImageBadges imageRef={c.image} updates={updates} vulns={vulns} />
                  </span>
                </td>
                <td className="muted mono">{c.ports || "—"}</td>
                <td className="muted mono">{c.cpu || "—"}</td>
                <td className="muted mono">{c.memory ? c.memory.split(" / ")[0] : "—"}</td>
                <td>
                  {absent ? (
                    <button
                      type="button"
                      className="icon-btn"
                      title={t("docker.action.up")}
                      data-docker-action="up"
                      disabled={busy.has(`svc:${c.name}`)}
                      onClick={() => ask({ kind: "up", name: c.name })}
                    >
                      <Play size={13} />
                    </button>
                  ) : (
                    <>
                      {running ? (
                        <button
                          type="button"
                          className="icon-btn"
                          title={t("docker.action.stop")}
                          data-docker-action="stop"
                          disabled={isBusy}
                          onClick={() => ask({ kind: "stop", name: c.name, id: c.id })}
                        >
                          <Square size={13} />
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="icon-btn"
                          title={t("docker.action.start")}
                          disabled={isBusy}
                          onClick={() => act(c.id, "start")}
                        >
                          <Play size={13} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-btn"
                        title={t("docker.action.restart")}
                        data-docker-action="restart"
                        style={{ marginLeft: 4 }}
                        disabled={isBusy}
                        onClick={() => ask({ kind: "restart", name: c.name, id: c.id })}
                      >
                        <RotateCcw size={13} />
                      </button>
                    </>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ImagesPanel({
  images,
  updates,
  vulns,
}: {
  images: DockerImage[];
  updates?: ImageUpdates;
  vulns?: ImageVulns;
}) {
  return (
    <div className="panel">
      <div className="panel-header">
        <Layers size={16} color="var(--blue)" />
        <span className="name">{t("docker.images")}</span>
      </div>
      <table>
        <thead>
          <tr>
            <th>{t("docker.col.repository")}</th>
            <th>{t("docker.col.tag")}</th>
            <th>{t("docker.col.imageId")}</th>
            <th>{t("docker.col.size")}</th>
          </tr>
        </thead>
        <tbody>
          {images.map((im) => (
            <tr key={`${im.repository}:${im.tag}`}>
              <td className="mono">
                <span className="docker-img-cell">
                  {im.repository}
                  <ImageBadges imageRef={`${im.repository}:${im.tag}`} updates={updates} vulns={vulns} />
                </span>
              </td>
              <td className="muted mono">{im.tag}</td>
              <td className="muted mono">{im.id}</td>
              <td className="muted mono">{im.size}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function NetworksPanel({ networks }: { networks: DockerNetwork[] }) {
  return (
    <div className="panel">
      <div className="panel-header">
        <Network size={16} color="var(--green)" />
        <span className="name">{t("docker.networks")}</span>
      </div>
      <table>
        <thead>
          <tr>
            <th>{t("docker.col.itemName")}</th>
            <th>{t("docker.col.driver")}</th>
            <th>{t("docker.col.scope")}</th>
          </tr>
        </thead>
        <tbody>
          {networks.map((n) => (
            <tr key={n.name}>
              <td className="mono">{n.name}</td>
              <td className="muted mono">{n.driver}</td>
              <td className="muted mono">{n.scope}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function VolumesPanel({ volumes }: { volumes: DockerVolume[] }) {
  return (
    <div className="panel">
      <div className="panel-header">
        <HardDrive size={16} color="var(--purple)" />
        <span className="name">{t("docker.volumes")}</span>
      </div>
      <table>
        <thead>
          <tr>
            <th>{t("docker.col.itemName")}</th>
            <th>{t("docker.col.driver")}</th>
            <th>{t("docker.col.mountpoint")}</th>
          </tr>
        </thead>
        <tbody>
          {volumes.map((v) => (
            <tr key={v.name}>
              <td className="mono">{v.name}</td>
              <td className="muted mono">{v.driver}</td>
              <td className="muted mono">{v.mountpoint || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
