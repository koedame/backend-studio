// Platform / deploy config: read a project's deploy-target descriptor — a Cloudflare
// Workers wrangler.toml, a Vercel vercel.json, or a Fly fly.toml — and normalize what
// it declares (the service, its resource bindings, environments, routes, scheduled
// triggers and config vars) into one shape the UI renders. Each platform is a small
// adapter; the common model is the least common denominator across them. Pure: it
// operates on already-parsed objects (the host reads the file and runs the TOML/JSON
// parser), so it unit-tests directly. Read-only.
//
// Credential boundary: wrangler/vercel/fly config carries only binding NAMES and
// non-secret targets — never secret values. The one exception is Cloudflare Worker
// secrets read from sibling `.dev.vars*` files: those LOCAL DEV values cross to the
// webview MASKED (revealable), exactly like the `.env` Variables screen. They are
// dev placeholders — production secret values live encrypted on Cloudflare and are
// not readable here.

export type Platform = "cloudflare" | "vercel" | "fly";

export type BindingKind =
  | "database"
  | "kv"
  | "bucket"
  | "queue"
  | "queue-consumer"
  | "service"
  | "hyperdrive"
  | "durable-object"
  | "ai"
  | "vectorize"
  | "mount"
  | "other";

export interface Binding {
  kind: BindingKind;
  /** Binding name as the code references it (DB, R2, JOBS), or the resource name. */
  name: string;
  /** What it points at: a bucket / queue / service / database name, a mount path… */
  target?: string;
}
export interface Route {
  pattern: string;
  detail?: string;
}
export interface WorkerSecret {
  /** Secret name (the key in a `.dev.vars*` file). */
  name: string;
  /** Local dev value from `.dev.vars` (masked in the UI, revealable). Empty when no
   *  local file supplied a value (`inLocal` false). */
  value: string;
  /** A real local `.dev.vars` file supplied a value — readable here (masked). */
  inLocal: boolean;
  /** Declared in a template (`.dev.vars.example`) — documents the requirement; the
   *  value is not stored there. The production value lives encrypted on the deploy
   *  target and is never readable locally (a separate, always-unknown location). */
  inTemplate: boolean;
}
export interface PlatformEnv {
  /** "default" or a named environment (staging / production). */
  name: string;
  /** Deploy-name override (`[env.<x>] name = …` in wrangler). Without it, a
   *  non-default wrangler environment deploys as `<service>-<env>`. */
  serviceName?: string;
  bindings: Binding[];
  routes: Route[];
  crons: string[];
  /** Non-secret config values (e.g. wrangler [vars], fly [env], vercel env). */
  vars: [string, string][];
  /** Cloudflare Worker secrets declared in sibling `.dev.vars*` files (empty for
   *  Vercel/Fly, which have no `.dev.vars` concept). */
  secrets: WorkerSecret[];
}
export interface PlatformConfig {
  platform: Platform;
  /** Project-relative file. */
  file: string;
  /** Worker / app name. */
  service: string;
  /** A short runtime hint (compatibility_date, primary_region, …); "" if none. */
  runtime: string;
  environments: PlatformEnv[];
}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const recs = (v: unknown): Record<string, unknown>[] => arr(v).filter(isRec);
const emptyEnv = (name: string): PlatformEnv => ({ name, bindings: [], routes: [], crons: [], vars: [], secrets: [] });

/* --------------------------------------------------------------- Cloudflare */

/** Collect bindings/routes/crons/vars from one wrangler scope (top-level or an
 *  `[env.<name>]` block — they share the same shape). */
