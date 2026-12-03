// Parse CI/CD pipeline definitions into the model the CI/CD screen renders. The
// shared model is provider-agnostic (Workflow ⊃ jobs ⊃ steps); each provider is a
// pure adapter over an already-parsed object (the host runs the YAML parser), so
// they unit-test with plain objects. Read-only — Backend Studio shows the pipeline
// definition, it doesn't run or edit it.
//   - GitHub Actions (.github/workflows/*.yml) → parseWorkflow
//   - Google Cloud Build (cloudbuild*.yaml)    → parseCloudBuild

/** A workflow trigger (`on:` entry): the event plus a short human detail when one
 *  is obvious (branches for push/pull_request, cron for schedule). */
export interface Trigger {
  event: string;
  detail: string;
}

export interface WorkflowStep {
  /** Display name: the step's `name`, else its `uses`, else the first run line. */
  name: string;
  uses: string;
  run: string;
  shell: string;
  with: [string, string][];
  env: [string, string][];
  /** Other steps this one waits for. GitHub steps run strictly in order and never
   *  set this; Cloud Build steps form a DAG via `waitFor`, carried here. */
  needs?: string[];
}

export interface WorkflowJob {
  id: string;
  name: string;
  runsOn: string;
  /** Other jobs this one depends on (from `needs:`). */
  needs: string[];
  steps: WorkflowStep[];
  /** Raw `timeout-minutes` scalar ("" = not set — the job runs under GitHub's
   *  360-minute default, a billing footgun the lint flags). An expression value
   *  still counts as set. */
  timeout: string;
  /** The job declares its own `permissions:` block. */
  permissions: boolean;
}

export type CicdProvider = "github" | "cloudbuild";

