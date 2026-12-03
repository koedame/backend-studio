// Detect the hosting provider of a database connection from its host/url, so the
// connection switcher can badge it (Neon, PlanetScale, Supabase, AWS, …). Pure
// (operates on the connection strings) so it unit-tests directly; the host runs
// it when building the public config. The raw host string is NOT sent to the
// webview — only the detected provider id — keeping the credential boundary.

export type Provider =
  | "neon"
  | "planetscale"
  | "supabase"
  | "aws"
  | "gcp"
  | "azure"
  | "cockroach"
  | "timescale"
  | "render"
  | "railway"
  | "fly"
  | "digitalocean"
  | "heroku";

// Host/url substrings that identify each provider, most specific first.
const RULES: { provider: Provider; re: RegExp }[] = [
  { provider: "neon", re: /\bneon\.tech|pooler\.[^ ]*neon|neon\.build/i },
  { provider: "planetscale", re: /psdb\.cloud|planetscale|\bpscale\b/i },
  { provider: "supabase", re: /supabase\.(co|com|net|in)|pooler\.supabase/i },
  { provider: "cockroach", re: /cockroachlabs\.cloud|\bcrdb\b/i },
  { provider: "timescale", re: /tsdb\.cloud|timescale/i },
  { provider: "render", re: /\.render\.com|\.frankfurt-postgres\.render/i },
  { provider: "railway", re: /railway\.app|rlwy\.net|railway\.internal/i },
  { provider: "fly", re: /\.fly\.dev|flycast|\.internal\b.*fly/i },
  { provider: "digitalocean", re: /ondigitalocean\.com/i },
  { provider: "heroku", re: /amazonaws\.com.*heroku|compute-1\.amazonaws.*heroku|heroku/i },
  { provider: "aws", re: /\.rds\.amazonaws\.com|\.rds\.|\.amazonaws\.com|\baws\b/i },
  { provider: "gcp", re: /cloudsql|\.gcp\.|googleapis\.com|cloud\.google|\bg\.run\b/i },
  { provider: "azure", re: /database\.azure\.com|\.azure\.com|\bazure\b/i },
];

/** The literal value of a connection field for matching: a `${VAR:-default}`
 *  token contributes its default, a bare `${VAR}` (unknown at config time)
 *  contributes nothing, and inline `${…}` tokens are blanked out so the
 *  surrounding literal (e.g. a host suffix) still matches. */
function literalOf(v?: string): string {
  if (!v) return "";
  const whole = v.match(/^\$\{[A-Za-z_][A-Za-z0-9_]*(?::?-([^}]*))?\}$/);
  if (whole) return whole[1] ?? "";
  return v.replace(/\$\{[^{}]*\}/g, " ");
}

/** Detect the provider from a connection's host and/or url. Returns undefined
 *  when nothing matches (a plain localhost / Docker service / unknown host). */
export function detectProvider(host?: string, url?: string): Provider | undefined {
  const hay = `${literalOf(host)} ${literalOf(url)}`.trim();
  if (!hay) return undefined;
  for (const r of RULES) if (r.re.test(hay)) return r.provider;
  return undefined;
}
