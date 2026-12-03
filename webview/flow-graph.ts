// Per-workflow execution-flow graph: the DAG of a SINGLE workflow's units and
// their dependencies, for the CI/CD pipeline screen's "flow" view. This is the
// INTRA-workflow counterpart to cicd-graph.ts (which derives INTER-workflow
// chains: which workflow triggers which). The unit differs per provider:
//
//   - Cloud Build: nodes are the build's steps; edges are `waitFor` (carried on
//     step.needs, with the implicit "wait for the previous step" default already
//     resolved by the parser). A linear build reads install → test → … → deploy.
//   - GitHub Actions: nodes are jobs; edges are `needs` (the job DAG). Steps
//     inside a job run strictly in order, so the job is the meaningful unit.
//
// Pure: a function of the parsed Workflow, unit-tested with plain objects.

/** The slice of the parsed Workflow model the builder needs. */
export interface FlowWorkflow {
  provider?: "github" | "cloudbuild";
  jobs: {
    id: string;
    name: string;
    runsOn: string;
    needs: string[];
    steps: { name: string; uses: string; run: string; needs?: string[] }[];
  }[];
}

/** Drives the node's icon: a script step, an action/builder-image step, or a job. */
export type FlowNodeKind = "uses" | "run" | "job";

export interface FlowNode {
  /** Stable layout key. Steps key by position (`s${i}`) since a step id is
   *  optional and image names repeat; jobs key by their (unique) id. */
  id: string;
  /** Unit name: the step's id/name, or the job's name. */
  label: string;
  /** Secondary line: the builder image (Cloud Build) or `runs-on` (GitHub). */
  sub: string;
  kind: FlowNodeKind;
}

export interface FlowEdge {
  from: string;
  to: string;
}

export interface FlowGraph {
  nodes: FlowNode[];
  edges: FlowEdge[];
  /** Which unit the nodes represent — "step" for Cloud Build, "job" for GitHub. */
  unit: "step" | "job";
}

/** Build the execution-flow graph for one workflow. Null / no provider → empty. */
export function buildFlowGraph(workflow: FlowWorkflow | null | undefined): FlowGraph {
  if (!workflow) return { nodes: [], edges: [], unit: "job" };
  return workflow.provider === "cloudbuild" ? cloudBuildFlow(workflow) : githubFlow(workflow);
}

function cloudBuildFlow(wf: FlowWorkflow): FlowGraph {
  const steps = wf.jobs[0]?.steps ?? [];
  const nodes: FlowNode[] = steps.map((s, i) => ({
    id: `s${i}`,
    label: s.name || `step ${i + 1}`,
    sub: s.uses,
    kind: !s.uses && s.run ? "run" : "uses",
  }));
  const edges: FlowEdge[] = [];
  steps.forEach((s, i) => {
    for (const need of s.needs ?? []) {
      // `waitFor` references a prior step's id; Cloud Build only allows waiting on
      // already-defined steps, so resolve to the NEAREST earlier step with that
      // name (handles a repeated id by binding to the most recent occurrence).
      for (let j = i - 1; j >= 0; j--) {
        if (steps[j].name === need) {
          edges.push({ from: `s${j}`, to: `s${i}` });
          break;
        }
      }
    }
  });
  return { nodes, edges, unit: "step" };
}

function githubFlow(wf: FlowWorkflow): FlowGraph {
  const ids = new Set(wf.jobs.map((j) => j.id));
  const nodes: FlowNode[] = wf.jobs.map((j) => ({
    id: j.id,
    label: j.name || j.id,
    sub: j.runsOn,
    kind: "job",
  }));
  const edges: FlowEdge[] = [];
  for (const job of wf.jobs) {
    for (const need of job.needs) {
      // Drop a `needs` that names no real job (a typo) rather than dangling it.
      if (ids.has(need)) edges.push({ from: need, to: job.id });
    }
  }
  return { nodes, edges, unit: "job" };
}
