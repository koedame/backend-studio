import { useState, useEffect, useMemo, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import {
  Package,
  Box,
  FileJson,
  FileCode,
  Gem,
  Scale,
  Globe,
  Github,
  ExternalLink,
  ShieldAlert,
  ArrowUp,
} from "lucide-react";
import type { ScreenProps, Semantic } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice, StatusBadge, SearchBox } from "../ui";
import { DiagramCanvas, DiagramNode, type Edge } from "../diagram";
import { layoutGraph, DEP_GRAPH_OPTIONS, type ErdLayout } from "../erd-layout";
import { markVulnPaths, type GraphNode, type GraphEdge } from "../dep-graph";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";
import { onlineChecksOff } from "../online";
import { httpUrl } from "../safe-url";

export type Ecosystem = "npm" | "cargo" | "python" | "ruby" | "composer" | "go";
type DepType = "prod" | "dev" | "peer" | "optional" | "build" | "indirect";
type Resolution = "locked";
interface Dep {
  name: string;
  range: string;
  type: DepType;
}
export interface Manifest {
  path: string;
  ecosystem: Ecosystem;
  name: string;
  version: string;
  versionInherited?: boolean;
  resolution: Resolution;
  deps: Dep[];
}
interface InstalledInfo {
  version: string;
  description: string;
  license: string;
  homepage: string;
  repository: string;
  deps: { name: string; range: string }[];
}
type Installed = Record<string, InstalledInfo>;

// Vulnerability audit (OSV.dev) — fetched on the host, overlaid like installed
// metadata. `available:false` means the lookup failed (offline) → "unknown",
// not "clean". The list stage carries only advisory ids (one batch request); the
// detail panel lazily fetches each advisory's severity/summary/fix.
type Severity = "critical" | "high" | "moderate" | "low" | "unknown";
interface AuditResult {
  available: boolean;
  vulns: Record<string, { ids: string[] }>;
}
interface Advisory {
  id: string;
  summary: string;
  severity: Severity;
  aliases: string[];
  fixed: string[];
  url: string;
  source: { name: string; url: string; license: string; licenseUrl: string } | null;
}

// Transitive dependency subtree (packages.tree) for the detail panel's graph.
interface DepTree {
  root: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  truncated: boolean;
}

// Outdated overlay (each ecosystem's registry) — a fourth async stage. `bump` is
// how far the resolved version is behind ("" = up to date / not comparable);
// `available:false` means the registry was unreachable (offline) → "unknown", not
// "everything current". A dep absent from `latest` is unknown (shows "—").
type Bump = "major" | "minor" | "patch" | "";
interface OutdatedResult {
  available: boolean;
  latest: Record<string, { version: string; bump: Bump }>;
}

// Per-manifest vuln + outdated roll-up for the sidebar (packages.overview). Counts
// only — lets a polyglot repo show which manifests have issues at a glance without
// opening each. `*Available:false` yields a 0 count (no badge), never a false clean.
interface ManifestSummary {
  vulns: number;
  vulnAvailable: boolean;
  outdated: number;
  outdatedAvailable: boolean;
  worstBump: Bump;
}

const TYPE_COLOR: Record<DepType, Semantic> = {
  prod: "green",
  dev: "blue",
  peer: "purple",
  optional: "slate",
  build: "orange",
  indirect: "slate",
};
// A bigger jump = more caution: major (breaking) orange, minor blue, patch green.
const SEVERITIES: Severity[] = ["critical", "high", "moderate", "low", "unknown"];
const GRAPH_NODE_H = 46;
const estimateGraphW = (id: string): number => Math.max(116, Math.min(228, id.length * 7 + 30));
const GROUPS: DepType[] = ["prod", "dev", "peer", "optional", "build", "indirect"];

// Per-ecosystem icon + badge color, so a polyglot repo's manifest list is legible
// at a glance (Cargo.toml vs Gemfile vs go.mod). Label text comes from i18n.
export const ECOSYSTEM: Record<Ecosystem, { icon: LucideIcon; color: Semantic }> = {
  npm: { icon: FileJson, color: "red" },
  cargo: { icon: Box, color: "orange" },
  python: { icon: FileCode, color: "blue" },
  ruby: { icon: Gem, color: "red" },
  composer: { icon: FileCode, color: "purple" },
  go: { icon: Box, color: "teal" },
};

