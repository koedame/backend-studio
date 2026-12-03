import { useState, useEffect, useMemo } from "react";
import {
  Layers,
  Workflow,
  Network,
  Cpu,
  Zap,
  Database,
  MemoryStick,
  HardDrive,
  Inbox,
  Scale,
  Globe,
  Share2,
  Shield,
  Activity,
  Package,
  Box,
  Cloud,
  Eye,
  EyeOff,
  Boxes,
  Braces,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ScreenProps, Semantic } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice } from "../ui";
import { DiagramCanvas, DiagramNode, NODE_CHAR_W, wrapLines, type Edge, type Placed } from "../diagram";
import {
  buildArchitecture,
  rootStacks,
  resolveProviderContexts,
  type Architecture,
  type ArchCategory,
  type ArchNode,
  type ArchEdge,
} from "../iac-arch";
import {
  aggregateComponents,
  contractEdges,
  liftedParent,
  moduleRepresentatives,
  EXTERNAL_ENTRY,
  type ArchComponent,
} from "../iac-components";
import { layoutHierarchy, ARCH_OPTIONS, type HierNode } from "../erd-layout";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";
import { providerColor, providerLabel, IacDetailHead, DetailRow } from "./IacView";

// Project architecture view in INFRASTRUCTURE vocabulary, not Terraform's: by
// default related resources aggregate into one component node per real piece
// (an HTTPS LB's seven resources → one "Cloud Load Balancing" node), labeled by
// product, with a synthesized Internet entry; the Terraform-resource granularity
// and the module (code-structure) boxes are opt-in toggles. ONE root stack (an
// env) is drawn at a time. Wiring resources stay behind their own toggle.

type IacTool = "terraform" | "cloudformation";
interface IacResource {
  id: string;
  type: string;
  name: string;
  provider: string;
  mode: string;
  dependsOn: string[];
  source?: string;
}
interface IacStack {
  tool: IacTool;
  name: string;
  file: string;
  resources: IacResource[];
  variables: Array<{ name: string; default?: string }>;
  outputs: unknown[];
  providerConfigs?: Array<{ provider: string; attrs: Record<string, string> }>;
  tfvars?: Record<string, string>;
}

const CATEGORY_META: Record<ArchCategory, { icon: LucideIcon; color: Semantic }> = {
  network: { icon: Network, color: "green" },
  subnet: { icon: Network, color: "teal" },
  compute: { icon: Cpu, color: "blue" },
  serverless: { icon: Zap, color: "purple" },
  database: { icon: Database, color: "orange" },
  cache: { icon: MemoryStick, color: "red" },
  storage: { icon: HardDrive, color: "teal" },
  queue: { icon: Inbox, color: "orange" },
  lb: { icon: Scale, color: "green" },
  dns: { icon: Globe, color: "slate" },
  cdn: { icon: Globe, color: "slate" },
  gateway: { icon: Share2, color: "green" },
  security: { icon: Shield, color: "red" },
  monitoring: { icon: Activity, color: "slate" },
  module: { icon: Package, color: "purple" },
  other: { icon: Box, color: "slate" },
};

// Content-derived node size (same approach as the other diagrams).
const CHAR = NODE_CHAR_W,
  NODE_PAD = 30,
  MIN_W = 150,
  MAX_W = 320,
  HEAD_H = 22,
  TYPE_LINE = 16,
  NODE_VPAD = 16;
const EMPTY_BOX_W = 190,
  EMPTY_BOX_H = 64;
const INTERNET_ID = "internet";

/** What the diagram draws as a leaf: a component (aggregated mode), a raw
 *  resource node, a shown glue node, or the synthesized Internet entry. */
interface DrawEntity {
  id: string;
  /** Bold head line: the product (components) or resource name (raw/glue). */
  head: string;
  /** Mono sub line: resource name + member count, or the type. */
  sub: string;
  category: ArchCategory;
  provider: string;
  parent?: string;
  glue: boolean;
  internet?: boolean;
  component?: ArchComponent;
  node?: ArchNode;
}

