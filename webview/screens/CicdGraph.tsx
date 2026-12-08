import { useEffect, useMemo, useState } from "react";
import { GitBranch, FileCode2 } from "lucide-react";
import type { ScreenProps } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice } from "../ui";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";
import { DiagramCanvas, DiagramNode, NODE_CHAR_W, type Edge } from "../diagram";
import { layoutGraph, PLATFORM_GRAPH_OPTIONS, type ErdLayout } from "../erd-layout";
import { buildCicdGraph, type WfNode, type EntryKind, type GraphWorkflow } from "../cicd-graph";

const ENTRY_LABEL: Record<EntryKind, string> = {
  push: "push",
  tag: "tag",
  pr: "PR",
  cron: "cron",
  manual: "manual",
  release: "release",
  other: "",
};

const NODE_H = 48;
// Width must hold icon + text + chips side by side (they share one flex row),
// so the estimate sums them — taking the max squeezed chips over the name.
const nodeW = (n: WfNode): number => {
  const chips = n.entries.reduce((w, e) => w + (ENTRY_LABEL[e.kind] || e.detail).length * 6 + 18, 0);
  const text = Math.max(n.name.length, basename(n.path).length + 2);
  return Math.max(130, Math.min(420, 46 + text * NODE_CHAR_W + (chips ? chips + 10 : 0)));
};
const basename = (p: string): string => p.slice(p.lastIndexOf("/") + 1);

/** The CI/CD area's chain tab: which workflows trigger which. Declared
 *  `workflow_run` chains are solid edges; chains inferred from step content
 *  (release-creating steps → on:release workflows, `gh workflow run`) are
 *  dashed. Built from definitions only — no run history. */
export function CicdGraph({ screen, tabs, context }: ScreenProps) {
  const state = useAsync(() => request<{ workflows: GraphWorkflow[] }>("cicd.list"), []);
  const workflows = state.status === "ready" ? state.data.workflows : [];
  const graph = useMemo(() => buildCicdGraph(workflows), [workflows]);

  const [layout, setLayout] = useState<ErdLayout | null>(null);
  useEffect(() => {
    if (graph.nodes.length === 0) {
      setLayout(null);
      return;
    }
    let alive = true;
    const dims = graph.nodes.map((n) => ({ id: n.id, w: nodeW(n), h: NODE_H }));
    layoutGraph(dims, graph.edges, PLATFORM_GRAPH_OPTIONS).then((r) => {
      if (alive) setLayout(r);
    });
    return () => {
      alive = false;
    };
  }, [graph]);

  const edges: Edge[] = useMemo(
    () =>
      graph.edges.map((e) => ({
        from: e.from,
        to: e.to,
        dashed: e.inferred,
        label: e.kind === "workflow_run" ? undefined : e.kind === "release" ? "release" : "dispatch",
      })),
    [graph],
  );

  return (
    <ScreenFrame screen={screen} tabs={tabs} context={context}>
      {state.status === "loading" && <Skeleton variant="diagram" />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && workflows.length === 0 && (
        <Notice icon={GitBranch} color="slate" title={t("cicd.empty.title")} message={t("cicd.empty.hint")} />
      )}
      {state.status === "ready" && workflows.length > 0 && (
        <div className="pf-graph">
          <div className="list-toolbar">
            <span className="list-toolbar-count">
              {t("cicd.graph.count", { workflows: graph.nodes.length, chains: graph.edges.length })}
            </span>
            <span className="cg-legend" title={t("cicd.graph.legend.hint")}>
              {/* The swatches are decoration — each one is read out by the label
               *  that follows it. */}
              <svg width="22" height="8" aria-hidden="true">
                <line x1="1" y1="4" x2="21" y2="4" stroke="var(--text-secondary)" strokeWidth="1.5" />
              </svg>
              {t("cicd.graph.legend.declared")}
              <svg width="22" height="8" aria-hidden="true">
                <line
                  x1="1"
                  y1="4"
                  x2="21"
                  y2="4"
                  stroke="var(--text-secondary)"
                  strokeWidth="1.5"
                  strokeDasharray="5 3"
                />
              </svg>
              {t("cicd.graph.legend.inferred")}
            </span>
            <span className="spacer" />
            <span className="muted" style={{ fontSize: 11 }} title={t("cicd.graph.declared.hint")}>
              {t("cicd.graph.declared")}
            </span>
          </div>
          {layout ? (
            <div className="pf-graph-canvas">
              <DiagramCanvas
                width={layout.width}
                height={layout.height}
                edges={edges}
                placed={layout.placed}
                fitOnMount
              >
                {graph.nodes.map((n) => {
                  const place = layout.placed.get(n.id);
                  if (!place) return null;
                  return (
                    <DiagramNode key={n.id} place={place}>
                      <div className="cg-node" title={n.path}>
                        <FileCode2 size={14} className="cg-node-icon" />
                        <div className="cg-node-text">
                          <div className="cg-node-name">{n.name}</div>
                          <div className="cg-node-sub mono">{basename(n.path)}</div>
                        </div>
                        {n.entries.length > 0 && (
                          <span className="cg-node-entries">
                            {n.entries.map((e, i) => (
                              <span key={i} className={`cg-entry cg-entry-${e.kind}`} title={e.detail || undefined}>
                                {ENTRY_LABEL[e.kind] || e.detail}
                              </span>
                            ))}
                          </span>
                        )}
                      </div>
                    </DiagramNode>
                  );
                })}
              </DiagramCanvas>
            </div>
          ) : (
            <Skeleton variant="diagram" />
          )}
        </div>
      )}
    </ScreenFrame>
  );
}
