// Version surface: groups every manifest's self-declared version so a
// lockstep-versioned monorepo can see skew at a glance, plus a mechanical
// check that holds regardless of versioning policy — internal dependency
// pins (a workspace manifest depending on a sibling by literal version)
// that the sibling's actual version no longer satisfies.
//
// Policy lives in the UI, not here: whether mixed versions are a *warning*
// depends on declared intent (`packages.lockstep: true`), because an
// independently-versioned monorepo is not wrong. This builder only reports
// the facts (groups, unversioned, pin mismatches).

/** The slice of a Manifest this builder needs (structural — the webview's
 *  Manifest mirror satisfies it). */
export interface SurfaceManifest {
  path: string;
  ecosystem: string;
  name: string;
  version: string;
  /** Version came from `[workspace.package]` (cargo `version.workspace = true`). */
  versionInherited?: boolean;
  deps: { name: string; range: string }[];
}

export interface VersionEntry {
  path: string;
  ecosystem: string;
  name: string;
  inherited: boolean;
}

export interface VersionGroup {
  version: string;
  entries: VersionEntry[];
}

/** A workspace-internal dependency pinned to a literal version the sibling's
 *  actual version does not satisfy. */
export interface PinMismatch {
  /** Manifest declaring the pin. */
  from: string;
  /** The sibling package's name. */
  dep: string;
  pinned: string;
  /** Sibling's actual version. */
  actual: string;
  /** Sibling manifest path. */
  sibling: string;
}

export interface VersionSurface {
  /** Versioned manifests grouped by version value, largest group first. */
  groups: VersionGroup[];
  /** Manifests with no self-version (go.mod, Gemfile, requirements.txt — a
   *  legitimate absence, not a defect). */
  unversioned: VersionEntry[];
  mismatches: PinMismatch[];
  /** At most one distinct version among versioned manifests. */
  uniform: boolean;
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

/** Strict x.y.z (no range operators, no prerelease — when we cannot parse a
 *  version we make no claim about it). */
export function parseSemver(v: string): [number, number, number] | null {
  const m = SEMVER.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

const cmp = (a: [number, number, number], b: [number, number, number]): number =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** Cargo's bare-version requirement semantics: `"0.5.0"` means `^0.5.0` —
 *  compatible up to the next breaking boundary (leftmost non-zero part). */
export function caretSatisfies(pin: string, actual: string): boolean {
  const p = parseSemver(pin);
  const a = parseSemver(actual);
  if (!p || !a) return true; // unparseable → no claim
  if (cmp(a, p) < 0) return false;
  const upper: [number, number, number] = p[0] > 0 ? [p[0] + 1, 0, 0] : p[1] > 0 ? [0, p[1] + 1, 0] : [0, 0, p[2] + 1];
  return cmp(a, upper) < 0;
}

/** Internal pin checks are ecosystem-specific because a bare version string
 *  means different things: cargo `"0.5.0"` is a caret range, npm `"0.5.0"`
 *  is exact. Range syntaxes (`^`, `~`, `>=`, `workspace:`) are skipped —
 *  without full range semantics we would be guessing. */
function pinSatisfied(ecosystem: string, pinned: string, actual: string): boolean {
  if (ecosystem === "cargo") return caretSatisfies(pinned, actual);
  if (ecosystem === "npm") return pinned === actual;
  return true; // other ecosystems: no claim in v1
}

const entry = (m: SurfaceManifest): VersionEntry => ({
  path: m.path,
  ecosystem: m.ecosystem,
  name: m.name,
  inherited: m.versionInherited === true,
});

export function buildVersionSurface(manifests: SurfaceManifest[]): VersionSurface {
  const byVersion = new Map<string, VersionEntry[]>();
  const unversioned: VersionEntry[] = [];
  // Sibling lookup by package name. A name claimed by two manifests is
  // ambiguous — drop it from matching rather than guess.
  const byName = new Map<string, SurfaceManifest | null>();
  for (const m of manifests) {
    if (m.name) byName.set(m.name, byName.has(m.name) ? null : m);
    if (m.version) {
      const list = byVersion.get(m.version) ?? [];
      list.push(entry(m));
      byVersion.set(m.version, list);
    } else {
      unversioned.push(entry(m));
    }
  }

  const groups = [...byVersion.entries()]
    .map(([version, entries]) => ({ version, entries }))
    .sort((g1, g2) => {
      if (g1.entries.length !== g2.entries.length) return g2.entries.length - g1.entries.length;
      const a = parseSemver(g1.version);
      const b = parseSemver(g2.version);
      if (a && b) return cmp(b, a);
      return g2.version.localeCompare(g1.version);
    });

  const mismatches: PinMismatch[] = [];
  for (const m of manifests) {
    for (const d of m.deps) {
      const sibling = byName.get(d.name);
      if (!sibling || sibling.path === m.path || !sibling.version) continue;
      if (!parseSemver(d.range)) continue; // only literal x.y.z pins
      if (!pinSatisfied(m.ecosystem, d.range, sibling.version)) {
        mismatches.push({ from: m.path, dep: d.name, pinned: d.range, actual: sibling.version, sibling: sibling.path });
      }
    }
  }

  return { groups, unversioned, mismatches, uniform: groups.length <= 1 };
}