const entityWidth = (e: DrawEntity) =>
  e.internet
    ? 150
    : Math.min(MAX_W, Math.max(MIN_W, Math.round(Math.max(e.sub.length, e.head.length + 5) * CHAR) + NODE_PAD));
const entityHeight = (e: DrawEntity) =>
  e.internet ? 44 : NODE_VPAD + HEAD_H + wrapLines(e.sub, entityWidth(e) - NODE_PAD) * TYPE_LINE;

export function IacArch({ screen, tabs, stack, onStack }: ScreenProps) {
  const state = useAsync(() => request<{ stacks: IacStack[] }>("iac.list"), []);
  const stacks = state.status === "ready" ? state.data.stacks : [];
  // Entry points only: module-definition directories draw inside their callers.
  const roots = useMemo(() => rootStacks(stacks), [stacks]);
  const active = roots.find((s) => s.file === stack) ?? roots[0] ?? null;
  const arch = useMemo(() => (active ? buildArchitecture(active, stacks) : null), [active, stacks]);
  // Deployment-target facts (GCP project / region, …) from the root stack's
  // provider blocks — shown on the provider box when they resolve.
  const provCtx = useMemo(
    () => (active ? resolveProviderContexts(active) : new Map<string, Array<[string, string]>>()),
    [active],
  );
  const drawable = arch ? arch.nodes.length + arch.boxes.length : 0;

  const sidebar =
    roots.length > 1 ? (
      <>
        <div className="side-cat">{t("iac.arch.roots")}</div>
        {roots.map((s) => (
          <button
            type="button"
            className={s.file === active?.file ? "side-item active" : "side-item"}
            data-stack={s.file}
            key={s.file}
            onClick={() => onStack?.(s.file)}
          >
            <Layers size={14} color={s.file === active?.file ? "var(--purple)" : "var(--text-secondary)"} />
            <span className="stack">
              <span className="side-item-name">{s.name}</span>
              <span className="sub mono">{s.file}</span>
            </span>
          </button>
        ))}
      </>
    ) : undefined;

  return (
    <ScreenFrame screen={screen} tabs={tabs} sidebar={sidebar}>
      {state.status === "loading" && <Skeleton variant="diagram" />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && stacks.length === 0 && (
        <Notice icon={Layers} color="purple" title={t("iac.empty.title")} message={t("iac.empty.hint")} />
      )}
      {state.status === "ready" && arch && drawable === 0 && (
        <Notice icon={Workflow} color="purple" title={t("iac.graph.empty.title")} message={t("iac.graph.empty.hint")} />
      )}
      {state.status === "ready" && arch && drawable > 0 && active && (
        <ArchBody key={active.file} arch={arch} stacks={stacks} provCtx={provCtx} />
      )}
    </ScreenFrame>
  );
}

