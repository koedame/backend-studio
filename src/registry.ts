// Find the latest published version of a dependency from its ecosystem's package
// registry, and classify how far behind the resolved version is (major / minor /
// patch). Pure (operates on already-fetched JSON and plain version strings) so it
// unit-tests directly; the actual network calls live in extension.ts.
//
// Unlike the vulnerability audit — OSV covers every ecosystem through one API —
// "latest version" has no cross-ecosystem endpoint, so each ecosystem is its own
// registry adapter: a URL builder for a package name and a parser that pulls the
// latest stable version out of that registry's response shape.
//
// Read-only: we report what's available and whether an update exists. We never
// install or change anything; the webview stays offline and the host fetches.

import type { Ecosystem } from "./packages";

/** How big the gap between resolved and latest is. "" = up to date, or the two
 *  versions can't be compared (then the UI claims nothing, honestly). */
export type Bump = "major" | "minor" | "patch" | "";

/** One ecosystem's registry: how to address a package and how to read its latest
 *  stable version out of the response. `latest` returns "" when the response has
 *  no usable version (unknown package, network shape we don't recognize). */
export interface Registry {
  /** The URL to GET for `name`, or null if the name can't be addressed safely. */
  url(name: string): string | null;
  /** Where to look when `url(name)` answers 404 — a registry that files `a-b` and
   *  `a_b` under one name but is addressed by the published spelling. */
  fallbackUrl?(name: string): string | null;
  /** "jsonl" when the response is one JSON object per line (the crates.io sparse
   *  index); `latest` then receives the array of parsed lines. Default: one JSON document. */
  format?: "jsonl";
  /** The latest stable version from the parsed response ("" if none). */
  latest(json: unknown): string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** A registry package name we'll put into a URL. One optional @scope, then
 *  word/.- chars (npm scoped names, crate names, gem names, module path segments),
 *  no "." / ".." segments — so a crafted name can't traverse the URL path. */
function safeName(name: string): boolean {
  if (!/^(?:@[\w.-]+\/)?[\w.\-/]+$/.test(name)) return false;
  return !name.split("/").some((seg) => seg === "." || seg === "..");
}

/** A crate name: letters, digits, `-` and `_` only (no `/` or `.`, which would
 *  reach another path of the index). */
const crateName = (name: string): boolean => /^[A-Za-z0-9_-]+$/.test(name);

/** Where a crate sits in the sparse index: `1/<n>`, `2/<nn>`, `3/<n>/<name>`, else
 *  `<first two>/<next two>/<name>`, always lower case (Cargo book, "Index format"). */
function crateIndexPath(name: string): string {
  const n = name.toLowerCase();
  if (n.length <= 2) return `${n.length}/${n}`;
  if (n.length === 3) return `3/${n[0]}/${n}`;
  return `${n.slice(0, 2)}/${n.slice(2, 4)}/${n}`;
}

/** Parse a response of one JSON object per line, skipping blank or broken lines. */
export function parseJsonLines(text: string): unknown[] {
  const out: unknown[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // a truncated line says nothing about the versions on the others
    }
  }
  return out;
}

/** Encode a Go module path for the module proxy: uppercase letters are escaped as
 *  `!` + the lowercase letter (the proxy's case-insensitivity encoding), so e.g.
 *  `github.com/BurntSushi/toml` → `github.com/!burnt!sushi/toml`. */
function goEscape(modulePath: string): string {
  return modulePath.replace(/[A-Z]/g, (c) => `!${c.toLowerCase()}`);
}

