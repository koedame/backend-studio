import { useState, useEffect, useMemo } from "react";
import type { ReactNode } from "react";
import {
  GitBranch,
  Workflow as WorkflowIcon,
  Zap,
  Terminal,
  Package,
  Server,
  ArrowUp,
  AlertTriangle,
} from "lucide-react";
import type { ScreenProps } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice, StatusBadge } from "../ui";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";
import { notCheckedText } from "../online";
import { lintWorkflow, type WorkflowWarning } from "../workflow-lint";
import { DiagramCanvas, DiagramNode, NODE_CHAR_W, type Edge } from "../diagram";
import { layoutGraph, PLATFORM_GRAPH_OPTIONS, type ErdLayout } from "../erd-layout";
import { buildFlowGraph, type FlowGraph, type FlowNode } from "../flow-graph";

type Provider = "github" | "cloudbuild";
interface Trigger {
  event: string;
  detail: string;
}
interface Step {
  name: string;
  uses: string;
  run: string;
  shell: string;
  with: [string, string][];
  env: [string, string][];
  needs?: string[];
}
interface Job {
  id: string;
  name: string;
  runsOn: string;
  needs: string[];
  steps: Step[];
  timeout: string;
  permissions: boolean;
}
interface Workflow {
  provider?: Provider;
  path: string;
  name: string;
  triggers: Trigger[];
  jobs: Job[];
  concurrency: boolean;
  permissions: boolean;
  crons: string[];
}

interface StepRef {
  jobId: string;
  index: number;
}

// Action update overlay (GitHub tags) — keyed by the full `uses` string. Only
// pinned actions with a newer release appear; `available:false` (every probe
// failed / offline) → "unknown", never a false "all current".
type Bump = "major" | "minor" | "patch" | "";
interface ActionUpdate {
  latest: string;
  bump: Bump;
}
interface ActionUpdates {
  available: boolean;
  updates: Record<string, ActionUpdate>;
}
type UpdateMap = Record<string, ActionUpdate>;

const BUMP_ORDER: Bump[] = ["major", "minor", "patch"];
/** Distinct outdated actions in a workflow + the most severe bump (for the sidebar
 *  badge). Counts unique `uses` strings, since one action recurs across jobs. */
function workflowUpdates(w: Workflow, updates: UpdateMap): { count: number; worst: Bump } {
  const seen = new Set<string>();
  let worst: Bump = "";
  for (const j of w.jobs)
    for (const s of j.steps) {
      const u = s.uses && updates[s.uses];
      if (!u || seen.has(s.uses)) continue;
      seen.add(s.uses);
      if (BUMP_ORDER.indexOf(u.bump) !== -1 && (worst === "" || BUMP_ORDER.indexOf(u.bump) < BUMP_ORDER.indexOf(worst)))
        worst = u.bump;
    }
  return { count: seen.size, worst };
}