function wranglerScope(name: string, scope: Record<string, unknown>): PlatformEnv {
  const env = emptyEnv(name);
  if (str(scope.name)) env.serviceName = str(scope.name);
  for (const h of recs(scope.hyperdrive))
    env.bindings.push({ kind: "hyperdrive", name: str(h.binding), target: str(h.id) });
  for (const b of recs(scope.r2_buckets))
    env.bindings.push({ kind: "bucket", name: str(b.binding), target: str(b.bucket_name) });
  for (const k of recs(scope.kv_namespaces)) env.bindings.push({ kind: "kv", name: str(k.binding), target: str(k.id) });
  for (const d of recs(scope.d1_databases))
    env.bindings.push({ kind: "database", name: str(d.binding), target: str(d.database_name) || str(d.database_id) });
  for (const s of recs(scope.services))
    env.bindings.push({ kind: "service", name: str(s.binding), target: str(s.service) });
  for (const v of recs(scope.vectorize))
    env.bindings.push({ kind: "vectorize", name: str(v.binding), target: str(v.index_name) });
  if (isRec(scope.ai) && scope.ai.binding) env.bindings.push({ kind: "ai", name: str(scope.ai.binding) });
  if (isRec(scope.durable_objects))
    for (const d of recs(scope.durable_objects.bindings))
      env.bindings.push({ kind: "durable-object", name: str(d.name), target: str(d.class_name) });
  if (isRec(scope.queues)) {
    for (const p of recs(scope.queues.producers))
      env.bindings.push({ kind: "queue", name: str(p.binding) || str(p.queue), target: str(p.queue) });
    for (const c of recs(scope.queues.consumers))
      env.bindings.push({ kind: "queue-consumer", name: str(c.queue), target: str(c.dead_letter_queue) });
  }
  if (isRec(scope.vars)) for (const [k, val] of Object.entries(scope.vars)) env.vars.push([k, scalar(val)]);
  // routes: a `routes` array of {pattern, custom_domain} or a single `route` string.
  for (const r of arr(scope.routes)) {
    if (isRec(r))
      env.routes.push({ pattern: str(r.pattern), detail: r.custom_domain ? "custom domain" : str(r.zone_name) });
    else if (typeof r === "string") env.routes.push({ pattern: r });
  }
  if (str(scope.route)) env.routes.push({ pattern: str(scope.route) });
  if (isRec(scope.triggers)) for (const c of arr(scope.triggers.crons)) if (str(c)) env.crons.push(str(c));
  return env;
}

export function parseWrangler(raw: unknown, file: string): PlatformConfig | null {
  if (!isRec(raw)) return null;
  const environments = [wranglerScope("default", raw)];
  if (isRec(raw.env)) {
    for (const [name, scope] of Object.entries(raw.env))
      if (isRec(scope)) environments.push(wranglerScope(name, scope));
  }
  return {
    platform: "cloudflare",
    file,
    service: str(raw.name) || basename(file),
    runtime: str(raw.compatibility_date),
    environments,
  };
}

/* -------------------------------------- Cloudflare Worker secrets (.dev.vars) */

/** Classify a `.dev.vars*` filename into the environment it targets and whether it
 *  is a committed template (`.dev.vars.example` — keys document required secrets,
 *  values ignored). Returns null for any other filename.
 *    .dev.vars                    → { env: "default",    template: false }
 *    .dev.vars.production         → { env: "production", template: false }
 *    .dev.vars.example            → { env: "default",    template: true  }
 *    .dev.vars.production.example → { env: "production", template: true  } */
export function classifyDevVars(name: string): { env: string; template: boolean } | null {
  if (name !== ".dev.vars" && !name.startsWith(".dev.vars.")) return null;
  let rest = name.slice(".dev.vars".length); // "" | ".production" | ".example" | ".production.example"
  let template = false;
  if (rest.endsWith(".example")) {
    template = true;
    rest = rest.slice(0, -".example".length);
  }
  const env = rest.startsWith(".") ? rest.slice(1) : "default";
  return env === "" ? null : { env, template }; // ".dev.vars." with nothing after — malformed
}

export interface DevVarsFile {
  /** Target environment name (from classifyDevVars). */
  env: string;
  /** True for a template file (`.dev.vars.example`). */
  template: boolean;
  /** Parsed KEY=value map (the host reads + dotenv-parses the file). */
  vars: Record<string, string>;
}

