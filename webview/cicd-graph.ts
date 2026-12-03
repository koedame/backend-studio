// Workflow chain graph: which workflows trigger which. Release pipelines are
// invisible in per-file views — a tag push starts release.yml, the release it
// publishes starts a fan-out of publish workflows, and `workflow_run` chains
// follow-ups onto those. This builder derives that DAG from declarations:
//
//   - `on.workflow_run.workflows` — a declared edge (solid).
//   - a step that creates a GitHub release (gh release create / a known
//     release action) → every workflow with an `on: release` trigger. This is
//     INFERRED from the step (dashed) — the run isn't executed to confirm it.
//   - a step running `gh workflow run <target>` → that workflow (inferred).
//
// External triggers (push / PR / schedule / manual / tag) are node chips, not
// edges — with dozens of workflows, fanning a "push" entry node to every CI
// workflow would bury the chains the graph exists to show.

/** The slice of the parsed Workflow model the builder needs. */
export interface GraphWorkflow {
  path: string;
  name: string;
  triggers: { event: string; detail: string }[];
  jobs: { steps: { uses: string; run: string }[] }[];
  workflowRun?: string[];
}

/** External-trigger chip kinds (drawn on the node, labelled via i18n). */
export type EntryKind = "push" | "tag" | "pr" | "cron" | "manual" | "release" | "other";

export interface WfNode {
  /** Workflow file path (stable id). */
  id: string;
  name: string;
  path: string;
  entries: { kind: EntryKind; detail: string }[];
}

export type ChainKind = "workflow_run" | "release" | "dispatch";

export interface WfEdge {
  from: string;
  to: string;
  kind: ChainKind;
  /** Derived from a step's content rather than a trigger declaration. */
  inferred: boolean;
}

export interface CicdGraph {
  nodes: WfNode[];
  edges: WfEdge[];
}

// Actions whose job is to create a GitHub release (matched on the ref-less
// `uses` target). Kept conservative — a wrong entry here fabricates edges.
const RELEASE_ACTIONS = new Set(["softprops/action-gh-release", "actions/create-release", "ncipollo/release-action"]);

const GH_RELEASE_CREATE = /\bgh\s+release\s+create\b/;
// `gh workflow run <target>` — target may be quoted (a workflow name with
// spaces) or a bare file name.
const GH_WORKFLOW_RUN = /\bgh\s+workflow\s+run\s+(?:"([^"]+)"|'([^']+)'|([^\s'"]+))/g;

const basename = (p: string): string => p.slice(p.lastIndexOf("/") + 1);

function entryOf(trigger: { event: string; detail: string }): { kind: EntryKind; detail: string } | null {
  const { event, detail } = trigger;
  if (event === "workflow_run" || event === "workflow_call") return null; // covered by edges / not an external entry
  if (event === "push") return { kind: detail.startsWith("tags:") ? "tag" : "push", detail };
  if (event === "pull_request" || event === "pull_request_target") return { kind: "pr", detail };
  if (event === "schedule") return { kind: "cron", detail };
  if (event === "workflow_dispatch") return { kind: "manual", detail };
  if (event === "release") return { kind: "release", detail };
  return { kind: "other", detail: detail ? `${event} (${detail})` : event };
}

function createsRelease(wf: GraphWorkflow): boolean {
  for (const job of wf.jobs) {
    for (const step of job.steps) {
      if (step.uses && RELEASE_ACTIONS.has(step.uses.split("@")[0])) return true;
      if (step.run && GH_RELEASE_CREATE.test(step.run)) return true;
    }
  }
  return false;
}

export function buildCicdGraph(workflows: GraphWorkflow[]): CicdGraph {
  // Lookups for resolving chain targets. GitHub matches `workflow_run` and
  // `gh workflow run` against the workflow's `name:` (or its file name) — a
  // duplicated name is ambiguous, so it resolves to nothing rather than a guess.
  const byName = new Map<string, string | null>();
  const byFile = new Map<string, string>();
  for (const wf of workflows) {
    byName.set(wf.name, byName.has(wf.name) ? null : wf.path);
    byFile.set(basename(wf.path), wf.path);
  }
  const resolve = (target: string): string | undefined => {
    if (/\.ya?ml$/.test(target)) return byFile.get(basename(target));
    return byName.get(target) ?? undefined;
  };

  const nodes: WfNode[] = workflows.map((wf) => ({
    id: wf.path,
    name: wf.name,
    path: wf.path,
    entries: wf.triggers.map(entryOf).filter((e): e is { kind: EntryKind; detail: string } => e !== null),
  }));

  const edges: WfEdge[] = [];
  const seen = new Set<string>();
  const push = (from: string, to: string, kind: ChainKind, inferred: boolean) => {
    if (from === to) return;
    const key = `${from}->${to}:${kind}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ from, to, kind, inferred });
  };

  const releaseConsumers = workflows.filter((wf) => wf.triggers.some((t) => t.event === "release"));

  for (const wf of workflows) {
    // Declared: this workflow runs after the named ones finish.
    for (const name of wf.workflowRun ?? []) {
      const from = byName.get(name);
      if (from) push(from, wf.path, "workflow_run", false);
    }
    // Inferred: a release-creating step fans out to every on:release workflow.
    if (createsRelease(wf)) {
      for (const consumer of releaseConsumers) push(wf.path, consumer.path, "release", true);
    }
    // Inferred: explicit dispatches in run scripts.
    for (const job of wf.jobs) {
      for (const step of job.steps) {
        if (!step.run) continue;
        for (const m of step.run.matchAll(GH_WORKFLOW_RUN)) {
          const target = resolve(m[1] ?? m[2] ?? m[3] ?? "");
          if (target) push(wf.path, target, "dispatch", true);
        }
      }
    }
  }

  return { nodes, edges };
}
