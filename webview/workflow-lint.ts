// Mechanical CI/CD footgun checks over the parsed workflow model — billing traps
// (a hung job burns GitHub's 360-minute default; duplicate runs on every push;
// minute-level crons) and the documented security traps (pull_request_target +
// checking out the PR head; untrusted PRs on self-hosted runners; branch-pinned
// third-party actions; default GITHUB_TOKEN permissions). Pure and structural
// (mirrors the host's Workflow shape), like schema-lint: every rule is grounded
// in documented GitHub Actions behavior and carries must-not-flag tests.

export interface LintStep {
  uses: string;
  with: [string, string][];
}
export interface LintJob {
  id: string;
  name: string;
  runsOn: string;
  steps: LintStep[];
  timeout: string;
  permissions: boolean;
}
export interface LintWorkflow {
  /** Which CI system this is. Every rule below is grounded in GitHub Actions
   *  behavior (the 360-minute default, GITHUB_TOKEN, pull_request_target…), so they
   *  only apply when this is "github". Absent → treated as github (back-compat). */
  provider?: "github" | "cloudbuild";
  triggers: Array<{ event: string }>;
  jobs: LintJob[];
  concurrency: boolean;
  permissions: boolean;
  crons: string[];
}

export type WorkflowWarnCode =
  | "no-timeout"
  | "no-concurrency"
  | "high-freq-cron"
  | "prt-checkout"
  | "self-hosted-pr"
  | "branch-pinned-action"
  | "no-permissions";

export interface WorkflowWarning {
  code: WorkflowWarnCode;
  /** i18n key; the view renders t(messageKey, vars) and t(messageKey+".short", vars). */
  messageKey: string;
  vars: Record<string, string>;
  /** Attachment point: workflow-level when both are absent. */
  jobId?: string;
  stepIndex?: number;
}

const KEY: Record<WorkflowWarnCode, string> = {
  "no-timeout": "cicd.warn.noTimeout",
  "no-concurrency": "cicd.warn.noConcurrency",
  "high-freq-cron": "cicd.warn.highFreqCron",
  "prt-checkout": "cicd.warn.prtCheckout",
  "self-hosted-pr": "cicd.warn.selfHostedPr",
  "branch-pinned-action": "cicd.warn.branchPinnedAction",
  "no-permissions": "cicd.warn.noPermissions",
};
const warn = (
  code: WorkflowWarnCode,
  vars: Record<string, string>,
  at: { jobId?: string; stepIndex?: number } = {},
): WorkflowWarning => ({ code, messageKey: KEY[code], vars, ...at });

/** How many times a cron's minute field fires per hour; null = syntax we don't
 *  understand (then we don't guess). Hour/day fields don't matter for the
 *  "minute-level schedule" billing check. */
export function cronRunsPerHour(cron: string): number | null {
  const minute = cron.trim().split(/\s+/)[0];
  if (!minute) return null;
  if (minute === "*") return 60;
  const step = /^\*\/(\d+)$/.exec(minute);
  if (step && Number(step[1]) > 0) return Math.ceil(60 / Number(step[1]));
  let count = 0;
  for (const part of minute.split(",")) {
    const range = /^(\d+)-(\d+)(?:\/(\d+))?$/.exec(part);
    if (range) {
      const s = Number(range[3] ?? 1);
      if (s <= 0 || Number(range[2]) < Number(range[1])) return null;
      count += Math.floor((Number(range[2]) - Number(range[1])) / s) + 1;
      continue;
    }
    if (/^\d+$/.test(part)) {
      count += 1;
      continue;
    }
    return null;
  }
  return count;
}

// First-party namespaces whose branches are maintained by GitHub itself — the
// supply-chain concern is third-party actions.
const FIRST_PARTY = /^(actions|github)\//;
// Mutable branch-style refs. Version tags (v4, v4.1.1) and commit SHAs are
// reproducible pins and must not be flagged.
const BRANCH_REF = /^(main|master|dev|develop|trunk|latest|HEAD)$/;

const PR_HEAD_REF = /head\.(sha|ref)|github\.event\.pull_request/;

/** All footgun warnings for one workflow. The checks below are GitHub-specific, so
 *  non-GitHub providers (Cloud Build) get none — emitting GitHub-worded warnings on
 *  them would be wrong. Cloud Build's own footguns aren't modeled yet. */
export function lintWorkflow(wf: LintWorkflow): WorkflowWarning[] {
  if (wf.provider && wf.provider !== "github") return [];
  const out: WorkflowWarning[] = [];
  const events = new Set(wf.triggers.map((t) => t.event));

  // --- billing ---------------------------------------------------------------
  for (const job of wf.jobs) {
    if (!job.timeout) out.push(warn("no-timeout", { job: job.name }, { jobId: job.id }));
  }
  if (!wf.concurrency && (events.has("push") || events.has("pull_request")) && wf.jobs.length > 0) {
    out.push(warn("no-concurrency", {}));
  }
  for (const cron of wf.crons) {
    const perHour = cronRunsPerHour(cron);
    if (perHour !== null && perHour >= 5) {
      out.push(warn("high-freq-cron", { cron, perHour: String(perHour) }));
    }
  }

  // --- security --------------------------------------------------------------
  if (events.has("pull_request_target")) {
    for (const job of wf.jobs) {
      job.steps.forEach((s, i) => {
        if (!s.uses.startsWith("actions/checkout")) return;
        const ref = s.with.find(([k]) => k === "ref")?.[1] ?? "";
        if (PR_HEAD_REF.test(ref)) out.push(warn("prt-checkout", { ref }, { jobId: job.id, stepIndex: i }));
      });
    }
  }
  if (events.has("pull_request") || events.has("pull_request_target")) {
    for (const job of wf.jobs) {
      if (/\bself-hosted\b/.test(job.runsOn))
        out.push(warn("self-hosted-pr", { runsOn: job.runsOn }, { jobId: job.id }));
    }
  }
  for (const job of wf.jobs) {
    job.steps.forEach((s, i) => {
      if (!s.uses || s.uses.startsWith("./") || s.uses.startsWith("docker://") || FIRST_PARTY.test(s.uses)) return;
      const at = s.uses.lastIndexOf("@");
      if (at === -1) return;
      const ref = s.uses.slice(at + 1);
      if (BRANCH_REF.test(ref))
        out.push(warn("branch-pinned-action", { uses: s.uses.slice(0, at), ref }, { jobId: job.id, stepIndex: i }));
    });
  }
  if (!wf.permissions && wf.jobs.length > 0 && !wf.jobs.every((j) => j.permissions)) {
    out.push(warn("no-permissions", {}));
  }

  return out;
}