function ArchBody({
  arch,
  stacks,
  provCtx,
}: {
  arch: Architecture;
  stacks: IacStack[];
  provCtx: Map<string, Array<[string, string]>>;
}) {
  // Default = the infrastructure picture: aggregated components, no code-structure
  // boxes, no wiring resources. Each is a toggle for when the Terraform view helps.
  const [aggregated, setAggregated] = useState(true);
  const [showModules, setShowModules] = useState(false);
  const [showGlue, setShowGlue] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);

  const boxById = useMemo(() => new Map(arch.boxes.map((b) => [b.id, b])), [arch]);

  const view = useMemo(() => {
    const lift = (p: string | undefined) => (showModules ? p : liftedParent(p, boxById));
    const entities: DrawEntity[] = [];
    let edges: ArchEdge[];

    const { components, memberOf } = aggregateComponents(arch.nodes, arch.edges, arch.boxes);
    if (aggregated) {
      for (const c of components) {
        entities.push({
          id: c.id,
          head: c.product,
          sub: c.members.length > 1 ? `${c.name} · ${t("iac.arch.members", { n: c.members.length })}` : c.name,
          category: c.category,
          provider: c.provider,
          parent: lift(c.parent),
          glue: false,
          component: c,
        });
      }
      edges = contractEdges(arch.edges, memberOf);
    } else {
      for (const n of arch.nodes) {
        if (n.glue) continue;
        entities.push({
          id: n.id,
          head: n.name,
          sub: n.type,
          category: n.category,
          provider: n.provider,
          parent: lift(n.parent),
          glue: false,
          node: n,
        });
      }
      edges = arch.edges;
    }
    if (showGlue) {
      for (const n of arch.nodes) {
        if (!n.glue) continue;
        entities.push({
          id: n.id,
          head: n.name,
          sub: n.type,
          category: n.category,
          provider: n.provider,
          parent: lift(n.parent),
          glue: true,
          node: n,
        });
      }
    }
    if (!showModules) {
      // Module boxes are hidden, but the env's module-to-module wiring is the
      // flow the diagram exists for — re-target those edges to each module's
      // representative piece (its anchor resource in raw mode).
      const reps = moduleRepresentatives(components, arch.boxes);
      const target = (id: string) => {
        const rep = reps.get(id);
        if (!rep) return id;
        if (aggregated) return rep;
        return components.find((c) => c.id === rep)?.members[0].id ?? id;
      };
      edges = contractEdges(
        edges.map((e) => ({ from: target(e.from), to: target(e.to) })),
        new Map(),
      );
    }
    const ids = new Set(entities.map((e) => e.id));
    edges = edges.filter((e) => (ids.has(e.from) || boxById.has(e.from)) && (ids.has(e.to) || boxById.has(e.to)));

    // Internet entry: declared external entry points (a global forwarding rule
    // etc.) get a synthesized inbound node — that's the line a person looks for
    // first in an architecture diagram, and it's derived, not invented.
    const entryIds = entities
      .filter((e) => (e.component?.members ?? (e.node ? [e.node] : [])).some((m) => EXTERNAL_ENTRY.test(m.type)))
      .map((e) => e.id);
    if (entryIds.length) {
      entities.push({
        id: INTERNET_ID,
        head: t("iac.arch.internet"),
        sub: "",
        category: "other",
        provider: "",
        glue: false,
        internet: true,
      });
      for (const id of entryIds) edges.push({ from: INTERNET_ID, to: id });
    }
    return { entities, edges };
  }, [arch, aggregated, showModules, showGlue, boxById]);

  const visibleBoxes = useMemo(
    () =>
      (showModules ? arch.boxes : arch.boxes.filter((b) => b.kind !== "module")).map((b) => ({
        ...b,
        parent: showModules ? b.parent : liftedParent(b.parent, boxById),
      })),
    [arch, showModules, boxById],
  );

  // Containment tree → recursive compound boxes. Boxes come parent-before-child
  // (expansion order), so painting in order nests correctly.
  const roots = useMemo(() => {
    const leaf = (e: DrawEntity): HierNode => ({ id: e.id, w: entityWidth(e), h: entityHeight(e) });
    const childBoxes = new Map<string, typeof visibleBoxes>();
    const topBoxes: typeof visibleBoxes = [];
    for (const b of visibleBoxes) {
      if (b.parent) childBoxes.set(b.parent, [...(childBoxes.get(b.parent) ?? []), b]);
      else topBoxes.push(b);
    }
    const childEnts = new Map<string, DrawEntity[]>();
    const topEnts: DrawEntity[] = [];
    for (const e of view.entities) {
      if (e.parent) childEnts.set(e.parent, [...(childEnts.get(e.parent) ?? []), e]);
      else topEnts.push(e);
    }
    const boxNode = (b: (typeof visibleBoxes)[number]): HierNode => {
      const children = [...(childBoxes.get(b.id) ?? []).map(boxNode), ...(childEnts.get(b.id) ?? []).map(leaf)];
      return children.length
        ? { id: b.id, children }
        : { id: b.id, w: Math.max(EMPTY_BOX_W, Math.round(b.name.length * CHAR) + 110), h: EMPTY_BOX_H, children: [] };
    };

    const roots: HierNode[] = arch.providers.map((p) => ({
      id: `prov:${p}`,
      children: [
        ...topBoxes.filter((b) => b.provider === p).map(boxNode),
        ...topEnts.filter((e) => e.provider === p).map(leaf),
      ],
    }));
    // No cloud provider (provider-less module boxes, utility helpers, Internet):
    // outside the provider boxes.
    roots.push(...topBoxes.filter((b) => !b.provider || !arch.providers.includes(b.provider)).map(boxNode));
    roots.push(...topEnts.filter((e) => !arch.providers.includes(e.provider)).map(leaf));
    return roots;
  }, [arch, view, visibleBoxes]);

  const [layout, setLayout] = useState<{
    boxes: Map<string, Placed>;
    nodes: Map<string, Placed>;
    routes: Map<string, Array<[number, number]>>;
    width: number;
    height: number;
  } | null>(null);
  useEffect(() => {
    let alive = true;
    layoutHierarchy(roots, view.edges as Edge[], ARCH_OPTIONS).then((r) => {
      if (alive) setLayout(r);
    });
    return () => {
      alive = false;
    };
  }, [roots, view.edges]);

  if (!layout) return <Skeleton variant="diagram" />;

  // Edges can end on boxes (module ↔ module), so the router sees boxes too.
  const placedForEdges = new Map<string, Placed>([...layout.nodes, ...layout.boxes]);
  const detail = view.entities.find((e) => e.id === detailId);

  return (
    <div className="iac-graph-layout">
      <div className="arch-toolbar">
        <span className="arch-scope muted">{t("iac.arch.scope")}</span>
        <button
          type="button"
          className={`arch-toggle${!aggregated ? " on" : ""}`}
          data-gran-toggle
          title={t("iac.arch.gran.hint")}
          onClick={() => {
            setAggregated((v) => !v);
            setDetailId(null);
          }}
        >
          <Braces size={12} />
          {aggregated ? t("iac.arch.gran.raw") : t("iac.arch.gran.agg")}
        </button>
        <button
          type="button"
          className={`arch-toggle${showModules ? " on" : ""}`}
          data-modules-toggle
          title={t("iac.arch.modules.hint")}
          onClick={() => setShowModules((v) => !v)}
        >
          <Boxes size={12} />
          {showModules ? t("iac.arch.modules.hide") : t("iac.arch.modules.show")}
        </button>
        <button
          type="button"
          className={`arch-toggle${showGlue ? " on" : ""}`}
          data-glue-toggle
          title={t("iac.arch.glue.hint")}
          onClick={() => setShowGlue((v) => !v)}
        >
          {showGlue ? <EyeOff size={12} /> : <Eye size={12} />}
          {showGlue ? t("iac.arch.glue.hide") : t("iac.arch.glue.show", { n: arch.glueTotal })}
        </button>
      </div>
      <div className="iac-graph-area">
        <DiagramCanvas
          width={layout.width}
          height={layout.height}
          edges={view.edges as Edge[]}
          placed={placedForEdges}
          routes={layout.routes}
          selected={selectedId}
          onSelectedChange={(id) => {
            setSelectedId(id);
            if (id === null) setDetailId(null);
          }}
          onActivate={setDetailId}
          fitOnMount
        >
          {[...layout.boxes.entries()].map(([id, box]) => {
            if (id.startsWith("prov:")) {
              const p = id.slice(5);
              return (
                <div
                  className="arch-prov-box"
                  key={id}
                  style={{
                    left: box.x,
                    top: box.y,
                    width: box.w,
                    height: box.h,
                    borderColor: `var(--${providerColor(p)})`,
                  }}
                >
                  <span className="arch-prov-label" style={{ color: `var(--${providerColor(p)})` }}>
                    <Cloud size={12} /> {providerLabel(p)}
                    {(provCtx.get(p) ?? []).map(([attr, value]) => (
                      <span key={attr} className="arch-prov-ctx mono" title={t("iac.arch.ctx.hint")}>
                        {value}
                      </span>
                    ))}
                  </span>
                </div>
              );
            }
            const b = boxById.get(id);
            if (!b) return null;
            if (b.kind === "module") {
              return (
                <div
                  className="arch-module-box"
                  key={id}
                  style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
                >
                  <span className="arch-box-label arch-module-label">
                    <Package size={11} /> {b.name}
                    <span className="arch-box-kind">{t("iac.arch.kind.module")}</span>
                    {!showGlue && b.glueCount > 0 && (
                      <span className="arch-glue-count" title={t("iac.arch.box.glueHint", { n: b.glueCount })}>
                        +{b.glueCount}
                      </span>
                    )}
                  </span>
                </div>
              );
            }
            const cls = b.kind === "network" ? "arch-net-box" : "arch-subnet-box";
            return (
              <div className={cls} key={id} style={{ left: box.x, top: box.y, width: box.w, height: box.h }}>
                <span className="arch-box-label">
                  <Network size={11} /> {b.name}
                  <span className="arch-box-kind">{t(`iac.arch.cat.${b.kind}`)}</span>
                </span>
              </div>
            );
          })}
          {view.entities.map((e) => {
            const place = layout.nodes.get(e.id);
            if (!place) return null;
            if (e.internet) {
              return (
                <DiagramNode key={e.id} place={place}>
                  <div className="arch-internet">
                    <Globe size={13} /> {e.head}
                  </div>
                </DiagramNode>
              );
            }
            const meta = CATEGORY_META[e.category];
            const Icon = meta.icon;
            return (
              <DiagramNode key={e.id} place={place}>
                <div
                  className={`iac-node${e.glue ? " arch-glue-node" : ""}`}
                  style={{ borderColor: `var(--${meta.color})` }}
                >
                  <div className="iac-node-head">
                    <Icon size={13} color={`var(--${meta.color})`} />
                    <span className="iac-node-name">{e.head}</span>
                  </div>
                  {e.sub && <div className="iac-node-type mono">{e.sub}</div>}
                </div>
              </DiagramNode>
            );
          })}
        </DiagramCanvas>
      </div>
      {detail && !detail.internet ? (
        <ArchDetail entity={detail} stacks={stacks} onClose={() => setDetailId(null)} />
      ) : (
        <div className="iac-detail-hint">{t("iac.arch.detailHint")}</div>
      )}
    </div>
  );
}

