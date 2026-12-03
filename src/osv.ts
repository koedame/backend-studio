// Map resolved packages to OSV.dev vulnerability queries and parse the responses.
// Pure (operates on already-fetched JSON) so it unit-tests directly; the actual
// network calls live in extension.ts. OSV (https://osv.dev) covers every
// ecosystem the Packages screen reads in a single API, so one querybatch audits
// a whole manifest regardless of language.
//
// Read-only: we report whether a resolved version has known advisories and show
// their details — we never change anything. The webview stays offline; the host
// makes the requests and forwards only the results.

import type { Ecosystem } from "./packages";

/** Our ecosystem tags → OSV's ecosystem identifiers
 *  (https://ossf.github.io/osv-schema/#defined-ecosystems). */
export const OSV_ECOSYSTEM: Record<Ecosystem, string> = {
  npm: "npm",
  cargo: "crates.io",
  python: "PyPI",
  ruby: "RubyGems",
  composer: "Packagist",
  go: "Go",
};

/** A resolved package to check: its name, ecosystem, and concrete version. */
export interface AuditPkg {
  name: string;
  ecosystem: Ecosystem;
  version: string;
}

export interface OsvBatchBody {
  queries: { package: { ecosystem: string; name: string }; version: string }[];
}

/** Build an OSV `querybatch` body from resolved packages. A package with no
 *  concrete version is dropped (OSV matches by version — without one it can't be
 *  checked, and the caller reports it as "unknown" rather than "clean"). Returns
 *  the body plus the parallel list of names actually queried, so the response —
 *  aligned to `queries` by index — can be mapped back to package names. OSV
 *  accepts Go versions with or without the `v` prefix, so versions pass through
 *  as the resolver produced them. */
export function buildBatchQuery(pkgs: AuditPkg[]): { body: OsvBatchBody; queried: string[] } {
  const queries: OsvBatchBody["queries"] = [];
  const queried: string[] = [];
  for (const p of pkgs) {
    const version = (p.version ?? "").trim();
    if (!version || !OSV_ECOSYSTEM[p.ecosystem]) continue;
    queries.push({ package: { ecosystem: OSV_ECOSYSTEM[p.ecosystem], name: p.name }, version });
    queried.push(p.name);
  }
  return { body: { queries }, queried };
}

/** One package's advisory ids, from a `querybatch` result. */
export type AuditVulns = Record<string, { ids: string[] }>;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Map an OSV `querybatch` response back to per-package advisory ids, keeping
 *  only packages with at least one advisory. `queried` must be the name list
 *  `buildBatchQuery` returned (same order as the queries). A clean package comes
 *  back as `{}` (no `vulns`) and is simply omitted. */
export function parseBatchResult(queried: string[], response: unknown): AuditVulns {
  const results = isRecord(response) && Array.isArray(response.results) ? response.results : [];
  const out: AuditVulns = {};
  results.forEach((res, i) => {
    const name = queried[i];
    if (!name || !isRecord(res) || !Array.isArray(res.vulns)) return;
    const ids = res.vulns.map((v) => (isRecord(v) && typeof v.id === "string" ? v.id : "")).filter(Boolean);
    if (ids.length) out[name] = { ids: [...new Set(ids)] };
  });
  return out;
}

export type Severity = "critical" | "high" | "moderate" | "low" | "unknown";

/** Parsed advisory detail for the package detail panel. */
export interface Advisory {
  id: string;
  summary: string;
  severity: Severity;
  aliases: string[];
  /** Versions that fix this advisory for the package (from OSV `fixed` events). */
  fixed: string[];
  url: string;
  /** The database the advisory text comes from, when its licence asks for credit. */
  source: AdvisorySource | null;
}

/** An advisory database OSV aggregates, with the licence its records are under. */
export interface AdvisorySource {
  name: string;
  url: string;
  license: string;
  licenseUrl: string;
}