/** Column header + partial/empty/missing copy depend on where the resolved
 *  versions come from — an install tree (npm) or a lock file (everyone else). */
const resKey = (resolution: Resolution, base: string): string => `${base}.${resolution}`;

export function PackagesManager({ screen, tabs }: ScreenProps) {
  const listState = useAsync(() => request<{ manifests: Manifest[] }>("packages.list"), []);
  const manifests = listState.status === "ready" ? listState.data.manifests : [];
  const [picked, setPicked] = useState<string | null>(null);
  const active = (picked && manifests.find((m) => m.path === picked)) || manifests[0] || null;

  // Installed metadata (real versions, license, links, sub-dependencies) is read
  // from node_modules and overlaid per manifest — the declared list renders
  // immediately, this fills in after (two-stage, like db.tables → db.tableCounts).
  const installedState = useAsync(
    () =>
      active
        ? request<{ installed: Installed; installedDir: boolean }>("packages.installed", { manifest: active.path })
        : Promise.resolve(null),
    [active?.path],
  );
  const data = installedState.status === "ready" ? installedState.data : null;
  const installed = data?.installed ?? {};
  const installedDir = data ? data.installedDir : true;
  const loadingInstalled = installedState.status === "loading";

  // Vulnerability overlay — a third async stage (after list → installed). One OSV
  // querybatch per manifest returns advisory ids per vulnerable dep.
  const auditState = useAsync(
    () => (active ? request<AuditResult>("packages.audit", { manifest: active.path }) : Promise.resolve(null)),
    [active?.path],
  );
  const audit = auditState.status === "ready" ? auditState.data : null;
  const auditing = auditState.status === "loading";

  // Outdated overlay — a fourth async stage. One registry probe per declared dep
  // (pooled on the host) returns the latest published version + the bump size.
  const outdatedState = useAsync(
    () => (active ? request<OutdatedResult>("packages.outdated", { manifest: active.path }) : Promise.resolve(null)),
    [active?.path],
  );
  const outdated = outdatedState.status === "ready" ? outdatedState.data : null;
  const checkingUpdates = outdatedState.status === "loading";

  // All-manifests vuln + outdated roll-up for the sidebar — fetched once (only
  // when there's a sidebar, i.e. >1 manifest), independent of the active manifest.
  const overviewState = useAsync(
    () =>
      manifests.length > 1
        ? request<{ manifests: Record<string, ManifestSummary> }>("packages.overview")
        : Promise.resolve(null),
    [manifests.length],
  );
  const summaries = overviewState.status === "ready" && overviewState.data ? overviewState.data.manifests : {};

  // Selection lives here so the detail panel can dock in the ScreenFrame as a
  // right sidebar. Reset it when the active manifest changes.
  const [selected, setSelected] = useState<Dep | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: active?.path is the reset trigger, not a capture
  useEffect(() => {
    setSelected(null);
  }, [active?.path]);

  // Workspace package names — used to mark a sub-dependency that's actually one of
  // this monorepo's own packages (vs an external npm package) in the map.
  const internalNames = new Set(manifests.map((m) => m.name).filter(Boolean));

  const sidebar =
    manifests.length > 1 ? (
      <ManifestSidebar manifests={manifests} active={active} onPick={setPicked} summaries={summaries} />
    ) : undefined;

  const detail =
    active && selected ? (
      <PackageDetailPanel
        dep={selected}
        info={installed[selected.name]}
        internalNames={internalNames}
        installedDir={installedDir}
        resolution={active.resolution}
        loading={loadingInstalled}
        vulnIds={audit?.vulns[selected.name]?.ids}
        latest={outdated?.latest[selected.name]}
        checkingUpdate={checkingUpdates}
        manifestPath={active.path}
        onClose={() => setSelected(null)}
      />
    ) : undefined;

  return (
    <ScreenFrame screen={screen} tabs={tabs} sidebar={sidebar} detail={detail}>
      {listState.status === "loading" && <Skeleton variant="cards" rows={4} />}
      {listState.status === "error" && <ErrorState message={listState.error} />}
      {listState.status === "ready" && manifests.length === 0 && (
        <Notice icon={Package} color="purple" title={t("packages.empty.title")} message={t("packages.empty.hint")} />
      )}
      {listState.status === "ready" && active && (
        <PackageView
          key={active.path}
          manifest={active}
          installed={installed}
          installedDir={installedDir}
          loadingInstalled={loadingInstalled}
          audit={audit}
          auditing={auditing}
          outdated={outdated}
          checkingUpdates={checkingUpdates}
          selected={selected}
          onSelect={setSelected}
        />
      )}
    </ScreenFrame>
  );
}

