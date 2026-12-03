import { useEffect, useMemo, useState } from "react";
import {
  Cloud,
  Globe,
  Server,
  Inbox,
  Archive,
  KeyRound,
  Database as DatabaseIcon,
  Zap,
  HardDrive,
  Box,
  Sparkles,
  Network,
  Clock,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ScreenProps } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice } from "../ui";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t, cronHuman } from "../i18n";
import { DiagramCanvas, DiagramNode, NODE_CHAR_W, type Edge } from "../diagram";
import { layoutGraph, PLATFORM_GRAPH_OPTIONS, type ErdLayout } from "../erd-layout";
import { buildPlatformGraph, envNames, type PgNode, type PgNodeKind } from "../platform-graph";
import type { PlatformConfig } from "../platform-view";

const KIND_ICON: Record<PgNodeKind, LucideIcon> = {
  service: Server,
  internet: Globe,
  queue: Inbox,
  bucket: Archive,
  kv: KeyRound,
  database: DatabaseIcon,
  hyperdrive: Zap,
  vectorize: Network,
  ai: Sparkles,
  "durable-object": Box,
  mount: HardDrive,
  other: Box,
};

const NODE_H = 46;
const nodeW = (n: PgNode): number => {
  const text = Math.max(n.label.length, n.sub.length + 2);
  return Math.max(120, Math.min(280, text * NODE_CHAR_W + 46));
};

/** The Platform area's deploy-topology tab: services (workers/apps) and the
 *  resources their deploy configs declare, one environment at a time. Built
 *  entirely from declarations (platform.list) — no live cloud state. */
export function PlatformGraph({ screen, tabs, context }: ScreenProps) {
  const state = useAsync(() => request<{ configs: PlatformConfig[] }>("platform.list"), []);
  const configs = state.status === "ready" ? state.data.configs : [];
  const envs = useMemo(() => envNames(configs), [configs]);
  const [env, setEnv] = useState("default");
  const effectiveEnv = envs.includes(env) ? env : (envs[0] ?? "default");
  const graph = useMemo(() => buildPlatformGraph(configs, effectiveEnv), [configs, effectiveEnv]);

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

  const edges: Edge[] = useMemo(() => graph.edges.map((e) => ({ from: e.from, to: e.to, label: e.label })), [graph]);

  return (
    <ScreenFrame screen={screen} tabs={tabs} context={context}>
      {state.status === "loading" && <Skeleton variant="diagram" />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && configs.length === 0 && (
        <Notice icon={Cloud} color="blue" title={t("platform.empty.title")} message={t("platform.empty.hint")} />
      )}
      {state.status === "ready" && configs.length > 0 && (
        <div className="pf-graph">
          <div className="list-toolbar">
            {envs.length > 1 && (
              <label className="pf-env">
                {t("platform.graph.env")}
                <select value={effectiveEnv} onChange={(e) => setEnv(e.target.value)} data-pf-env>
                  {envs.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <span className="list-toolbar-count">
              {t("platform.graph.count", {
                services: graph.nodes.filter((n) => n.kind === "service").length,
                resources: graph.nodes.filter((n) => n.kind !== "service" && n.kind !== "internet").length,
              })}
            </span>
            <span className="spacer" />
            <span className="muted" style={{ fontSize: 11 }} title={t("platform.graph.declared.hint")}>
              {t("platform.graph.declared")}
            </span>
          </div>
          {graph.nodes.length === 0 ? (
            <Notice
              icon={Cloud}
              color="slate"
              title={t("platform.graph.envEmpty")}
              message={t("platform.graph.envEmpty.hint", { env: effectiveEnv })}
            />
          ) : layout ? (
            <div className="pf-graph-canvas">
              <DiagramCanvas
                key={effectiveEnv}
                width={layout.width}
                height={layout.height}
                edges={edges}
                placed={layout.placed}
                fitOnMount
              >
                {graph.nodes.map((n) => {
                  const place = layout.placed.get(n.id);
                  if (!place) return null;
                  const Icon = KIND_ICON[n.kind];
                  return (
                    <DiagramNode key={n.id} place={place}>
                      <div
                        className={`pf-node pf-${n.kind}${n.external ? " external" : ""}`}
                        title={n.external ? t("platform.graph.external.hint") : undefined}
                      >
                        <Icon size={14} className="pf-node-icon" />
                        <div className="pf-node-text">
                          <div className="pf-node-name mono">{n.label}</div>
                          <div className="pf-node-sub">{n.external ? t("platform.graph.external") : n.sub}</div>
                        </div>
                        {n.crons.length > 0 && (
                          <span className="pf-node-cron" title={n.crons.map((c) => `${cronHuman(c)} UTC`).join("\n")}>
                            <Clock size={10} />
                            {n.crons.length}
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
