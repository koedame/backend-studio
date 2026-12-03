import type { PgConnection } from "./db";

/** What the first-run wizard auto-detected from the workspace. */
export interface SetupDraft {
  name: string;
  compose?: string;
  envFiles: string[];
  database: PgConnection[];
  areas: string[];
}

interface ComposeService {
  image?: string;
  ports?: Array<string | number>;
  environment?: Record<string, string | number> | string[];
}
interface ComposeFile {
  services?: Record<string, ComposeService>;
}

/** Compose `environment` may be a map or a list of "KEY=VALUE" — normalize to a map. */
function toEnvMap(environment: ComposeService["environment"]): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(environment)) {
    for (const item of environment) {
      const s = String(item);
      const eq = s.indexOf("=");
      if (eq > 0) out[s.slice(0, eq)] = s.slice(eq + 1);
    }
  } else if (environment && typeof environment === "object") {
    for (const [k, v] of Object.entries(environment)) out[k] = String(v);
  }
  return out;
}

/** A `${VAR:-default}` / `${VAR}` token resolved to a concrete literal: the
 *  default for `${VAR:-default}`, "" for a bare `${VAR}` (no default), else the
 *  value unchanged. Used for non-secret fields (port) that need a real value. */
function literalDefault(v: string): string {
  const m = v.match(/^\$\{[A-Za-z_][A-Za-z0-9_]*(?::?-([^}]*))?\}$/);
  return m ? (m[1] ?? "") : v;
}

// Sentinel wrapped around a masked `${…}` token: a private-use code point can
// never appear in a compose file, and stays visible in the source.
const MASK = "\uE000";

/** Host port mapped to `container` (e.g. "5432") from a compose `ports` list.
 *  A `${VAR:-46432}` host token contains a ':' — mask `${…}` before splitting so
 *  the mapping isn't torn apart. Returns the raw token (caller resolves it). */
function hostPort(ports: ComposeService["ports"], container: string): string | undefined {
  for (const p of ports ?? []) {
    const masked: string[] = [];
    const s = String(p)
      .replace(/\/(tcp|udp)$/, "")
      .replace(/\$\{[^{}]*\}/g, (m) => `${MASK}${masked.push(m) - 1}${MASK}`);
    const parts = s.split(":").map((seg) => seg.replace(/\uE000(\d+)\uE000/g, (_, i) => masked[+i]));
    if (parts.length && literalDefault(parts[parts.length - 1]) === container) {
      return parts.length > 1 ? parts[parts.length - 2] : parts[0];
    }
  }
  return undefined;
}

/** `${VAR:-default}` / `${VAR}` → `${VAR}` (a reference, not a secret); literals
 *  are kept as-is. */
export function normalizeSecret(v: string): string {
  const m = v.match(/^\$\{([A-Za-z_][A-Za-z0-9_]*)(:-[^}]*)?\}$/);
  return m ? `\${${m[1]}}` : v;
}

/** Detect PostgreSQL connections from a parsed compose file — the only DB kind
 *  db.ts can connect to. Port/user/db come from the service's ports + env. */
export function detectDbConnections(compose: ComposeFile): PgConnection[] {
  const out: PgConnection[] = [];
  for (const [name, def] of Object.entries(compose.services ?? {})) {
    if (!/postgres/i.test(def.image ?? "")) continue;
    const env = toEnvMap(def.environment);
    const port = hostPort(def.ports, "5432");
    // A postgres image with no server config — no POSTGRES_* env and no published
    // 5432 — is a client/tool container (e.g. a one-off `psql` runner), not a
    // server to connect to. Skip it so detection doesn't surface phantom DBs.
    const isServer = Object.keys(env).some((k) => /^POSTGRES_/.test(k)) || port !== undefined;
    if (!isServer) continue;
    out.push({
      name,
      kind: "PostgreSQL",
      host: "localhost",
      // Resolve `${VAR:-46432}` to its default; fall back to 5432 when unknown.
      port: Number(literalDefault(port ?? env.PGPORT ?? "5432")) || 5432,
      user: env.POSTGRES_USER ?? "postgres",
      password: normalizeSecret(env.POSTGRES_PASSWORD ?? ""),
      database: env.POSTGRES_DB ?? env.POSTGRES_USER ?? "postgres",
    });
  }
  return out;
}

/** Activity-bar areas to enable from what was detected. */
export function detectedAreas(d: Pick<SetupDraft, "compose" | "envFiles" | "database">): string[] {
  const areas: string[] = [];
  if (d.database.length) areas.push("database");
  if (d.compose) areas.push("containers");
  if (d.envFiles.length) areas.push("env");
  return areas;
}