export const REGISTRY: Record<Ecosystem, Registry> = {
  // npm: the abbreviated /latest route returns just the latest dist-tag's manifest
  // ({ version, ... }) rather than the full packument. Scoped names keep their "/".
  npm: {
    url: (name) => (safeName(name) ? `https://registry.npmjs.org/${name}/latest` : null),
    latest: (json) => (isRecord(json) ? str(json.version) : ""),
  },
  // crates.io sparse index (index.crates.io): static files, one JSON object per line
  // and per published version ({ vers, yanked, ... }). crates.io asks API clients to
  // use this first: the API is limited to 1 request a second, the index has no limit.
  // The latest is the greatest version that is neither yanked nor a pre-release; a
  // crate with only pre-releases falls back to the greatest of those.
  cargo: {
    format: "jsonl",
    url: (name) => (crateName(name) ? `https://index.crates.io/${crateIndexPath(name)}` : null),
    fallbackUrl: (name) => {
      const other = name.includes("-") ? name.replace(/-/g, "_") : name.replace(/_/g, "-");
      return other !== name && crateName(other) ? `https://index.crates.io/${crateIndexPath(other)}` : null;
    },
    latest: (json) => {
      let stable = "";
      let any = "";
      for (const line of Array.isArray(json) ? json : []) {
        const ver = isRecord(line) && line.yanked !== true ? str(line.vers) : "";
        if (!ver || !parseVersion(ver)) continue;
        if (!any || (compareVersions(ver, any) ?? 0) > 0) any = ver;
        if (!parseVersion(ver)?.pre && (!stable || (compareVersions(ver, stable) ?? 0) > 0)) stable = ver;
      }
      return stable || any;
    },
  },
  // PyPI: { info: { version } } is the latest release.
  python: {
    url: (name) => (safeName(name) ? `https://pypi.org/pypi/${name}/json` : null),
    latest: (json) => {
      const info = isRecord(json) && isRecord(json.info) ? json.info : null;
      return info ? str(info.version) : "";
    },
  },
  // RubyGems: /versions/<gem>/latest.json → { version }. A missing gem replies
  // { version: "unknown" }, which we drop.
  ruby: {
    url: (name) => (safeName(name) ? `https://rubygems.org/api/v1/versions/${name}/latest.json` : null),
    latest: (json) => {
      const v = isRecord(json) ? str(json.version) : "";
      return v === "unknown" ? "" : v;
    },
  },
  // Packagist p2 metadata: { packages: { "<vendor>/<pkg>": [ { version }, … ] } }.
  // The list mixes stable, pre-release and branch (dev-*) entries, so pick the
  // greatest stable version rather than trusting order.
  composer: {
    url: (name) =>
      safeName(name) && name.includes("/") ? `https://repo.packagist.org/p2/${name.toLowerCase()}.json` : null,
    latest: (json) => {
      if (!isRecord(json) || !isRecord(json.packages)) return "";
      let best = "";
      for (const versions of Object.values(json.packages)) {
        if (!Array.isArray(versions)) continue;
        for (const v of versions) {
          const ver = isRecord(v) ? str(v.version) : "";
          if (!ver || ver.startsWith("dev-") || parseVersion(ver)?.pre) continue;
          const c = compareVersions(ver, best);
          if (!best || (c !== null && c > 0)) best = ver;
        }
      }
      return best;
    },
  },
  // Go module proxy: /<module>/@latest → { Version: "v1.2.3" }.
  go: {
    url: (name) => (safeName(name) ? `https://proxy.golang.org/${goEscape(name)}/@latest` : null),
    latest: (json) => (isRecord(json) ? str(json.Version) : ""),
  },
};

/* ------------------------------------------------------ version comparison */

interface Parsed {
  release: number[];
  /** Pre-release identifiers (semver `-rc.1`), or null for a final release. */
  pre: (string | number)[] | null;
}

/** Parse a version into numeric release segments + optional pre-release ids.
 *  Tolerates a leading `v`/`=`/`^`/`~` and a `+build` suffix. Returns null when
 *  the release core isn't purely numeric (a version we won't pretend to order —
 *  e.g. a git hash or a date-named gem), so the caller can stay silent. */