export function CicdManager({ screen, tabs }: ScreenProps) {
  const state = useAsync(() => request<{ workflows: Workflow[] }>("cicd.list"), []);
  const workflows = state.status === "ready" ? state.data.workflows : [];
  const [picked, setPicked] = useState<string | null>(null);
  const active = (picked && workflows.find((w) => w.path === picked)) || workflows[0] || null;

  // Async overlay (off the render path): newer GitHub releases for pinned actions.
  const updateState = useAsync(() => request<ActionUpdates>("cicd.actionUpdates"), []);
  const actionUpdates = updateState.status === "ready" ? updateState.data : undefined;
  const updates = actionUpdates?.updates ?? {};

  // CI/CD footgun warnings (billing + security) per workflow — pure lint over
  // the already-loaded definitions, so no extra channel.
  const warningsByPath = useMemo(() => new Map(workflows.map((w) => [w.path, lintWorkflow(w)])), [workflows]);
  const activeWarnings = (active && warningsByPath.get(active.path)) || [];

  const [selected, setSelected] = useState<StepRef | null>(null);
  // The active workflow's execution-flow DAG (steps for Cloud Build, jobs for
  // GitHub). The "flow" view is only offered when there's an actual dependency to
  // show — a single linear list has no flow worth diagramming.
  const flowGraph = useMemo(() => buildFlowGraph(active), [active]);
  const hasFlow = flowGraph.edges.length > 0;
  const [mode, setMode] = useState<"list" | "flow">("list");
  // Reset selection + view when the active workflow changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: active?.path is the reset trigger, not a capture
  useEffect(() => {
    setSelected(null);
    setMode("list");
  }, [active?.path]);
  // The step-detail dock is a list-mode concept (you pick a step from the list);
  // entering flow mode closes it so the diagram isn't covered by a stale panel.
  const pickMode = (m: "list" | "flow") => {
    setMode(m);
    if (m === "flow") setSelected(null);
  };

  const job = active && selected ? active.jobs.find((j) => j.id === selected.jobId) : undefined;
  const step = job?.steps[selected!.index] ?? null;
  const stepWarnings = selected
    ? activeWarnings.filter((w) => w.jobId === selected.jobId && w.stepIndex === selected.index)
    : [];
  const detail =
    mode === "list" && step ? (
      <StepDetailPanel
        step={step}
        jobName={job?.name ?? ""}
        provider={active?.provider}
        update={step.uses ? updates[step.uses] : undefined}
        warnings={stepWarnings}
        onClose={() => setSelected(null)}
      />
    ) : undefined;

  const sidebar =
    workflows.length > 1 ? (
      <WorkflowSidebar
        workflows={workflows}
        active={active}
        onPick={setPicked}
        updates={updates}
        warningsByPath={warningsByPath}
      />
    ) : undefined;

  return (
    <ScreenFrame
      screen={screen}
      tabs={tabs}
      sidebar={sidebar}
      detail={detail}
      actions={
        <>
          {updateState.status === "loading" && (
            <span className="cicd-action-checking">
              <ArrowUp size={12} /> {t("cicd.actionChecking")}
            </span>
          )}
          {actionUpdates && !actionUpdates.available && (
            <span className="cicd-action-checking" title={notCheckedText("cicd.actionUnavailable")}>
              <ArrowUp size={12} /> {notCheckedText("cicd.actionUnavailable.short", true)}
            </span>
          )}
        </>
      }
    >
      {state.status === "loading" && <Skeleton variant="cards" rows={3} />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && workflows.length === 0 && (
        <Notice icon={GitBranch} color="slate" title={t("cicd.empty.title")} message={t("cicd.empty.hint")} />
      )}
      {state.status === "ready" && active && (
        <WorkflowView
          workflow={active}
          warnings={activeWarnings}
          selected={selected}
          onSelect={setSelected}
          updates={updates}
          flowGraph={flowGraph}
          hasFlow={hasFlow}
          mode={mode}
          onMode={pickMode}
        />
      )}
    </ScreenFrame>
  );
}

function WarnLine({ w }: { w: WorkflowWarning }) {
  return (
    <div className="cicd-warn" title={t(w.messageKey, w.vars)}>
      <AlertTriangle size={10} />
      <span>{t(`${w.messageKey}.short`, w.vars)}</span>
    </div>
  );
}

