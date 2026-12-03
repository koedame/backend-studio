// Collect scheduled jobs (cron) from the places a backend declares them — crontab
// files, GitHub Actions `schedule:` triggers, Cloudflare Workers (wrangler) cron
// triggers, Vercel `crons`, and Kubernetes CronJobs. Each source is a small adapter
// that normalizes to ScheduledJob. Pure: it operates on file text / already-parsed
// objects (the host does the I/O and the YAML/TOML/JSON parsing), so it unit-tests
// directly. Read-only — Backend Studio shows the schedule, it never installs a
// crontab or triggers a run. The cron math (human description, next run) lives in
// webview/cron.ts since it needs "now".

export type ScheduleSourceKind = "crontab" | "github" | "wrangler" | "vercel" | "kubernetes";

export interface ScheduledJob {
  /** Raw cron expression (5-field or an @macro). The webview computes the next run. */
  expr: string;
  /** What runs: a crontab command or a Vercel path; "" when the platform runs a
   *  handler / workflow with no single command (a GitHub workflow, a Worker's
   *  scheduled() handler). */
  command: string;
  /** A human label: a workflow / CronJob / Worker name, or a crontab comment. */
  name: string;
  source: ScheduleSourceKind;
  /** Project-relative source file. */
  file: string;
  /** Declared timezone: "UTC", "local", or an IANA zone — so the next run is
   *  computed in the right zone and the row can note it. */
  tz: string;
}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const unquote = (s: string): string => s.replace(/^["']|["']$/g, "");
const basename = (path: string): string => (path.split("/").pop() ?? path).replace(/\.(ya?ml|toml|json)$/i, "");

/** Parse a crontab file. Honors `CRON_TZ` / `TZ` lines (they set the zone for the
 *  lines below), skips other ENV assignments and comments, and keeps a preceding
 *  `# comment` as the job's label. Assumes user-crontab format (5 fields + command),
 *  not the system `/etc/crontab` 6-field form. */
export function parseCrontab(text: string, file: string): ScheduledJob[] {
  const jobs: ScheduledJob[] = [];
  let tz = "local";
  let comment = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      comment = "";
      continue;
    }
    if (line.startsWith("#")) {
      comment = line.replace(/^#+\s*/, "").trim();
      continue;
    }
    const tzm = /^(?:CRON_TZ|TZ)\s*=\s*(.+)$/i.exec(line);
    if (tzm) {
      tz = unquote(tzm[1].trim());
      continue;
    }
    // Other ENV assignments (SHELL=, PATH=, FOO=bar) aren't cron lines.
    if (!line.startsWith("@") && /^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(line)) {
      comment = "";
      continue;
    }
    const tokens = line.split(/\s+/);
    let expr: string;
    let rest: string[];
    if (line.startsWith("@")) {
      expr = tokens[0];
      rest = tokens.slice(1);
    } else {
      if (tokens.length < 6) {
        comment = "";
        continue; // need 5 cron fields + a command
      }
      expr = tokens.slice(0, 5).join(" ");
      rest = tokens.slice(5);
    }
    jobs.push({ expr, command: rest.join(" "), name: comment, source: "crontab", file, tz });
    comment = "";
  }
  return jobs;
}

/** Pull cron schedules out of a parsed GitHub Actions workflow (`on.schedule`).
 *  Handles the YAML 1.1 "Norway problem" (`on` parses as the boolean true) the same
 *  way workflows.ts does. Schedules run in UTC. */
export function parseGithubSchedules(raw: unknown, file: string): ScheduledJob[] {
  if (!isRec(raw)) return [];
  const on = "on" in raw ? raw.on : raw.true;
  const sched = isRec(on) ? on.schedule : undefined;
  if (!Array.isArray(sched)) return [];
  const name = str(raw.name) || basename(file);
  const jobs: ScheduledJob[] = [];
  for (const s of sched) {
    const expr = isRec(s) ? str(s.cron) : "";
    if (expr) jobs.push({ expr, command: "", name, source: "github", file, tz: "UTC" });
  }
  return jobs;
}

/** Pull cron triggers out of a parsed wrangler.toml. Top-level `[triggers].crons`
 *  plus any `[env.<name>.triggers]` — but the same schedule is deduped across
 *  environments (wrangler requires it be repeated per env), so it shows once.
 *  Worker cron runs in UTC. */
export function parseWranglerCrons(raw: unknown, file: string): ScheduledJob[] {
  if (!isRec(raw)) return [];
  const name = str(raw.name);
  const out: ScheduledJob[] = [];
  const seen = new Set<string>();
  const add = (crons: unknown) => {
    if (!Array.isArray(crons)) return;
    for (const c of crons) {
      const expr = str(c).trim();
      if (expr && !seen.has(expr)) {
        seen.add(expr);
        out.push({ expr, command: "", name, source: "wrangler", file, tz: "UTC" });
      }
    }
  };
  if (isRec(raw.triggers)) add(raw.triggers.crons);
  if (isRec(raw.env))
    for (const env of Object.values(raw.env)) {
      if (isRec(env) && isRec(env.triggers)) add(env.triggers.crons);
    }
  return out;
}

/** Pull cron jobs out of a parsed vercel.json (`crons: [{ path, schedule }]`). The
 *  path is the route Vercel invokes. Vercel cron runs in UTC. */
export function parseVercelCrons(raw: unknown, file: string): ScheduledJob[] {
  if (!isRec(raw) || !Array.isArray(raw.crons)) return [];
  const out: ScheduledJob[] = [];
  for (const c of raw.crons) {
    if (!isRec(c)) continue;
    const expr = str(c.schedule).trim();
    const path = str(c.path);
    if (expr) out.push({ expr, command: path, name: path, source: "vercel", file, tz: "UTC" });
  }
  return out;
}

function k8sCommand(spec: Record<string, unknown>): string {
  const jt = isRec(spec.jobTemplate) ? spec.jobTemplate : {};
  const jtSpec = isRec(jt.spec) ? jt.spec : {};
  const tmpl = isRec(jtSpec.template) ? jtSpec.template : {};
  const podSpec = isRec(tmpl.spec) ? tmpl.spec : {};
  const containers = Array.isArray(podSpec.containers) ? podSpec.containers : [];
  const c = containers.find(isRec);
  if (!c) return "";
  const parts: string[] = [];
  if (Array.isArray(c.command)) parts.push(...c.command.map(str));
  if (Array.isArray(c.args)) parts.push(...c.args.map(str));
  if (parts.length) return parts.filter(Boolean).join(" ");
  return str(c.image);
}

/** Pull jobs out of parsed Kubernetes manifests (a file can hold several docs via
 *  `---`). For each `kind: CronJob`, the schedule, optional `spec.timeZone` (UTC by
 *  default), name, and the first container's command/args (else its image). */
export function parseK8sCronJobs(docs: unknown[], file: string): ScheduledJob[] {
  const out: ScheduledJob[] = [];
  for (const doc of docs) {
    if (!isRec(doc) || doc.kind !== "CronJob") continue;
    const spec = isRec(doc.spec) ? doc.spec : {};
    const expr = str(spec.schedule).trim();
    if (!expr) continue;
    const meta = isRec(doc.metadata) ? doc.metadata : {};
    out.push({
      expr,
      command: k8sCommand(spec),
      name: str(meta.name),
      source: "kubernetes",
      file,
      tz: str(spec.timeZone) || "UTC",
    });
  }
  return out;
}
