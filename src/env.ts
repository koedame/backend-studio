/** Parse a .env file body into a map. Minimal: `KEY=VALUE` per line, ignores
 *  blanks and `#` comments, strips surrounding single/double quotes. */
export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    if (!key) continue;
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

/** Layer env maps so later sources win (like dotenv-flow / Next.js / Vite): the
 *  base `.env`, then a connection's own `.env.<mode>`, then `process.env` on top.
 *  A `${VAR}` set in a later map overrides the same key in an earlier one. */
export function layerEnvMaps(...maps: Array<Record<string, string | undefined>>): Record<string, string | undefined> {
  return Object.assign({}, ...maps);
}

/** Maps of `file → { VAR → value }` for resolving file-scoped `${file::VAR}`
 *  references. Each entry is one parsed dotenv file. */
export type FileEnvMaps = Record<string, Record<string, string>>;

// The body holds no brace, so a `${` without its `}` costs the scan only up to the
// next brace — linear in the length of the value, whatever the input.
const REF = /\$\{([^{}]+)\}/g;
// The body after `${` (or after `file::`): a NAME, optionally `:-default` / `-default`.
const BODY = /^([A-Za-z_][A-Za-z0-9_]*)(?::?-(.*))?$/;

/** Resolve one `${…}` body. `null` means "not a reference" (leave the text as-is).
 *  - `file::VAR[:-default]` → from that file's map only (no `env` / `process.env`
 *    fallback: the file is the explicit, named source).
 *  - `VAR[:-default]`       → from the layered `env` map. */
function resolveRef(inner: string, env: Record<string, string | undefined>, fileMaps: FileEnvMaps): string | null {
  const sep = inner.indexOf("::");
  if (sep >= 0) {
    const file = inner.slice(0, sep);
    const m = inner.slice(sep + 2).match(BODY);
    if (!file || !m) return null;
    return fileMaps[file]?.[m[1]] ?? m[2] ?? "";
  }
  const m = inner.match(BODY);
  if (!m) return null;
  return env[m[1]] ?? m[2] ?? "";
}

/** Replace `${VAR}` references in a string. Supports the compose / .env default
 *  syntax `${VAR:-default}` / `${VAR-default}`, and file-scoped `${file::VAR}`
 *  (resolved from `fileMaps[file]`). A missing var with no default → "". Anything
 *  inside `${…}` that isn't a valid reference is left untouched. */
export function interpolate(
  value: string,
  env: Record<string, string | undefined>,
  fileMaps: FileEnvMaps = {},
): string {
  return value.replace(REF, (whole, inner) => {
    const r = resolveRef(inner, env, fileMaps);
    return r === null ? whole : r;
  });
}

/** Deep-interpolate `${VAR}` / `${file::VAR}` across every string in a JSON-like value. */
export function interpolateDeep<T>(value: T, env: Record<string, string | undefined>, fileMaps: FileEnvMaps = {}): T {
  if (typeof value === "string") return interpolate(value, env, fileMaps) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => interpolateDeep(v, env, fileMaps)) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = interpolateDeep(v, env, fileMaps);
    return out as T;
  }
  return value;
}

/** The dotenv files referenced by `${file::VAR}` tokens anywhere in `value`, so
 *  the host knows which files to load before interpolating. Bare `${VAR}` refs
 *  contribute nothing (they come from the layered map, not a named file). */
export function collectRefFiles(value: unknown): string[] {
  const files = new Set<string>();
  const scan = (s: string) => {
    for (const m of s.matchAll(REF)) {
      const sep = m[1].indexOf("::");
      if (sep > 0) files.add(m[1].slice(0, sep));
    }
  };
  const walk = (v: unknown) => {
    if (typeof v === "string") scan(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(value);
  return [...files];
}
