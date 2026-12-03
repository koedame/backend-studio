// Parse a local vulnerability scanner's JSON output for a container base image
// into severity counts. Pure (the host runs the scanner; this just reads the
// result), so it unit-tests directly.
//
// We support Trivy and Grype — both free, no-auth, and emit clean per-image JSON.
// Read-only: we surface counts only; we never patch or pull on the user's behalf.
// When no scanner is installed the host reports "unavailable" (never a fake
// "clean"), mirroring the package OSV honesty rule.

export type Scanner = "trivy" | "grype";
export type Severity = "critical" | "high" | "medium" | "low" | "unknown";

export interface SeverityCounts {
  critical: number;
  high: number;
  medium: number;
  low: number;
  unknown: number;
  total: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const SEVERITIES: Severity[] = ["critical", "high", "medium", "low", "unknown"];

/** Map a scanner's severity string to a bucket. Anything outside the known set
 *  (Grype's "Negligible", empty, etc.) lands in "unknown" rather than being
 *  dropped, so the total never undercounts. */
export function normSeverity(s: string): Severity {
  const x = s.trim().toLowerCase();
  return (SEVERITIES as string[]).includes(x) ? (x as Severity) : "unknown";
}

const emptyCounts = (): SeverityCounts => ({ critical: 0, high: 0, medium: 0, low: 0, unknown: 0, total: 0 });

function tally(severities: string[]): SeverityCounts {
  const c = emptyCounts();
  for (const s of severities) {
    c[normSeverity(s)]++;
    c.total++;
  }
  return c;
}

/** Parse `trivy image -f json` for one image. Trivy returns
 *  { Results: [ { Vulnerabilities: [ { Severity } ] } ] } (Vulnerabilities may be
 *  null when a result has none). */
export function parseTrivy(json: unknown): SeverityCounts {
  const results = isRecord(json) && Array.isArray(json.Results) ? json.Results : [];
  const sev: string[] = [];
  for (const r of results) {
    const vulns = isRecord(r) && Array.isArray(r.Vulnerabilities) ? r.Vulnerabilities : [];
    for (const v of vulns) if (isRecord(v) && typeof v.Severity === "string") sev.push(v.Severity);
  }
  return tally(sev);
}

/** Parse `grype <ref> -o json`: { matches: [ { vulnerability: { severity } } ] }. */
export function parseGrype(json: unknown): SeverityCounts {
  const matches = isRecord(json) && Array.isArray(json.matches) ? json.matches : [];
  const sev: string[] = [];
  for (const m of matches) {
    const v = isRecord(m) ? m.vulnerability : null;
    if (isRecord(v) && typeof v.severity === "string") sev.push(v.severity);
  }
  return tally(sev);
}

/** Parse the scanner's output by kind. */
export function parseScan(scanner: Scanner, json: unknown): SeverityCounts {
  return scanner === "trivy" ? parseTrivy(json) : parseGrype(json);
}

/** The most severe non-empty bucket — drives the badge colour. null when clean. */
export function worstSeverity(c: SeverityCounts): Severity | null {
  for (const s of SEVERITIES) if (s !== "unknown" && c[s] > 0) return s;
  return c.unknown > 0 ? "unknown" : null;
}

/** Choose a scanner from those found on PATH, preferring Trivy (faster, severity
 *  filter) then Grype. null when neither is installed → host reports unavailable. */
export function pickScanner(available: { trivy?: boolean; grype?: boolean }): Scanner | null {
  if (available.trivy) return "trivy";
  if (available.grype) return "grype";
  return null;
}