export interface Workflow {
  /** Which CI system this definition belongs to (drives provider-specific lint
   *  and labels). */
  provider: CicdProvider;
  /** Project-relative POSIX path, e.g. ".github/workflows/ci.yml". */
  path: string;
  name: string;
  triggers: Trigger[];
  jobs: WorkflowJob[];
  /** The workflow declares `concurrency:` (duplicate-run control). */
  concurrency: boolean;
  /** The workflow declares a top-level `permissions:` block. */
  permissions: boolean;
  /** All schedule cron expressions (for the run-frequency lint). */
  crons: string[];
  /** Workflow names listed under `on.workflow_run.workflows` — this workflow
   *  starts when one of those finishes (a declared chain edge). */
  workflowRun: string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

function scalarStr(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function entriesOf(v: unknown): [string, string][] {
  if (!isRecord(v)) return [];
  return Object.entries(v).map(([k, val]) => [k, scalarStr(val)]);
}

function firstLine(s: string): string {
  const line = s.split("\n").find((l) => l.trim());
  return line ? line.trim() : "";
}

/** GitHub's `on:` key. In YAML 1.1 the bareword `on` parses as boolean true (the
 *  "Norway problem"); the YAML 1.2 core schema keeps it the string "on". A JS
 *  object stringifies a boolean-true key to "true", so accept either spelling so
 *  triggers are never silently dropped. */
function pickOn(raw: Record<string, unknown>): unknown {
  return "on" in raw ? raw.on : raw.true;
}

function triggerDetail(event: string, value: unknown): string {
  if (event === "schedule" && Array.isArray(value)) {
    return value
      .map((v) => (isRecord(v) ? str(v.cron) : ""))
      .filter(Boolean)
      .join(", ");
  }
  if (isRecord(value)) {
    const branches = value.branches ?? value["branches-ignore"];
    if (Array.isArray(branches)) return `branches: ${branches.map(str).filter(Boolean).join(", ")}`;
    if (Array.isArray(value.tags)) return `tags: ${value.tags.map(str).filter(Boolean).join(", ")}`;
    if (Array.isArray(value.types)) return `types: ${value.types.map(str).filter(Boolean).join(", ")}`;
  }
  return "";
}

function normalizeTriggers(on: unknown): Trigger[] {
  if (typeof on === "string") return [{ event: on, detail: "" }];
  if (Array.isArray(on))
    return on
      .map(str)
      .filter(Boolean)
      .map((event) => ({ event, detail: "" }));
  if (isRecord(on)) return Object.entries(on).map(([event, value]) => ({ event, detail: triggerDetail(event, value) }));
  return [];
}

function normalizeRunsOn(v: unknown): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(str).filter(Boolean).join(", ");
  if (isRecord(v)) {
    if (Array.isArray(v.labels)) return v.labels.map(str).filter(Boolean).join(", ");
    if (typeof v.labels === "string") return v.labels;
    if (typeof v.group === "string") return v.group;
  }
  return "";
}

function normalizeNeeds(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.map(str).filter(Boolean);
  return [];
}

function normalizeStep(raw: unknown): WorkflowStep {
  if (!isRecord(raw)) return { name: "", uses: "", run: "", shell: "", with: [], env: [] };
  const uses = str(raw.uses);
  const run = str(raw.run);
  return {
    name: str(raw.name) || uses || firstLine(run),
    uses,
    run,
    shell: str(raw.shell),
    with: entriesOf(raw.with),
    env: entriesOf(raw.env),
  };
}

function normalizeJob(id: string, raw: unknown): WorkflowJob {
  if (!isRecord(raw)) return { id, name: id, runsOn: "", needs: [], steps: [], timeout: "", permissions: false };
  return {
    id,
    name: str(raw.name) || id,
    runsOn: normalizeRunsOn(raw["runs-on"]),
    needs: normalizeNeeds(raw.needs),
    steps: Array.isArray(raw.steps) ? raw.steps.map(normalizeStep) : [],
    timeout: raw["timeout-minutes"] === undefined ? "" : scalarStr(raw["timeout-minutes"]),
    permissions: "permissions" in raw,
  };
}

function basenameNoExt(path: string): string {
  const base = path.split("/").pop() ?? path;
  return base.replace(/\.(ya?ml)$/i, "");
}

/** Parse one already-parsed workflow object into the Workflow model. Non-object
 *  (empty / invalid YAML) → null. Job order follows the file. */
export function parseWorkflow(path: string, raw: unknown): Workflow | null {
  if (!isRecord(raw)) return null;
  const jobs = isRecord(raw.jobs) ? Object.entries(raw.jobs).map(([id, j]) => normalizeJob(id, j)) : [];
  const on = pickOn(raw);
  const crons: string[] = [];
  if (isRecord(on) && Array.isArray(on.schedule)) {
    for (const entry of on.schedule) if (isRecord(entry) && str(entry.cron)) crons.push(str(entry.cron));
  }
  const workflowRun: string[] = [];
  if (isRecord(on) && isRecord(on.workflow_run) && Array.isArray(on.workflow_run.workflows)) {
    for (const w of on.workflow_run.workflows) if (str(w)) workflowRun.push(str(w));
  }
  return {
    provider: "github",
    path,
    name: str(raw.name) || basenameNoExt(path),
    triggers: normalizeTriggers(on),
    jobs,
    concurrency: "concurrency" in raw,
    permissions: "permissions" in raw,
    crons,
    workflowRun,
  };
}

/* --------------------------------------------------------------- cloud build */

/** A Cloud Build step's command: entrypoint (when overridden) followed by args.
 *  `args` is a list of strings in the spec; tolerate a bare string too. */
function cloudBuildCommand(raw: Record<string, unknown>): string {
  const entrypoint = str(raw.entrypoint);
  const args = raw.args;
  const argStr = Array.isArray(args) ? args.map(scalarStr).join(" ") : typeof args === "string" ? args : "";
  return [entrypoint, argStr].filter(Boolean).join(" ");
}

/** Cloud Build `env` is a list of "KEY=VALUE" strings; tolerate a map form too.
 *  `secretEnv` names are appended with their value masked (the value lives in
 *  Secret Manager, not the file). */
function cloudBuildEnv(raw: Record<string, unknown>): [string, string][] {
  const out: [string, string][] = [];
  const env = raw.env;
  if (Array.isArray(env)) {
    for (const item of env) {
      const s = scalarStr(item);
      const eq = s.indexOf("=");
      if (eq === -1) out.push([s, ""]);
      else out.push([s.slice(0, eq), s.slice(eq + 1)]);
    }
  } else if (isRecord(env)) {
    out.push(...entriesOf(env));
  }
  if (Array.isArray(raw.secretEnv)) {
    for (const name of raw.secretEnv) if (str(name)) out.push([str(name), "(secret)"]);
  }
  return out;
}

/** `waitFor` is a list of step ids this step waits for; the literal "-" means
 *  "start at the beginning of the build" (no dependency), so it's dropped. */
function cloudBuildWaitFor(raw: Record<string, unknown>): string[] {
  if (!Array.isArray(raw.waitFor)) return [];
  return raw.waitFor.map(str).filter((id) => id && id !== "-");
}

function normalizeCloudBuildStep(raw: unknown): WorkflowStep {
  if (!isRecord(raw)) return { name: "", uses: "", run: "", shell: "", with: [], env: [], needs: [] };
  const image = str(raw.name);
  const run = cloudBuildCommand(raw);
  return {
    name: str(raw.id) || image || firstLine(run),
    uses: image,
    run,
    shell: "",
    with: [],
    env: cloudBuildEnv(raw),
    needs: cloudBuildWaitFor(raw),
  };
}

/** Parse a Cloud Build config (cloudbuild.yaml) into the shared model. A build has
 *  no job layer — it's an ordered list of container `steps` (a DAG via `waitFor`) —
 *  so it maps to a single "build" job holding those steps. Triggers (branch / tag /
 *  event) are configured in Cloud Build, not the file, so `triggers` is empty (we
 *  don't fabricate them). Non-Cloud-Build YAML (no `steps` array) → null. */
export function parseCloudBuild(path: string, raw: unknown): Workflow | null {
  if (!isRecord(raw) || !Array.isArray(raw.steps)) return null;
  const steps: WorkflowStep[] = [];
  for (const rawStep of raw.steps) {
    const step = normalizeCloudBuildStep(rawStep);
    // Cloud Build default: a step that omits `waitFor` waits for ALL prior steps
    // to finish (sequential). We model that as a dependency on the immediately
    // previous step — the transitive reduction that yields the same execution
    // order and renders as a clean chain. An explicit `waitFor` (including
    // ['-'] = "start immediately at the build's beginning") overrides it, so only
    // the genuinely-absent case gets this implicit edge. The previous step must
    // have a usable id (its name) to be referenced.
    if (isRecord(rawStep) && !("waitFor" in rawStep) && steps.length > 0) {
      const prev = steps[steps.length - 1];
      if (prev.name) step.needs = [prev.name];
    }
    steps.push(step);
  }
  return {
    provider: "cloudbuild",
    path,
    name: str(raw.name) || basenameNoExt(path),
    triggers: [],
    jobs: [{ id: "build", name: "build", runsOn: "", needs: [], steps, timeout: "", permissions: false }],
    concurrency: false,
    permissions: false,
    crons: [],
    workflowRun: [],
  };
}