/** Fold parsed `.dev.vars*` files into per-environment secret lists, recording each
 *  key's provenance independently: `inTemplate` (declared in a `.dev.vars.example`)
 *  and `inLocal` (a real `.dev.vars` supplied a value). A real value populates
 *  `value`; a template never overwrites it. Order-independent. Keys sorted. */
export function foldDevVars(files: DevVarsFile[]): Record<string, WorkerSecret[]> {
  const byEnv = new Map<string, Map<string, WorkerSecret>>();
  for (const f of files) {
    let keys = byEnv.get(f.env);
    if (!keys) {
      keys = new Map();
      byEnv.set(f.env, keys);
    }
    for (const [name, value] of Object.entries(f.vars)) {
      const cur = keys.get(name) ?? { name, value: "", inLocal: false, inTemplate: false };
      if (f.template) cur.inTemplate = true;
      else {
        cur.inLocal = true;
        cur.value = value;
      }
      keys.set(name, cur);
    }
  }
  const out: Record<string, WorkerSecret[]> = {};
  for (const [env, keys] of byEnv) out[env] = [...keys.values()].sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/** Attach per-environment Worker secrets to a wrangler config: secrets for an
 *  existing environment are set on it; secrets for an environment the wrangler file
 *  doesn't declare (a stray `.dev.vars.<env>`) become a secrets-only environment so
 *  they aren't silently dropped. Mutates and returns the config. */
export function withWorkerSecrets(config: PlatformConfig, byEnv: Record<string, WorkerSecret[]>): PlatformConfig {
  for (const env of config.environments) if (byEnv[env.name]) env.secrets = byEnv[env.name];
  const known = new Set(config.environments.map((e) => e.name));
  for (const [name, secrets] of Object.entries(byEnv)) {
    if (!known.has(name) && secrets.length) config.environments.push({ ...emptyEnv(name), secrets });
  }
  return config;
}

/* --------------------------------------------------------------- Vercel */

export function parseVercel(raw: unknown, file: string): PlatformConfig | null {
  if (!isRec(raw)) return null;
  const env = emptyEnv("default");
  for (const c of recs(raw.crons)) if (str(c.schedule)) env.crons.push(str(c.schedule));
  for (const r of recs(raw.rewrites))
    env.routes.push({ pattern: str(r.source), detail: `rewrite → ${str(r.destination)}` });
  for (const r of recs(raw.redirects))
    env.routes.push({ pattern: str(r.source), detail: `redirect → ${str(r.destination)}` });
  if (isRec(raw.env)) for (const [k, v] of Object.entries(raw.env)) env.vars.push([k, scalar(v)]);
  const regions = arr(raw.regions).map(str).filter(Boolean);
  return {
    platform: "vercel",
    file,
    service: str(raw.name) || basename(file),
    runtime: regions.length ? regions.join(", ") : "",
    environments: [env],
  };
}

/* --------------------------------------------------------------- Fly */

export function parseFly(raw: unknown, file: string): PlatformConfig | null {
  if (!isRec(raw)) return null;
  const env = emptyEnv("default");
  if (isRec(raw.env)) for (const [k, v] of Object.entries(raw.env)) env.vars.push([k, scalar(v)]);
  for (const m of recs(raw.mounts))
    env.bindings.push({ kind: "mount", name: str(m.source), target: str(m.destination) });
  if (isRec(raw.mount) && (raw.mount.source || raw.mount.destination))
    env.bindings.push({ kind: "mount", name: str(raw.mount.source), target: str(raw.mount.destination) });
  for (const s of recs(raw.services)) {
    const port = s.internal_port != null ? String(scalar(s.internal_port)) : "";
    if (port) env.routes.push({ pattern: `:${port}`, detail: str(s.protocol) || "tcp" });
  }
  if (isRec(raw.http_service) && raw.http_service.internal_port != null) {
    env.routes.push({ pattern: `:${scalar(raw.http_service.internal_port)}`, detail: "http" });
  }
  return {
    platform: "fly",
    file,
    service: str(raw.app) || basename(file),
    runtime: str(raw.primary_region),
    environments: [env],
  };
}

function scalar(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}
function basename(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.(toml|json)$/i, "");
}