/** Facts for the double-clicked entity. A component lists every Terraform
 *  resource it folds in — that's where the code vocabulary lives now. */
function ArchDetail({ entity, stacks, onClose }: { entity: DrawEntity; stacks: IacStack[]; onClose: () => void }) {
  const meta = CATEGORY_META[entity.category];
  const members = entity.component?.members ?? (entity.node ? [entity.node] : []);
  const first = members[0];
  const stack = stacks.find((s) => s.file === first?.stackFile);
  const raw = stack?.resources.find((r) => r.id === first?.resourceId);
  const usedBy = (stack?.resources ?? []).filter((r) => raw && r.dependsOn.includes(raw.id)).map((r) => r.id);
  return (
    <div className="iac-detail-below">
      <IacDetailHead
        icon={meta.icon}
        color={`var(--${meta.color})`}
        title={entity.component ? `${entity.component.product}: ${entity.component.name}` : entity.head}
        onClose={onClose}
      />
      <dl className="iac-detail-body">
        <DetailRow k={t("iac.detail.category")}>{t(`iac.arch.cat.${entity.category}`)}</DetailRow>
        {first && <DetailRow k={t("iac.detail.provider")}>{providerLabel(first.provider)}</DetailRow>}
        {first && (
          <DetailRow k={t("iac.detail.stack")} mono>
            {first.stackFile}
          </DetailRow>
        )}
        {members.length > 0 && (
          <DetailRow k={t("iac.arch.detail.members")} mono>
            <span className="arch-members">
              {members.map((m) => (
                <span key={m.id}>
                  {m.resourceId} <span className="arch-member-type">{m.type}</span>
                </span>
              ))}
            </span>
          </DetailRow>
        )}
        {!entity.component && (
          <>
            <DetailRow k={t("iac.detail.dependsOn")} mono>
              {raw?.dependsOn.length ? raw.dependsOn.join(", ") : "—"}
            </DetailRow>
            <DetailRow k={t("iac.detail.usedBy")} mono>
              {usedBy.length ? usedBy.join(", ") : "—"}
            </DetailRow>
          </>
        )}
      </dl>
    </div>
  );
}