function WorkflowView({
  workflow,
  warnings,
  selected,
  onSelect,
  updates,
  flowGraph,
  hasFlow,
  mode,
  onMode,
}: {
  workflow: Workflow;
  warnings: WorkflowWarning[];
  selected: StepRef | null;
  onSelect: (ref: StepRef) => void;
  updates: UpdateMap;
  flowGraph: FlowGraph;
  hasFlow: boolean;
  mode: "list" | "flow";
  onMode: (m: "list" | "flow") => void;
}) {
  const workflowLevel = warnings.filter((w) => !w.jobId);
  const isCloudBuild = workflow.provider === "cloudbuild";
  return (
    <div className="cicd-main">
      <div className="cicd-head">
        <WorkflowIcon size={15} color="var(--slate)" />
        <span className="cicd-head-name">{workflow.name}</span>
        <span className="cicd-head-path mono">{workflow.path}</span>
        <StatusBadge
          color={isCloudBuild ? "blue" : "slate"}
          label={t(isCloudBuild ? "cicd.provider.cloudbuild" : "cicd.provider.github")}
        />
        {hasFlow && (
          <div className="cicd-view" role="tablist" aria-label={t("cicd.view.label")}>
            <button
              type="button"
              className={mode === "list" ? "active" : ""}
              role="tab"
              aria-selected={mode === "list"}
              data-cicd-view="list"
              onClick={() => onMode("list")}
            >
              {t("cicd.view.list")}
            </button>
            <button
              type="button"
              className={mode === "flow" ? "active" : ""}
              role="tab"
              aria-selected={mode === "flow"}
              data-cicd-view="flow"
              onClick={() => onMode("flow")}
            >
              {t("cicd.view.flow")}
            </button>
          </div>
        )}
      </div>

      {isCloudBuild && <div className="cicd-note">{t("cicd.cloudbuild.noTriggers")}</div>}

      {workflow.triggers.length > 0 && (
        <div className="cicd-triggers">
          <span className="cicd-triggers-label">{t("cicd.triggers")}</span>
          {workflow.triggers.map((tr) => (
            <span className="cicd-trigger" key={tr.event} title={tr.detail || undefined}>
              <Zap size={11} />
              {tr.event}
              {tr.detail && <span className="cicd-trigger-detail">{tr.detail}</span>}
            </span>
          ))}
        </div>
      )}

      {workflowLevel.length > 0 && (
        <div className="cicd-warns">
          {workflowLevel.map((w, i) => (
            <WarnLine key={`${w.code}:${i}`} w={w} />
          ))}
        </div>
      )}

      {mode === "flow" ? (
        <WorkflowFlow graph={flowGraph} />
      ) : workflow.jobs.length === 0 ? (
        <Notice icon={WorkflowIcon} color="slate" title={t("cicd.empty.title")} message={t("cicd.noJobs")} />
      ) : (
        workflow.jobs.map((job) => (
          <JobPanel
            key={job.id}
            job={job}
            warnings={warnings.filter((w) => w.jobId === job.id)}
            selected={selected}
            updates={updates}
            onSelect={(index) => onSelect({ jobId: job.id, index })}
          />
        ))
      )}
    </div>
  );
}

const FLOW_NODE_H = 46;
// Width holds the icon + the wider of the unit name / its sub-line (image or
// runs-on), clamped so a long image ref doesn't make one node dominate.
const flowNodeW = (n: FlowNode): number => {
  const text = Math.max(n.label.length, n.sub.length);
  return Math.max(120, Math.min(360, 44 + text * NODE_CHAR_W));
};

/** The active workflow's execution flow as a left-to-right DAG: Cloud Build steps
 *  chained by `waitFor`, or GitHub jobs by `needs`. Read-only overview — the
 *  built-in node highlight traces a unit's edges on hover/click; per-step detail
 *  (inputs, env, warnings, action updates) stays in the list view. */