const CC_BY_4 = { license: "CC BY 4.0", licenseUrl: "https://creativecommons.org/licenses/by/4.0/" };
const CC0_1 = { license: "CC0 1.0", licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/" };

/** The originating database for an advisory id, by its prefix. Names and licences
 *  are the ones OSV lists for its data sources (google.github.io/osv.dev/data/);
 *  CC BY 4.0 asks for credit and a link to the licence, so the panel shows them.
 *  An id from a source not listed here gets the OSV credit alone. */
export function advisorySource(id: string): AdvisorySource | null {
  if (id.startsWith("GHSA-"))
    return { name: "GitHub Advisory Database", url: "https://github.com/advisories", ...CC_BY_4 };
  if (id.startsWith("PYSEC-"))
    return { name: "PyPI Advisory Database", url: "https://github.com/pypa/advisory-database", ...CC_BY_4 };
  if (id.startsWith("GO-")) return { name: "Go Vulnerability Database", url: "https://pkg.go.dev/vuln/", ...CC_BY_4 };
  if (id.startsWith("RUSTSEC-")) return { name: "RustSec Advisory Database", url: "https://rustsec.org/", ...CC0_1 };
  return null;
}

const SEVERITY: Record<string, Severity> = {
  critical: "critical",
  high: "high",
  moderate: "moderate",
  medium: "moderate",
  low: "low",
};

/** Normalize a GitHub-advisory severity string ("CRITICAL"/"HIGH"/"MODERATE"/
 *  "LOW", also "MEDIUM") to our bucket. Anything else → "unknown". */
export function normalizeSeverity(s: unknown): Severity {
  return typeof s === "string" ? (SEVERITY[s.trim().toLowerCase()] ?? "unknown") : "unknown";
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Pick the most useful link for an advisory: an ADVISORY reference if present,
 *  otherwise the first web reference, otherwise the canonical osv.dev page. */
function advisoryUrl(vuln: Record<string, unknown>, id: string): string {
  const refs = Array.isArray(vuln.references) ? vuln.references : [];
  const advisory = refs.find((r) => isRecord(r) && r.type === "ADVISORY" && typeof r.url === "string");
  if (advisory && isRecord(advisory)) return str(advisory.url);
  const web = refs.find((r) => isRecord(r) && typeof r.url === "string");
  if (web && isRecord(web)) return str(web.url);
  return `https://osv.dev/vulnerability/${id}`;
}

/** Collect the fixed versions for `name` from an OSV vuln's `affected` ranges.
 *  Only the entries for this package are considered (a vuln can list several). */
function fixedVersions(vuln: Record<string, unknown>, name: string): string[] {
  const affected = Array.isArray(vuln.affected) ? vuln.affected : [];
  const fixed = new Set<string>();
  for (const a of affected) {
    if (!isRecord(a) || !isRecord(a.package) || a.package.name !== name) continue;
    const ranges = Array.isArray(a.ranges) ? a.ranges : [];
    for (const r of ranges) {
      const events = isRecord(r) && Array.isArray(r.events) ? r.events : [];
      for (const e of events) if (isRecord(e) && typeof e.fixed === "string") fixed.add(e.fixed);
    }
  }
  return [...fixed];
}

/** Parse an OSV vuln detail (`GET /v1/vulns/{id}`) into the panel's fields. The
 *  summary falls back to the first line of `details`; severity comes from the
 *  GitHub-reviewed `database_specific.severity` (absent for some sources →
 *  "unknown"). `name` selects which package's fixed versions to report. */
export function parseAdvisory(name: string, vuln: unknown): Advisory | null {
  if (!isRecord(vuln) || typeof vuln.id !== "string") return null;
  const summary = str(vuln.summary).trim() || str(vuln.details).split("\n")[0].trim().slice(0, 200) || vuln.id;
  const dbSpecific = isRecord(vuln.database_specific) ? vuln.database_specific : {};
  const aliases = Array.isArray(vuln.aliases) ? vuln.aliases.filter((a): a is string => typeof a === "string") : [];
  return {
    id: vuln.id,
    summary,
    severity: normalizeSeverity(dbSpecific.severity),
    aliases,
    fixed: fixedVersions(vuln, name),
    url: advisoryUrl(vuln, vuln.id),
    source: advisorySource(vuln.id),
  };
}

/** Severity ordering for picking the worst advisory affecting a package. */
const SEVERITY_RANK: Record<Severity, number> = { critical: 4, high: 3, moderate: 2, low: 1, unknown: 0 };

/** The highest severity among advisories (for the detail panel's summary). */
export function worstSeverity(advisories: Advisory[]): Severity {
  return advisories.reduce<Severity>(
    (worst, a) => (SEVERITY_RANK[a.severity] > SEVERITY_RANK[worst] ? a.severity : worst),
    "unknown",
  );
}