function PackageView({
  manifest,
  installed,
  installedDir,
  loadingInstalled,
  audit,
  auditing,
  outdated,
  checkingUpdates,
  selected,
  onSelect,
}: {
  manifest: Manifest;
  installed: Installed;
  installedDir: boolean;
  loadingInstalled: boolean;
  audit: AuditResult | null;
  auditing: boolean;
  outdated: OutdatedResult | null;
  checkingUpdates: boolean;
  selected: Dep | null;
  onSelect: (d: Dep) => void;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const deps = q ? manifest.deps.filter((d) => d.name.toLowerCase().includes(q)) : manifest.deps;
  const groups = GROUPS.map((type) => ({ type, items: deps.filter((d) => d.type === type) })).filter(
    (g) => g.items.length,
  );

  return (
    <div className="pkg-main">
      <ManifestHead manifest={manifest} />

      {!installedDir && (
        <div className="pkg-partial">
          <Package size={13} />
          <span>{t(resKey(manifest.resolution, "packages.partial"))}</span>
        </div>
      )}

      {/* Turned off by the user: one note covers both lookups, instead of two
          "couldn't reach … (offline?)" banners pointing at a network that is fine. */}
      {onlineChecksOff() && ((audit && !audit.available) || (outdated && !outdated.available)) && (
        <div className="pkg-partial">
          <ShieldAlert size={13} />
          <span>{t("online.off")}</span>
        </div>
      )}

      {!onlineChecksOff() && audit && !audit.available && (
        <div className="pkg-partial">
          <ShieldAlert size={13} />
          <span>{t("packages.vuln.unavailable")}</span>
        </div>
      )}

      {!onlineChecksOff() && outdated && !outdated.available && (
        <div className="pkg-partial">
          <ArrowUp size={13} />
          <span>{t("packages.outdated.unavailable")}</span>
        </div>
      )}

      <div className="list-toolbar">
        <SearchBox placeholder={t("packages.search")} value={query} onChange={setQuery} />
        {auditing && (
          <span className="pkg-vuln-checking">
            <ShieldAlert size={12} />
            {t("packages.vuln.checking")}
          </span>
        )}
        {checkingUpdates && (
          <span className="pkg-vuln-checking pkg-update-checking">
            <ArrowUp size={12} />
            {t("packages.outdated.checking")}
          </span>
        )}
        <span className="list-toolbar-count">
          {t("packages.count", { n: deps.length, total: manifest.deps.length })}
        </span>
      </div>

      {deps.length === 0 ? (
        <Notice
          icon={Package}
          color="slate"
          title={t("packages.noMatch")}
          message={t("packages.noMatch.hint", { query })}
        />
      ) : (
        groups.map((g) => (
          <div className="panel" key={g.type}>
            <div className="panel-header">
              <span className="name">{t(`packages.group.${g.type}`)}</span>
              <span className="spacer" />
              <span className="muted" style={{ fontSize: 11 }}>
                {g.items.length}
              </span>
            </div>
            <table>
              <thead>
                <tr>
                  <th>{t("packages.col.name")}</th>
                  <th>{t("packages.col.required")}</th>
                  <th>{t(resKey(manifest.resolution, "packages.col"))}</th>
                  <th>{t("packages.col.latest")}</th>
                </tr>
              </thead>
              <tbody>
                {g.items.map((d) => (
                  <DepRow
                    key={d.name}
                    dep={d}
                    info={installed[d.name]}
                    loading={loadingInstalled}
                    vulnCount={audit?.available ? audit.vulns[d.name]?.ids.length : undefined}
                    latest={outdated?.latest[d.name]}
                    checkingUpdate={checkingUpdates}
                    selected={selected?.name === d.name && selected?.type === d.type}
                    onSelect={() => onSelect(d)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        ))
      )}
    </div>
  );
}

function DepRow({
  dep,
  info,
  loading,
  vulnCount,
  latest,
  checkingUpdate,
  selected,
  onSelect,
}: {
  dep: Dep;
  info?: InstalledInfo;
  loading: boolean;
  vulnCount?: number;
  latest?: { version: string; bump: Bump };
  checkingUpdate: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  const version = info?.version;
  return (
    // Not a button: role="button" would drop the row's cells out of the table,
    // and with them the column headers that say what each value is. It stays a
    // row that takes focus and answers Enter/Space.
    <tr
      className={`pkg-row${selected ? " selected" : ""}`}
      data-pkg={dep.name}
      aria-current={selected || undefined}
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        }
      }}
    >
      <td className="mono pkg-name">
        {dep.name}
        {vulnCount ? <VulnBadge count={vulnCount} /> : null}
        {latest?.bump ? <UpdateBadge bump={latest.bump} version={latest.version} /> : null}
      </td>
      <td className="mono muted">{dep.range || "—"}</td>
      <td className="mono muted">{version ? version : loading ? <span className="pkg-loading">…</span> : "—"}</td>
      <td className="mono">
        <LatestCell latest={latest} loading={checkingUpdate} />
      </td>
    </tr>
  );
}

/** The Latest column cell. When the latest is newer than the resolved version, the
 *  cell is the at-a-glance "update available" signal: an up-arrow + the version,
 *  colored by how big the jump is (major/minor/patch). Up to date → muted version.
 *  Unknown (no data / offline / not comparable) → "—" (never a false "current"). */
function LatestCell({ latest, loading }: { latest?: { version: string; bump: Bump }; loading: boolean }) {
  if (!latest) return loading ? <span className="pkg-loading">…</span> : <span className="muted">—</span>;
  if (!latest.bump) return <span className="muted">{latest.version}</span>;
  const label = t(`packages.outdated.${latest.bump}`);
  return (
    <span
      className={`pkg-latest pkg-bump-${latest.bump}`}
      title={t("packages.outdated.title", { bump: label, version: latest.version })}
    >
      <ArrowUp size={11} />
      {latest.version}
    </span>
  );
}

/** At-a-glance "an update is available" pill on a dependency row, mirroring the
 *  vulnerability badge: colored by how big the jump is (major/minor/patch). The
 *  exact latest version stays in the Latest column; this is the scannable signal. */
function UpdateBadge({ bump, version }: { bump: Exclude<Bump, "">; version: string }) {
  const label = t(`packages.outdated.${bump}`);
  return (
    <span
      className={`pkg-update-badge pkg-bump-${bump}`}
      title={t("packages.outdated.title", { bump: label, version })}
    >
      <ArrowUp size={11} />
      {label}
    </span>
  );
}

/** At-a-glance "this version has N known advisories" pill on a dependency row. */
function VulnBadge({ count }: { count: number }) {
  return (
    <span className="pkg-vuln-badge" title={t("packages.vuln.title")}>
      <ShieldAlert size={11} />
      {t(count === 1 ? "packages.vuln.badge" : "packages.vuln.badge.plural", { n: count })}
    </span>
  );
}

/** Docked detail sidebar for the clicked dependency: its declared range, installed
 *  version, library metadata (description, license, homepage, repository) and a
 *  map of what it depends on (its own runtime dependencies; monorepo-internal ones
 *  are marked). No extra fetch — it reuses the already-overlaid installed map. */
function PackageDetailPanel({
  dep,
  info,
  internalNames,
  installedDir,
  resolution,
  loading,
  vulnIds,
  latest,
  checkingUpdate,
  manifestPath,
  onClose,
}: {
  dep: Dep;
  info?: InstalledInfo;
  internalNames: Set<string>;
  installedDir: boolean;
  resolution: Resolution;
  loading: boolean;
  vulnIds?: string[];
  latest?: { version: string; bump: Bump };
  checkingUpdate: boolean;
  manifestPath: string;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="pkg-detail">
      <div className="pkg-detail-head">
        <Package size={14} color="var(--purple)" />
        <span className="pkg-detail-name mono">{dep.name}</span>
        <StatusBadge color={TYPE_COLOR[dep.type]} label={t(`packages.type.${dep.type}`)} />
        <button type="button" className="pkg-detail-close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>
      <div className="pkg-detail-body">
        {info?.description && <p className="pkg-detail-desc">{info.description}</p>}
        <dl className="pkg-detail-kv">
          <KvRow k={t("packages.detail.required")} v={dep.range || "—"} mono />
          <KvRow k={t(resKey(resolution, "packages.detail"))} v={info?.version || (loading ? "…" : "—")} mono />
          <KvRow k={t("packages.detail.latest")} v={latest?.version || (checkingUpdate ? "…" : "—")} mono />
          {info?.license && <KvRow k={t("packages.detail.license")} v={info.license} icon={Scale} />}
          {info?.homepage && <LinkRow k={t("packages.detail.homepage")} url={info.homepage} icon={Globe} />}
          {info?.repository && <LinkRow k={t("packages.detail.repository")} url={info.repository} icon={Github} />}
        </dl>

        {latest?.bump && (
          <div className={`pkg-update pkg-bump-${latest.bump}`}>
            <ArrowUp size={13} />
            <span>
              {t("packages.outdated.update", { bump: t(`packages.outdated.${latest.bump}`), version: latest.version })}
            </span>
          </div>
        )}

        {vulnIds && vulnIds.length > 0 && <VulnSection name={dep.name} ids={vulnIds} />}

        <DependencyGraph
          manifestPath={manifestPath}
          name={dep.name}
          fallback={<DependencyMap deps={info?.deps ?? []} internalNames={internalNames} />}
        />
        {!info &&
          (loading ? (
            <div className="pkg-detail-note">
              <Skeleton variant="rows" rows={3} />
            </div>
          ) : (
            <div className="pkg-detail-note">
              {t(
                installedDir
                  ? resKey(resolution, "packages.detail.noInfo")
                  : resKey(resolution, "packages.detail.missing"),
              )}
            </div>
          ))}
      </div>
    </div>
  );
}

/** Known vulnerabilities for the clicked package: the advisory ids come from the
 *  list audit; their severity/summary/fix are fetched lazily (one request per
 *  panel open) so the list stays a single batch call. */
function VulnSection({ name, ids }: { name: string; ids: string[] }) {
  const state = useAsync(
    () => request<{ advisories: Advisory[] }>("packages.advisories", { name, ids }),
    [name, ids.join(",")],
  );
  // Worst-first so the most severe advisory leads.
  const advisories =
    state.status === "ready"
      ? [...state.data.advisories].sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity))
      : [];
  return (
    <div className="pkg-vulns">
      <div className="pkg-vulns-head">
        <ShieldAlert size={13} />
        {t("packages.vuln.section", { n: ids.length })}
      </div>
      {state.status === "loading" && <div className="pkg-vulns-loading">{t("packages.vuln.loading")}</div>}
      {state.status === "error" && <div className="pkg-vulns-loading">{t("packages.vuln.unavailable")}</div>}
      {advisories.map((a) => (
        <AdvisoryRow key={a.id} advisory={a} />
      ))}
      <AdvisoryCredit advisories={advisories} />
    </div>
  );
}

/** Credit for the advisory text: OSV, plus each originating database whose licence
 *  asks for it (CC BY 4.0), with links to both and to the licence. */
function AdvisoryCredit({ advisories }: { advisories: Advisory[] }) {
  const sources = [
    ...new Map(advisories.flatMap((a) => (a.source ? [[a.source.name, a.source] as const] : []))).values(),
  ];
  return (
    <div className="pkg-vulns-source">
      {t("packages.vuln.source")} <a href="https://osv.dev">OSV.dev</a>
      {sources.map((s) => (
        <span key={s.name}>
          {" · "}
          <MaybeLink url={s.url}>{s.name}</MaybeLink> (<MaybeLink url={s.licenseUrl}>{s.license}</MaybeLink>)
        </span>
      ))}
    </div>
  );
}

/** An anchor when `url` is a safe http(s) URL, otherwise the bare text. */
function MaybeLink({ url, children }: { url: string; children: ReactNode }) {
  const href = httpUrl(url);
  return href ? <a href={href}>{children}</a> : children;
}

function AdvisoryRow({ advisory }: { advisory: Advisory }) {
  const href = httpUrl(advisory.url);
  const body = (
    <>
      <span className="pkg-advisory-top">
        <span className={`pkg-sev pkg-sev-${advisory.severity}`}>{t(`packages.vuln.sev.${advisory.severity}`)}</span>
        <span className="pkg-advisory-id mono">{advisory.id}</span>
        {href && <ExternalLink size={11} />}
      </span>
      <span className="pkg-advisory-summary">{advisory.summary}</span>
      <span className={`pkg-advisory-fix mono${advisory.fixed.length ? "" : " nofix"}`}>
        {advisory.fixed.length
          ? t("packages.vuln.fixed", { versions: advisory.fixed.join(", ") })
          : t("packages.vuln.noFix")}
      </span>
    </>
  );
  return href ? (
    <a className="pkg-advisory" href={href} title={href}>
      {body}
    </a>
  ) : (
    <div className="pkg-advisory">{body}</div>
  );
}

/** The clicked package's transitive dependency graph (packages.tree), laid out by
 *  the layered layout and drawn with the shared DiagramCanvas. Vulnerable packages (at any depth)
 *  are marked, and the path from the root to them is emphasized while clean
 *  branches dim — so "which dependency path the vulnerability is on" is visible.
 *  Falls back to the flat text list when there's no transitive data (a leaf, or an
 *  ecosystem whose lock doesn't expose sub-dependencies, e.g. Go). */
function DependencyGraph({
  manifestPath,
  name,
  fallback,
}: {
  manifestPath: string;
  name: string;
  fallback: ReactNode;
}) {
  const state = useAsync(
    () => request<DepTree>("packages.tree", { manifest: manifestPath, name }),
    [manifestPath, name],
  );
  const tree = state.status === "ready" ? state.data : null;

  const nodeDims = useMemo(
    () => (tree?.nodes ?? []).map((n) => ({ id: n.id, w: estimateGraphW(n.id), h: GRAPH_NODE_H })),
    [tree],
  );
  const [layout, setLayout] = useState<ErdLayout | null>(null);
  useEffect(() => {
    if (!tree || tree.edges.length === 0) {
      setLayout(null);
      return;
    }
    let alive = true;
    layoutGraph(nodeDims, tree.edges, DEP_GRAPH_OPTIONS).then((r) => {
      if (alive) setLayout(r);
    });
    return () => {
      alive = false;
    };
  }, [nodeDims, tree]);

  if (state.status === "loading") {
    return (
      <div className="pkg-graph">
        <div className="pkg-graph-head">{t("packages.graph.head")}</div>
        <div className="pkg-graph-canvas">
          <Skeleton variant="diagram" />
        </div>
      </div>
    );
  }
  // No transitive graph (leaf package, or an ecosystem without sub-dep data) →
  // fall back to the flat dependency list rather than a lone node.
  if (!tree || tree.edges.length === 0) return <>{fallback}</>;

  const vp = markVulnPaths(tree.nodes, tree.edges);
  // Reuse the canvas's match-dimming to emphasize the vulnerability path: when
  // anything is vulnerable, nodes off the path dim; otherwise nothing dims.
  const matchIds = vp.nodes.size ? vp.nodes : undefined;
  const edges: Edge[] = tree.edges.map((e) => ({ from: e.from, to: e.to }));

  return (
    <div className="pkg-graph">
      <div className="pkg-graph-head">
        {t("packages.graph.head")}
        <span className="pkg-graph-count">{tree.nodes.length}</span>
        {tree.truncated && (
          <span className="pkg-graph-trunc" title={t("packages.graph.truncated.hint")}>
            {t("packages.graph.truncated")}
          </span>
        )}
      </div>
      <div className="pkg-graph-canvas">
        {layout ? (
          <DiagramCanvas
            width={layout.width}
            height={layout.height}
            edges={edges}
            placed={layout.placed}
            matchIds={matchIds}
            fitOnMount
          >
            {tree.nodes.map((n) => {
              const place = layout.placed.get(n.id);
              if (!place) return null;
              const cls = `pkg-gnode${n.vulns ? " vuln" : ""}${n.id === tree.root ? " root" : ""}`;
              return (
                <DiagramNode key={n.id} place={place}>
                  <div className={cls} title={n.id}>
                    <div className="pkg-gnode-name mono">{n.id}</div>
                    <div className="pkg-gnode-meta">
                      <span className="mono">{n.version || "—"}</span>
                      {n.internal && <span className="pkg-gnode-tag">{t("packages.detail.internal")}</span>}
                      {n.vulns > 0 && (
                        <span className="pkg-gnode-vuln">
                          <ShieldAlert size={10} />
                          {n.vulns}
                        </span>
                      )}
                    </div>
                  </div>
                </DiagramNode>
              );
            })}
          </DiagramCanvas>
        ) : (
          <Skeleton variant="diagram" />
        )}
      </div>
    </div>
  );
}

/** What the clicked package depends on — its runtime dependencies, with the ones
 *  that are this monorepo's own packages flagged. */
function DependencyMap({
  deps,
  internalNames,
}: {
  deps: { name: string; range: string }[];
  internalNames: Set<string>;
}) {
  if (deps.length === 0) return <div className="pkg-deps-none">{t("packages.detail.noDeps")}</div>;
  return (
    <div className="pkg-deps">
      <div className="pkg-deps-head">{t("packages.detail.dependencies", { n: deps.length })}</div>
      <ul className="pkg-deps-list">
        {deps.map((d) => (
          <li className="pkg-dep" key={d.name}>
            <span className="pkg-dep-name mono">{d.name}</span>
            {internalNames.has(d.name) && <span className="pkg-dep-internal">{t("packages.detail.internal")}</span>}
            <span className="pkg-dep-range mono">{d.range}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function KvRow({ k, v, mono, icon: Icon }: { k: string; v: string; mono?: boolean; icon?: LucideIcon }) {
  return (
    <div className="pkg-kv">
      <dt>{k}</dt>
      <dd className={mono ? "mono" : ""}>
        {Icon && <Icon size={12} />}
        {v}
      </dd>
    </div>
  );
}

function LinkRow({ k, url, icon: Icon }: { k: string; url: string; icon: LucideIcon }) {
  const href = httpUrl(url);
  if (!href) return null;
  return (
    <div className="pkg-kv">
      <dt>{k}</dt>
      <dd>
        <a href={href} className="pkg-link" title={href}>
          <Icon size={12} />
          <span className="pkg-link-url">{href.replace(/^https?:\/\//, "").replace(/\/$/, "")}</span>
          <ExternalLink size={11} />
        </a>
      </dd>
    </div>
  );
}

/** The manifest header row (ecosystem icon + name + version + badge + path),
 *  shared by the Packages and Scripts tabs so both read the same. */
export function ManifestHead({ manifest }: { manifest: Manifest }) {
  const eco = ECOSYSTEM[manifest.ecosystem];
  const EcoIcon = eco.icon;
  return (
    <div className="pkg-head">
      <EcoIcon size={15} color={`var(--${eco.color})`} />
      <span className="pkg-head-name">{manifest.name || manifest.path}</span>
      {manifest.version && <span className="pkg-head-version mono">{manifest.version}</span>}
      <StatusBadge color={eco.color} label={t(`packages.eco.${manifest.ecosystem}`)} />
      <span className="pkg-head-path mono">{manifest.path}</span>
    </div>
  );
}

export function ManifestSidebar({
  manifests,
  active,
  onPick,
  summaries,
}: {
  manifests: Manifest[];
  active: Manifest | null;
  onPick: (path: string) => void;
  /** Per-manifest vuln/outdated roll-up (packages.overview). Absent → no badges
   *  (e.g. the Scripts sidebar, which doesn't audit). */
  summaries?: Record<string, ManifestSummary>;
}) {
  return (
    <>
      <div className="side-cat">{t("packages.manifests")}</div>
      {manifests.map((m) => {
        const EcoIcon = ECOSYSTEM[m.ecosystem].icon;
        const activeItem = m.path === active?.path;
        const sum = summaries?.[m.path];
        return (
          <button
            type="button"
            className={activeItem ? "side-item active" : "side-item"}
            key={m.path}
            data-manifest={m.path}
            onClick={() => onPick(m.path)}
          >
            <EcoIcon
              size={14}
              color={activeItem ? `var(--${ECOSYSTEM[m.ecosystem].color})` : "var(--text-secondary)"}
            />
            <span className="stack">
              <span className="side-item-name">{m.name || m.path}</span>
              <span className="sub">{m.path}</span>
            </span>
            <span className="side-meta">
              <span className="side-count">{t("packages.depCount", { n: m.deps.length })}</span>
              {sum && (sum.vulns > 0 || sum.outdated > 0) && (
                <span className="side-badges">
                  {sum.vulns > 0 && (
                    <span className="side-badge vuln" title={t("packages.side.vulns", { n: sum.vulns })}>
                      <ShieldAlert size={10} />
                      {sum.vulns}
                    </span>
                  )}
                  {sum.outdated > 0 && (
                    <span
                      className={`side-badge upd pkg-bump-${sum.worstBump}`}
                      title={t("packages.side.updates", { n: sum.outdated })}
                    >
                      <ArrowUp size={10} />
                      {sum.outdated}
                    </span>
                  )}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </>
  );
}