function WorkflowFlow({ graph }: { graph: FlowGraph }) {
  const [layout, setLayout] = useState<ErdLayout | null>(null);
  useEffect(() => {
    if (graph.nodes.length === 0) {
      setLayout(null);
      return;
    }
    let alive = true;
    const dims = graph.nodes.map((n) => ({ id: n.id, w: flowNodeW(n), h: FLOW_NODE_H }));
    layoutGraph(dims, graph.edges, PLATFORM_GRAPH_OPTIONS).then((r) => {
      if (alive) setLayout(r);
    });
    return () => {
      alive = false;
    };
  }, [graph]);

  const edges: Edge[] = graph.edges.map((e) => ({ from: e.from, to: e.to }));
  return (
    <div className="cicd-flow">
      {layout ? (
        <div className="cicd-flow-canvas">
          <DiagramCanvas width={layout.width} height={layout.height} edges={edges} placed={layout.placed} fitOnMount>
            {graph.nodes.map((n) => {
              const place = layout.placed.get(n.id);
              if (!place) return null;
              const Icon = n.kind === "run" ? Terminal : n.kind === "job" ? Server : Package;
              const color = n.kind === "run" ? "var(--green)" : n.kind === "job" ? "var(--slate)" : "var(--blue)";
              return (
                <DiagramNode key={n.id} place={place}>
                  <div className="cg-node" title={n.sub || n.label}>
                    <Icon size={14} className="cg-node-icon" color={color} />
                    <div className="cg-node-text">
                      <div className="cg-node-name">{n.label}</div>
                      {n.sub && <div className="cg-node-sub mono">{n.sub}</div>}
                    </div>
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
  );
}

function JobPanel({
  job,
  warnings,
  selected,
  updates,
  onSelect,
}: {
  job: Job;
  warnings: WorkflowWarning[];
  selected: StepRef | null;
  updates: UpdateMap;
  onSelect: (index: number) => void;
}) {
  const jobLevel = warnings.filter((w) => w.stepIndex === undefined);
  const stepLevel = (i: number) => warnings.filter((w) => w.stepIndex === i);
  return (
    <div className="panel cicd-job">
      <div className="panel-header">
        <span className="name">{job.name}</span>
        {job.runsOn && (
          <span className="cicd-runson" title={t("cicd.runsOn")}>
            <Server size={11} />
            {job.runsOn}
          </span>
        )}
        {job.timeout && (
          <span className="cicd-timeout" title={t("cicd.timeout")}>
            {t("cicd.timeout.chip", { n: job.timeout })}
          </span>
        )}
        <span className="spacer" />
        {job.needs.map((n) => (
          <span className="cicd-needs" key={n} title={t("cicd.needs")}>
            {t("cicd.needs")}: {n}
          </span>
        ))}
        <span className="muted" style={{ fontSize: 11 }}>
          {t("cicd.stepCount", { n: job.steps.length })}
        </span>
      </div>
      {jobLevel.length > 0 && (
        <div className="cicd-warns in-panel">
          {jobLevel.map((w, i) => (
            <WarnLine key={`${w.code}:${i}`} w={w} />
          ))}
        </div>
      )}
      <div className="cicd-steps">
        {job.steps.map((s, i) => {
          const isRun = !s.uses && Boolean(s.run);
          const on = selected?.jobId === job.id && selected.index === i;
          return (
            <button
              type="button"
              className={`cicd-step${on ? " selected" : ""}`}
              key={i}
              data-step={`${job.id}:${i}`}
              aria-current={on || undefined}
              onClick={() => onSelect(i)}
            >
              {isRun ? <Terminal size={13} color="var(--green)" /> : <Package size={13} color="var(--blue)" />}
              <span className="cicd-step-name">{s.name || `step ${i + 1}`}</span>
              {s.needs && s.needs.length > 0 && (
                <span className="cicd-step-needs" title={t("cicd.waitFor")}>
                  {t("cicd.waitFor")}: {s.needs.join(", ")}
                </span>
              )}
              {s.uses && <span className="cicd-step-uses mono">{s.uses}</span>}
              {s.uses && updates[s.uses]?.bump && (
                <span
                  className={`cicd-step-update pkg-bump-${updates[s.uses].bump}`}
                  title={t("cicd.actionUpdate", {
                    version: updates[s.uses].latest,
                    bump: t(`packages.outdated.${updates[s.uses].bump}`),
                  })}
                >
                  <ArrowUp size={10} />
                  {t(`packages.outdated.${updates[s.uses].bump}`)}
                </span>
              )}
              {stepLevel(i).map((w, wi) => (
                <span className="cicd-step-warn" key={wi} title={t(w.messageKey, w.vars)}>
                  <AlertTriangle size={10} />
                  {t(`${w.messageKey}.short`, w.vars)}
                </span>
              ))}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Side panel for the clicked step: the action ref / builder image + inputs, or the
 *  full run script — shown in full (not truncated), with env and waitFor deps. */
function StepDetailPanel({
  step,
  jobName,
  provider,
  update,
  warnings,
  onClose,
}: {
  step: Step;
  jobName: string;
  provider?: Provider;
  update?: ActionUpdate;
  warnings: WorkflowWarning[];
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const isRun = !step.uses && Boolean(step.run);
  const usesLabel = provider === "cloudbuild" ? t("cicd.image") : t("cicd.step.uses");
  return (
    <aside className="cicd-detail">
      <div className="cicd-detail-head">
        {isRun ? <Terminal size={14} color="var(--green)" /> : <Package size={14} color="var(--blue)" />}
        <span className="cicd-detail-name">{step.name || t("cicd.step.run")}</span>
        <StatusBadge color={isRun ? "green" : "blue"} label={isRun ? t("cicd.step.run") : usesLabel} />
        <button type="button" className="cicd-detail-close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>
      <div className="cicd-detail-body">
        <div className="cicd-detail-job mono">{jobName}</div>
        {warnings.length > 0 && (
          <div className="cicd-detail-warns">
            {warnings.map((w, i) => (
              <div className="cicd-detail-warn" key={i}>
                <AlertTriangle size={11} color="var(--warn)" />
                <span>{t(w.messageKey, w.vars)}</span>
              </div>
            ))}
          </div>
        )}
        {step.uses && (
          <Block label={t(provider === "cloudbuild" ? "cicd.image" : "cicd.uses")}>
            <div className="cicd-uses mono">{step.uses}</div>
            {update?.bump && (
              <div className={`cicd-update pkg-bump-${update.bump}`}>
                <ArrowUp size={13} />
                <span>
                  {t("cicd.actionUpdate", { version: update.latest, bump: t(`packages.outdated.${update.bump}`) })}
                </span>
              </div>
            )}
          </Block>
        )}
        {step.needs && step.needs.length > 0 && (
          <Block label={t("cicd.waitFor")}>
            <div className="cicd-needs-list">
              {step.needs.map((n) => (
                <span className="cicd-needs" key={n}>
                  {n}
                </span>
              ))}
            </div>
          </Block>
        )}
        {step.with.length > 0 && (
          <Block label={t("cicd.with")}>
            <Kv entries={step.with} />
          </Block>
        )}
        {step.run && (
          <Block label={t("cicd.run")}>
            <pre className="cicd-script mono">{step.run}</pre>
          </Block>
        )}
        {step.env.length > 0 && (
          <Block label={t("cicd.env")}>
            <Kv entries={step.env} />
          </Block>
        )}
        {step.shell && (
          <Block label={t("cicd.shell")}>
            <div className="mono">{step.shell}</div>
          </Block>
        )}
      </div>
    </aside>
  );
}

function Block({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="cicd-block">
      <div className="cicd-block-head">{label}</div>
      {children}
    </div>
  );
}

function Kv({ entries }: { entries: [string, string][] }) {
  return (
    <dl className="cicd-kv">
      {entries.map(([k, v]) => (
        <div className="cicd-kv-row" key={k}>
          <dt className="mono">{k}</dt>
          <dd className="mono">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function WorkflowSidebar({
  workflows,
  active,
  onPick,
  updates,
  warningsByPath,
}: {
  workflows: Workflow[];
  active: Workflow | null;
  onPick: (path: string) => void;
  updates: UpdateMap;
  warningsByPath: Map<string, WorkflowWarning[]>;
}) {
  return (
    <>
      <div className="side-cat">{t("cicd.workflows")}</div>
      {workflows.map((w) => {
        const upd = workflowUpdates(w, updates);
        const warnCount = warningsByPath.get(w.path)?.length ?? 0;
        return (
          <button
            type="button"
            className={w.path === active?.path ? "side-item active" : "side-item"}
            key={w.path}
            data-wf={w.path}
            onClick={() => onPick(w.path)}
          >
            <WorkflowIcon size={14} color={w.path === active?.path ? "var(--slate)" : "var(--text-secondary)"} />
            <span className="stack">
              <span className="side-item-name">{w.name}</span>
              <span className="sub">{w.path.replace(/^\.github\/workflows\//, "")}</span>
            </span>
            <span className="side-meta">
              <span className="side-count">{t("cicd.jobCount", { n: w.jobs.length })}</span>
              {(upd.count > 0 || warnCount > 0) && (
                <span className="side-badges">
                  {warnCount > 0 && (
                    <span className="side-badge warn" title={t("cicd.side.warnings", { n: warnCount })}>
                      <AlertTriangle size={10} />
                      {warnCount}
                    </span>
                  )}
                  {upd.count > 0 && (
                    <span
                      className={`side-badge upd pkg-bump-${upd.worst}`}
                      title={t("cicd.side.updates", { n: upd.count })}
                    >
                      <ArrowUp size={10} />
                      {upd.count}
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