export function parseVersion(version: string): Parsed | null {
  const cleaned = version
    .trim()
    .replace(/^[v=^~\s]+/, "")
    .split("+")[0];
  if (!cleaned) return null;
  const dash = cleaned.indexOf("-");
  const core = dash === -1 ? cleaned : cleaned.slice(0, dash);
  const preStr = dash === -1 ? "" : cleaned.slice(dash + 1);
  const segs = core.split(".");
  const release: number[] = [];
  for (const s of segs) {
    if (!/^\d+$/.test(s)) return null;
    release.push(parseInt(s, 10));
  }
  if (!release.length) return null;
  const pre = preStr ? preStr.split(".").map((id) => (/^\d+$/.test(id) ? parseInt(id, 10) : id)) : null;
  return { release, pre };
}

function cmpNums(a: number[], b: number[]): number {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** Compare pre-release identifier lists per semver §11: numeric ids compare
 *  numerically and always rank below alphanumeric ids; a shorter prefix loses. */
function cmpPre(a: (string | number)[], b: (string | number)[]): number {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (i >= a.length) return -1; // a ran out first → lower precedence
    if (i >= b.length) return 1;
    const x = a[i];
    const y = b[i];
    const xn = typeof x === "number";
    const yn = typeof y === "number";
    if (xn && yn) {
      if (x !== y) return x < y ? -1 : 1;
    } else if (xn !== yn) {
      return xn ? -1 : 1; // numeric ranks below alphanumeric
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/** Order two versions: -1 if a < b, 1 if a > b, 0 if equal, null if either side
 *  isn't comparable (non-numeric release). A pre-release ranks below the matching
 *  final release (1.2.0-rc.1 < 1.2.0). */
export function compareVersions(a: string, b: string): number | null {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  const rel = cmpNums(pa.release, pb.release);
  if (rel) return rel;
  if (!pa.pre && !pb.pre) return 0;
  if (!pa.pre) return 1; // final > pre-release
  if (!pb.pre) return -1;
  return cmpPre(pa.pre, pb.pre);
}

/** Classify the gap from `resolved` up to `latest`. Returns "" when latest isn't
 *  newer, or the two can't be compared (we don't guess). When newer, the first
 *  differing release position decides: index 0 = major, 1 = minor, 2+ = patch;
 *  a pure pre-release → final bump (same release numbers) counts as patch. */
export function classifyBump(resolved: string, latest: string): Bump {
  const cmp = compareVersions(resolved, latest);
  if (cmp === null || cmp >= 0) return "";
  const a = parseVersion(resolved);
  const b = parseVersion(latest);
  if (!a || !b) return "";
  const n = Math.max(a.release.length, b.release.length);
  for (let i = 0; i < n; i++) {
    if ((a.release[i] ?? 0) !== (b.release[i] ?? 0)) return i === 0 ? "major" : i === 1 ? "minor" : "patch";
  }
  return "patch"; // release numbers equal → only the pre-release differs
}

/** Classify an update where the current ref may be a *moving* major-only tag — a
 *  Docker image `16` or an action `v4` that already tracks the latest release
 *  within that major. When current is major-only (one release segment), only a
 *  higher major is an update (a newer 16.x is already what `16` resolves to); a
 *  specific current (1.2, 1.2.3) compares in full via classifyBump. */
export function classifyTrackedBump(current: string, latest: string): Bump {
  const c = parseVersion(current);
  const l = parseVersion(latest);
  if (!c || !l) return "";
  if (c.release.length === 1) return (l.release[0] ?? 0) > (c.release[0] ?? 0) ? "major" : "";
  return classifyBump(current, latest);
}

/** The most severe bump among several (major > minor > patch > none) — used to
 *  color a one-glance "this manifest has updates" summary by its worst case. */
export function worstBump(bumps: Bump[]): Bump {
  if (bumps.includes("major")) return "major";
  if (bumps.includes("minor")) return "minor";
  if (bumps.includes("patch")) return "patch";
  return "";
}
