// Parse package manifests into the dependency model the Packages screen renders.
// Pure (operates on already-read file text) so it unit-tests directly; the
// vscode-side file discovery / lock + install reads live in extension.ts.
//
// Covers npm, Cargo (Rust), Python (pyproject / requirements / Pipfile), Ruby
// (Bundler), Composer (PHP) and Go modules. Each ecosystem is an adapter: a
// manifest parser (declared dependencies, with that ecosystem's dependency
// tables mapped onto the shared role set) and a resolver that reads the
// concrete versions from its lock file. npm has several lockfile formats
// (package-lock.json / pnpm-lock.yaml / yarn.lock / bun.lock); the install tree
// (node_modules) is only an optional metadata overlay, not the source of truth.

import { parse as parseToml } from "smol-toml";
import { parse as parseYaml } from "yaml";

/** The package ecosystem a manifest belongs to. The manifest filename usually
 *  makes this visible (Cargo.toml, pyproject.toml, Gemfile, …); the tag lets the
 *  UI badge it and the host pick the right resolver. */
export type Ecosystem = "npm" | "cargo" | "python" | "ruby" | "composer" | "go";

/** Which dependency table a package was declared in, generalized across
 *  ecosystems: prod (runtime), dev, peer, optional, build (Cargo build-deps) and
 *  indirect (Go transitive). Not every ecosystem uses every role. */
export type DepType = "prod" | "dev" | "peer" | "optional" | "build" | "indirect";

/** How the concrete versions in the "resolved" column are obtained. Every
 *  ecosystem resolves from its lock file (package-lock.json / pnpm-lock.yaml /
 *  yarn.lock / bun.lock for npm; Cargo.lock, uv.lock, Gemfile.lock, … elsewhere),
 *  so there is a single mode. Kept as a named type for the header/partial keys
 *  and in case a non-lock source is ever added. */
export type Resolution = "locked";

/** One declared dependency: its name, the declared version range/constraint, and
 *  which dependency table it came from. */
export interface Dep {
  name: string;
  range: string;
  type: DepType;
}

/** A parsed manifest: its identity plus the dependencies it declares. */
export interface Manifest {
  /** Project-relative POSIX path, e.g. "package.json" or "crates/cli/Cargo.toml". */
  path: string;
  ecosystem: Ecosystem;
  name: string;
  version: string;
  /** Version is inherited from `[workspace.package]` (cargo
   *  `version.workspace = true`); the host fills `version` in from the
   *  workspace root when scanning the anchor. */
  versionInherited?: boolean;
  /** How the host resolves concrete versions for this manifest's deps. */
  resolution: Resolution;
  deps: Dep[];
}

/** Library metadata for one resolved dependency — version plus, when the source
 *  has them, description/license/links and the package's own runtime
 *  dependencies (for the detail panel's dependency map). Lock files vary: npm and
 *  composer.lock carry rich metadata; Cargo.lock / lockfiles only have
 *  version + deps; go has version only. Missing fields are "". */
export interface InstalledInfo {
  version: string;
  description: string;
  license: string;
  homepage: string;
  repository: string;
  deps: { name: string; range: string }[];
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const EMPTY_INFO: InstalledInfo = { version: "", description: "", license: "", homepage: "", repository: "", deps: [] };

/** Parse TOML, returning null instead of throwing on malformed input. */
function tryToml(text: string): Record<string, unknown> | null {
  try {
    const v = parseToml(text);
    return isRecord(v) ? v : null;
  } catch {
    return null;
  }
}

/* ===================================================================== npm */

// Order the dependency tables appear in, and the "strength" used to dedupe a name
// declared in more than one (npm lists optionalDependencies in dependencies too —
// keep the more specific type). Higher wins.
const DEP_TABLES: { field: string; type: DepType }[] = [
  { field: "dependencies", type: "prod" },
  { field: "devDependencies", type: "dev" },
  { field: "peerDependencies", type: "peer" },
  { field: "optionalDependencies", type: "optional" },
];

const RANK: Record<DepType, number> = { prod: 0, dev: 1, peer: 2, optional: 3, build: 4, indirect: 5 };

/** Flatten the four dependency tables into one list, deduped by name (a name in
 *  several tables keeps its highest-rank type — e.g. optional over prod). First
 *  declaration order is preserved (Map keeps insertion order across updates). */
export function depsFromPkg(pkg: Record<string, unknown>): Dep[] {
  const byName = new Map<string, Dep>();
  for (const { field, type } of DEP_TABLES) {
    const table = pkg[field];
    if (!isRecord(table)) continue;
    for (const [name, range] of Object.entries(table)) {
      const existing = byName.get(name);
      if (existing && RANK[existing.type] >= RANK[type]) continue;
      byName.set(name, { name, range: str(range), type });
    }
  }
  return [...byName.values()];
}

/** Parse a package.json body into a Manifest. Invalid JSON / non-object → null. */
export function parseManifest(path: string, text: string): Manifest | null {
  let pkg: unknown;
  try {
    pkg = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(pkg)) return null;
  return {
    path,
    ecosystem: "npm",
    name: str(pkg.name),
    version: str(pkg.version),
    resolution: "locked",
    deps: depsFromPkg(pkg),
  };
}

function licenseOf(pkg: Record<string, unknown>): string {
  if (typeof pkg.license === "string") return pkg.license;
  if (isRecord(pkg.license) && typeof pkg.license.type === "string") return pkg.license.type;
  if (Array.isArray(pkg.licenses)) {
    const types = pkg.licenses.map((l) => (isRecord(l) && typeof l.type === "string" ? l.type : "")).filter(Boolean);
    if (types.length) return types.join(" OR ");
  }
  return "";
}

/** Read library metadata from an installed package's own package.json text.
 *  Invalid JSON → all-empty (the dependency still lists, just without details). */
export function installedInfo(text: string): InstalledInfo {
  let pkg: unknown;
  try {
    pkg = JSON.parse(text);
  } catch {
    return { ...EMPTY_INFO };
  }
  if (!isRecord(pkg)) return { ...EMPTY_INFO };
  const deps = isRecord(pkg.dependencies)
    ? Object.entries(pkg.dependencies).map(([name, range]) => ({ name, range: str(range) }))
    : [];
  return {
    version: str(pkg.version),
    description: str(pkg.description),
    license: licenseOf(pkg),
    homepage: str(pkg.homepage),
    repository: normalizeRepository(pkg.repository),
    deps,
  };
}

const SHORTHAND_HOST: Record<string, string> = {
  github: "https://github.com/",
  gitlab: "https://gitlab.com/",
  bitbucket: "https://bitbucket.org/",
};

/** Normalize package.json `repository` (string or {url}) to a plain https URL the
 *  UI can link to. Handles npm shorthands ("user/repo", "github:user/repo"), the
 *  git+/ssh:// prefixes and the trailing ".git". Returns "" for anything that
 *  doesn't resolve to an http(s) URL (so the UI never renders a broken link). */
export function normalizeRepository(repo: unknown): string {
  let url = typeof repo === "string" ? repo : isRecord(repo) ? str(repo.url) : "";
  url = url.trim();
  if (!url) return "";

  const shorthand = url.match(/^(github|gitlab|bitbucket):(.+)$/i);
  if (shorthand && !shorthand[2].startsWith("//")) {
    return SHORTHAND_HOST[shorthand[1].toLowerCase()] + shorthand[2].replace(/\.git$/, "");
  }
  // Bare "user/repo" defaults to GitHub (npm's convention).
  if (/^[\w.-]+\/[\w.-]+$/.test(url)) return `https://github.com/${url.replace(/\.git$/, "")}`;

  url = url
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/^ssh:\/\/git@/, "https://")
    .replace(/^git@([^:]+):/, "https://$1/")
    .replace(/\.git$/, "");
  return /^https?:\/\//.test(url) ? url : "";
}

/* npm-family lock files. Unlike the install tree (node_modules), these pin the
 * resolved version of every dependency without needing `npm install` — the
 * reproducible source of truth, consistent with the other ecosystems' locks.
 * They carry version + sub-deps; description/license come from node_modules when
 * it's present (an overlay the host applies on top). */

/** Strip a `name@range` / `@scope/name@range` spec to its package name (the part
 *  before the LAST `@`, so a leading scope `@` survives). */
function specName(spec: string): string {
  const at = spec.lastIndexOf("@");
  return at > 0 ? spec.slice(0, at) : spec;
}

const depMap = (obj: unknown): { name: string; range: string }[] =>
  isRecord(obj) ? Object.entries(obj).map(([name, range]) => ({ name, range: str(range) })) : [];

/** Resolved versions + sub-deps from the right npm-family lock for `lockName`. */
export function npmLockInfo(lockName: string, text: string): Record<string, InstalledInfo> {
  if (lockName === "yarn.lock") return yarnLockInfo(text);
  if (lockName === "pnpm-lock.yaml") return pnpmLockInfo(text);
  if (lockName === "bun.lock") return bunLockInfo(text);
  return packageLockInfo(text); // package-lock.json / npm-shrinkwrap.json
}

/** package-lock.json / npm-shrinkwrap.json. v2/v3 carry a flat `packages` map
 *  keyed by install path ("node_modules/<name>"); v1 nests under `dependencies`.
 *  Only top-level entries (a single `node_modules/` segment) resolve a manifest's
 *  direct deps. */
export function packageLockInfo(text: string): Record<string, InstalledInfo> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return {};
  }
  if (!isRecord(json)) return {};
  const out: Record<string, InstalledInfo> = {};
  if (isRecord(json.packages)) {
    for (const [path, entry] of Object.entries(json.packages)) {
      const m = /^node_modules\/(.+)$/.exec(path);
      if (!m || !isRecord(entry) || m[1].includes("node_modules/")) continue;
      if (!out[m[1]]) out[m[1]] = { ...EMPTY_INFO, version: str(entry.version), deps: depMap(entry.dependencies) };
    }
  } else if (isRecord(json.dependencies)) {
    for (const [name, entry] of Object.entries(json.dependencies)) {
      if (isRecord(entry)) out[name] = { ...EMPTY_INFO, version: str(entry.version), deps: depMap(entry.requires) };
    }
  }
  return out;
}

/** bun.lock (the text lockfile, JSONC). `packages` maps a name to a tuple whose
 *  first element is "name@version" and whose third (optional) is a meta object
 *  with its own dependencies. The legacy binary bun.lockb isn't parseable here. */
export function bunLockInfo(text: string): Record<string, InstalledInfo> {
  const json = tryJsonc(text);
  if (!isRecord(json) || !isRecord(json.packages)) return {};
  const out: Record<string, InstalledInfo> = {};
  for (const [name, entry] of Object.entries(json.packages)) {
    if (name.includes("/node_modules/") || out[name]) continue;
    const arr = Array.isArray(entry) ? entry : [];
    const spec = typeof arr[0] === "string" ? arr[0] : "";
    const version = spec ? spec.slice(spec.lastIndexOf("@") + 1) : "";
    const meta = isRecord(arr[2]) ? arr[2] : {};
    out[name] = { ...EMPTY_INFO, version, deps: depMap(meta.dependencies) };
  }
  return out;
}

/** Tolerant JSON for bun.lock: strip trailing commas (and any comments) before
 *  parsing — bun's text lockfile is JSONC, not strict JSON. */
function tryJsonc(text: string): unknown {
  for (const candidate of [text, text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/,(\s*[}\]])/g, "$1")]) {
    try {
      return JSON.parse(candidate);
    } catch {
      /* try the next */
    }
  }
  return null;
}

/** yarn.lock (classic v1). Each block starts with one or more comma-separated
 *  `name@range` specs, then indented `version "x"` and an optional
 *  `dependencies:` sub-block. Every named spec maps to that block's version. */
export function yarnLockInfo(text: string): Record<string, InstalledInfo> {
  const out: Record<string, InstalledInfo> = {};
  const lines = text.split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const head = lines[i];
    if (!head || head.startsWith(" ") || head.startsWith("#") || !head.trimEnd().endsWith(":")) {
      i++;
      continue;
    }
    const names = head
      .trimEnd()
      .slice(0, -1)
      .split(",")
      .map((s) => specName(unquote(s.trim())))
      .filter(Boolean);
    let version = "";
    const deps: { name: string; range: string }[] = [];
    let inDeps = false;
    i++;
    while (i < lines.length && (lines[i] === "" || lines[i].startsWith(" "))) {
      const body = lines[i];
      const tl = body.trim();
      if (/^version\b/.test(tl)) version = unquote(tl.replace(/^version\s+/, ""));
      else if (tl === "dependencies:") inDeps = true;
      else if (tl.endsWith(":"))
        inDeps = false; // another sub-block (optionalDependencies, …)
      else if (inDeps && tl) {
        const dm = /^(.+?)\s+"?([^"]*)"?$/.exec(tl);
        if (dm) deps.push({ name: unquote(dm[1]), range: dm[2] });
      }
      i++;
    }
    for (const name of names) if (!out[name]) out[name] = { ...EMPTY_INFO, version, deps };
  }
  return out;
}

/** pnpm-lock.yaml. The `packages`/`snapshots` maps are keyed by `name@version`
 *  (optionally `/name@version`, a `(peer)` suffix, or the old `/name/version`).
 *  Extract name → version + deps. */
export function pnpmLockInfo(text: string): Record<string, InstalledInfo> {
  let doc: unknown;
  try {
    doc = parseYaml(text);
  } catch {
    return {};
  }
  if (!isRecord(doc)) return {};
  const out: Record<string, InstalledInfo> = {};
  for (const src of [doc.packages, doc.snapshots]) {
    if (!isRecord(src)) continue;
    for (const [key, entry] of Object.entries(src)) {
      const p = parsePnpmKey(key);
      if (!p) continue;
      const deps = isRecord(entry) ? depMap(entry.dependencies) : [];
      const cur = out[p.name];
      if (!cur) out[p.name] = { ...EMPTY_INFO, version: p.version, deps };
      else if (!cur.deps.length && deps.length) cur.deps = deps;
    }
  }
  return out;
}

function parsePnpmKey(key: string): { name: string; version: string } | null {
  // Peer suffixes — `(react@18.2.0)`, possibly nested — follow the version.
  const bare = key.startsWith("/") ? key.slice(1) : key;
  const k = bare.includes("(") ? bare.slice(0, bare.indexOf("(")) : bare;
  const scoped = k.startsWith("@");
  // Old `name/version` form: no `@` after the (optional) scope.
  if (!k.includes("@") || (scoped && k.lastIndexOf("@") === 0)) {
    const slash = k.lastIndexOf("/");
    return slash > 0 ? { name: k.slice(0, slash), version: k.slice(slash + 1) } : null;
  }
  const at = k.lastIndexOf("@");
  return at > 0 ? { name: k.slice(0, at), version: k.slice(at + 1) } : null;
}

const unquote = (s: string): string => (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"' ? s.slice(1, -1) : s);

export interface WorkspaceGlobs {
  include: string[];
  exclude: string[];
}

/** Workspace member globs declared by the project: npm/yarn `workspaces` in
 *  package.json (an array, or `{ packages: [...] }`) and/or pnpm's
 *  `pnpm-workspace.yaml` `packages`. Returns directory globs (e.g. "apps/*");
 *  `!`-prefixed entries become exclusions. Empty include ⇒ a single-package
 *  project (just the root manifest).
 *
 *  Scoping discovery to these — instead of every package.json on disk — is what
 *  keeps vendored/third-party trees out of the dependency list (a vendored
 *  monorepo under vendor/, prebuilt per-platform stub packages, etc. aren't
 *  workspace members, so they're never listed). */
export function workspaceGlobs(rootPkg: unknown, pnpmPackages?: unknown): WorkspaceGlobs {
  const raw: unknown[] = [];
  if (isRecord(rootPkg)) {
    const ws = rootPkg.workspaces;
    if (Array.isArray(ws)) raw.push(...ws);
    else if (isRecord(ws) && Array.isArray(ws.packages)) raw.push(...ws.packages);
  }
  if (Array.isArray(pnpmPackages)) raw.push(...pnpmPackages);
  return normalizeMemberGlobs(raw);
}

/** Shared by every ecosystem's workspace-member handling: trim trailing slashes,
 *  drop "." (the root, handled separately) and non-strings, split `!` exclusions
 *  out, and dedupe. */
function normalizeMemberGlobs(raw: unknown[]): WorkspaceGlobs {
  const include: string[] = [];
  const exclude: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const g = entry.trim().replace(/\/+$/, "");
    if (!g || g === ".") continue;
    if (g.startsWith("!")) {
      const neg = g.slice(1).replace(/^\/+/, "").replace(/\/+$/, "");
      if (neg) exclude.push(neg);
    } else {
      include.push(g);
    }
  }
  return { include: [...new Set(include)], exclude: [...new Set(exclude)] };
}

/** From the directories of manifests discovered by the host's deep fallback sweep
 *  (vendor/build trees already excluded by the search glob), pick the anchor dirs
 *  to scan: deduped, dropping the root ("", already scanned directly), capped at
 *  `maxDepth` directory segments as a runaway guard, and ordered shallowest-first
 *  so a nested workspace root is scanned before any of its members. */
export function selectFallbackAnchors(dirs: string[], maxDepth: number): string[] {
  return [...new Set(dirs)]
    .filter((d) => d !== "" && d.split("/").length <= maxDepth)
    .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
}

/** One runnable script declared in a manifest: its name and the command. */
export interface Script {
  name: string;
  command: string;
}

/** Extract scripts from a manifest. npm (`package.json`) and Composer
 *  (`composer.json`) both store a `scripts` map of name → command; Composer
 *  values may be an array of commands (joined). Ecosystems without a scripts
 *  table (Cargo / Python / Ruby / Go) return []. Declaration order is preserved. */
export function parseScripts(ecosystem: Ecosystem, text: string): Script[] {
  if (ecosystem !== "npm" && ecosystem !== "composer") return [];
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  if (!isRecord(json) || !isRecord(json.scripts)) return [];
  const out: Script[] = [];
  for (const [name, val] of Object.entries(json.scripts)) {
    const command =
      typeof val === "string"
        ? val
        : Array.isArray(val)
          ? val.filter((v): v is string => typeof v === "string").join("\n")
          : "";
    if (command) out.push({ name, command });
  }
  return out;
}

/** True for an npm package name we'll read from node_modules. Guards the
 *  filesystem read: a single optional @scope, otherwise word/.- chars, and no "."
 *  / ".." path segments — so a crafted name can't escape node_modules. */
export function isSafeDepName(name: string): boolean {
  if (!/^(?:@[\w.-]+\/)?[\w.-]+$/.test(name)) return false;
  return !name.split("/").some((seg) => seg === "." || seg === "..");
}

/* =================================================================== Cargo */

/** Coerce a Cargo dependency value (a version string, or a table with
 *  version/path/git/workspace) to a single display constraint. */
function cargoDepRange(val: unknown): string {
  if (typeof val === "string") return val;
  if (!isRecord(val)) return "";
  if (typeof val.version === "string") return val.version;
  if (val.workspace === true) return "workspace";
  if (typeof val.path === "string") return `path:${val.path}`;
  if (typeof val.git === "string") return "git";
  return "";
}

/** Collect deps from a Cargo `[dependencies]`-style table into the list. */
function pushCargoTable(table: unknown, type: DepType, out: Map<string, Dep>): void {
  if (!isRecord(table)) return;
  for (const [name, val] of Object.entries(table)) {
    if (!out.has(name)) out.set(name, { name, range: cargoDepRange(val), type });
  }
}

/** Parse a Cargo.toml into a Manifest. Pulls [dependencies] (prod),
 *  [dev-dependencies] (dev), [build-dependencies] (build) and any
 *  [target.'cfg(...)'.…] equivalents. A virtual workspace root (only [workspace],
 *  no [package] and no deps) yields a manifest with no name/deps — the host drops
 *  those from the list (they exist only to declare members). */
export function parseCargoManifest(path: string, text: string): Manifest | null {
  const t = tryToml(text);
  if (!t) return null;
  const pkg = isRecord(t.package) ? t.package : {};
  const deps = new Map<string, Dep>();
  pushCargoTable(t.dependencies, "prod", deps);
  pushCargoTable(t["dev-dependencies"], "dev", deps);
  pushCargoTable(t["build-dependencies"], "build", deps);
  // Platform-specific tables: [target.'cfg(...)'.dependencies] etc.
  if (isRecord(t.target)) {
    for (const cfg of Object.values(t.target)) {
      if (!isRecord(cfg)) continue;
      pushCargoTable(cfg.dependencies, "prod", deps);
      pushCargoTable(cfg["dev-dependencies"], "dev", deps);
      pushCargoTable(cfg["build-dependencies"], "build", deps);
    }
  }
  const inherited = isRecord(pkg.version) && pkg.version.workspace === true;
  return {
    path,
    ecosystem: "cargo",
    name: str(pkg.name),
    version: str(pkg.version),
    ...(inherited ? { versionInherited: true } : {}),
    resolution: "locked",
    deps: [...deps.values()],
  };
}

/** The version a root Cargo.toml declares under `[workspace.package]` — the
 *  value members with `version.workspace = true` inherit. */
export function cargoWorkspaceVersion(text: string): string {
  const t = tryToml(text);
  const ws = t && isRecord(t.workspace) ? t.workspace : null;
  return ws && isRecord(ws.package) ? str(ws.package.version) : "";
}

/** Workspace member globs from a root Cargo.toml's `[workspace] members`
 *  (`exclude` entries become exclusions). */
export function cargoWorkspaceMembers(text: string): WorkspaceGlobs {
  const t = tryToml(text);
  const ws = t && isRecord(t.workspace) ? t.workspace : null;
  const members = ws && Array.isArray(ws.members) ? ws.members : [];
  const excludes = ws && Array.isArray(ws.exclude) ? ws.exclude.map((e) => (typeof e === "string" ? `!${e}` : e)) : [];
  return normalizeMemberGlobs([...members, ...excludes]);
}

/** Resolved versions + sub-deps from a Cargo.lock ([[package]] tables). A
 *  dependency entry is "name" or "name version"; we keep the name and (when
 *  present) the pinned version as its range. */
export function cargoLockInfo(text: string): Record<string, InstalledInfo> {
  const t = tryToml(text);
  const pkgs = t && Array.isArray(t.package) ? t.package : [];
  const out: Record<string, InstalledInfo> = {};
  for (const p of pkgs) {
    if (!isRecord(p) || typeof p.name !== "string") continue;
    const deps = Array.isArray(p.dependencies)
      ? p.dependencies
          .filter((d): d is string => typeof d === "string")
          .map((d) => {
            const sp = d.indexOf(" ");
            return sp === -1 ? { name: d, range: "" } : { name: d.slice(0, sp), range: d.slice(sp + 1) };
          })
      : [];
    // A crate can appear multiple times (different versions); first wins for the map.
    if (!out[p.name]) out[p.name] = { ...EMPTY_INFO, version: str(p.version), deps };
  }
  return out;
}

/* ================================================================== Python */

/** Split a PEP 508 requirement ("brother-ql>=0.9.4", "pkg[extra]==1; marker",
 *  "name @ url") into name + constraint. Strips extras and environment markers.
 *  Non-requirement lines (options, urls, blanks, comments) → null. */
export function parsePep508(spec: string): { name: string; range: string } | null {
  let s = spec.trim();
  if (!s || s.startsWith("#") || s.startsWith("-")) return null;
  s = s.split(";")[0].trim(); // drop environment marker
  const m = s.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(.*)$/);
  if (!m || m[2].startsWith("://")) return null; // reject bare VCS/URL lines (e.g. "https://…")
  return { name: m[1], range: m[2].trim() };
}

function pep508List(arr: unknown, type: DepType, out: Map<string, Dep>): void {
  if (!Array.isArray(arr)) return;
  for (const entry of arr) {
    if (typeof entry !== "string") continue;
    const d = parsePep508(entry);
    if (d && !out.has(d.name)) out.set(d.name, { name: d.name, range: d.range, type });
  }
}

/** Poetry-style table ([tool.poetry.dependencies]): `name = "^1.2"` or
 *  `name = { version = "^1", optional = true }`. The implicit `python` key is the
 *  interpreter constraint, not a dependency — skip it. */
function poetryTable(table: unknown, type: DepType, out: Map<string, Dep>): void {
  if (!isRecord(table)) return;
  for (const [name, val] of Object.entries(table)) {
    if (name === "python") continue;
    if (out.has(name)) continue;
    const range = typeof val === "string" ? val : isRecord(val) && typeof val.version === "string" ? val.version : "";
    out.set(name, { name, range, type });
  }
}

/** Parse a pyproject.toml into a Manifest. Supports PEP 621 ([project]
 *  dependencies / optional-dependencies), PEP 735 ([dependency-groups]) and
 *  Poetry ([tool.poetry.dependencies] + groups). */
export function parsePyproject(path: string, text: string): Manifest | null {
  const t = tryToml(text);
  if (!t) return null;
  const deps = new Map<string, Dep>();
  const project = isRecord(t.project) ? t.project : null;
  const poetry = isRecord(t.tool) && isRecord(t.tool.poetry) ? t.tool.poetry : null;

  if (project) {
    pep508List(project.dependencies, "prod", deps);
    if (isRecord(project["optional-dependencies"])) {
      for (const extra of Object.values(project["optional-dependencies"])) pep508List(extra, "optional", deps);
    }
  }
  // PEP 735 dependency groups (dev tooling) — array of PEP 508 strings per group.
  if (isRecord(t["dependency-groups"])) {
    for (const group of Object.values(t["dependency-groups"])) pep508List(group, "dev", deps);
  }
  if (poetry) {
    poetryTable(poetry.dependencies, "prod", deps);
    // Legacy [tool.poetry.dev-dependencies] and the newer group form.
    poetryTable(poetry["dev-dependencies"], "dev", deps);
    if (isRecord(poetry.group)) {
      for (const g of Object.values(poetry.group)) {
        if (isRecord(g)) poetryTable(g.dependencies, "dev", deps);
      }
    }
  }

  const name = str(project?.name) || str(poetry?.name);
  const version = str(project?.version) || str(poetry?.version);
  return { path, ecosystem: "python", name, version, resolution: "locked", deps: [...deps.values()] };
}

/** Parse a requirements.txt into a Manifest. One requirement per line; `-r`/`-e`/
 *  `--option` lines and comments are skipped. Inline `# comment` is stripped.
 *  There's no standard lock, so resolution stays "locked" but the resolver finds
 *  none unless a sibling lock exists — the constraint itself is the useful info. */
export function parseRequirementsTxt(path: string, text: string): Manifest {
  const deps = new Map<string, Dep>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split(/\s+#/)[0].trim(); // strip inline comments (space + #)
    const d = parsePep508(line);
    if (d && !deps.has(d.name)) deps.set(d.name, { name: d.name, range: d.range, type: "prod" });
  }
  return { path, ecosystem: "python", name: "", version: "", resolution: "locked", deps: [...deps.values()] };
}

/** Parse a Pipfile (TOML) into a Manifest: [packages] (prod), [dev-packages]
 *  (dev). Values are `"*"` / `"==1.2"` / `{ version = "..." }`. */
export function parsePipfile(path: string, text: string): Manifest | null {
  const t = tryToml(text);
  if (!t) return null;
  const deps = new Map<string, Dep>();
  poetryTable(t.packages, "prod", deps);
  poetryTable(t["dev-packages"], "dev", deps);
  return { path, ecosystem: "python", name: "", version: "", resolution: "locked", deps: [...deps.values()] };
}

/** uv workspace member globs from `[tool.uv.workspace] members`. */
export function uvWorkspaceMembers(text: string): WorkspaceGlobs {
  const t = tryToml(text);
  const uv = t && isRecord(t.tool) && isRecord(t.tool.uv) ? t.tool.uv : null;
  const ws = uv && isRecord(uv.workspace) ? uv.workspace : null;
  const members = ws && Array.isArray(ws.members) ? ws.members : [];
  const excludes = ws && Array.isArray(ws.exclude) ? ws.exclude.map((e) => (typeof e === "string" ? `!${e}` : e)) : [];
  return normalizeMemberGlobs([...members, ...excludes]);
}

/** Resolved versions + sub-deps from a Python lock that uses TOML `[[package]]`
 *  tables (uv.lock, poetry.lock, pdm.lock). Sub-dep formats vary — `[{name=...}]`
 *  (uv) or `["name", ...]` / `[{name=...,version=...}]` (poetry/pdm) — handled
 *  loosely. */
export function pythonTomlLockInfo(text: string): Record<string, InstalledInfo> {
  const t = tryToml(text);
  const pkgs = t && Array.isArray(t.package) ? t.package : [];
  const out: Record<string, InstalledInfo> = {};
  for (const p of pkgs) {
    if (!isRecord(p) || typeof p.name !== "string") continue;
    const deps: { name: string; range: string }[] = [];
    if (Array.isArray(p.dependencies)) {
      for (const d of p.dependencies) {
        if (typeof d === "string") {
          const parsed = parsePep508(d);
          if (parsed) deps.push(parsed);
        } else if (isRecord(d) && typeof d.name === "string") {
          deps.push({ name: d.name, range: str(d.version) });
        }
      }
    }
    if (!out[p.name]) out[p.name] = { ...EMPTY_INFO, version: str(p.version), deps };
  }
  return out;
}

/** Resolved versions from a Pipfile.lock (JSON): `default`/`develop` maps of
 *  `{ name: { version: "==1.2.3" } }`. The leading `==` is stripped. */
export function pipfileLockInfo(text: string): Record<string, InstalledInfo> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return {};
  }
  if (!isRecord(json)) return {};
  const out: Record<string, InstalledInfo> = {};
  for (const section of ["default", "develop"]) {
    const map = json[section];
    if (!isRecord(map)) continue;
    for (const [name, val] of Object.entries(map)) {
      if (out[name] || !isRecord(val)) continue;
      out[name] = { ...EMPTY_INFO, version: str(val.version).replace(/^==/, "") };
    }
  }
  return out;
}

/* ==================================================================== Ruby */

/** Pull the version constraints out of a `gem "x", "~> 1.2", ">= 1.0"` line's
 *  argument list (the quoted strings that look like requirements, joined). */
function gemRequirement(rest: string): string {
  const reqs: string[] = [];
  const re = /["']([^"']+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rest))) {
    if (/^\s*[~<>=!]+|^\s*\d/.test(m[1])) reqs.push(m[1].trim());
  }
  return reqs.join(", ");
}

/** Parse a Gemfile into a Manifest. Reads `gem` lines, tracking group context:
 *  inline `group:`/`groups:` options and `group :dev do … end` blocks map test/
 *  development groups to the dev role. `gemspec`/`source`/`ruby` directives are
 *  not gems. (Gems declared via `gemspec` are added separately by the host.) */
export function parseGemfile(path: string, text: string): Manifest {
  const deps = new Map<string, Dep>();
  const groupStack: string[] = [];
  const isDevGroup = (g: string) => /dev|test|tools?|lint|ci/i.test(g);

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split(/\s+#/)[0].trim();
    if (!line) continue;

    const blockOpen = line.match(/^groups?\s+(.+?)\s+do\b/);
    if (blockOpen) {
      groupStack.push(blockOpen[1]);
      continue;
    }
    if (/^end\b/.test(line) && groupStack.length) {
      groupStack.pop();
      continue;
    }

    const gem = line.match(/^gem\s+["']([^"']+)["']\s*(?:,\s*(.*))?$/);
    if (!gem) continue;
    const name = gem[1];
    const rest = gem[2] ?? "";
    const inlineGroup = rest.match(/group[s]?:\s*\[?\s*:([a-zA-Z0-9_]+)/);
    const groupCtx = (inlineGroup?.[1] ?? groupStack.join(",")) || "";
    const type: DepType = groupCtx && isDevGroup(groupCtx) ? "dev" : "prod";
    if (!deps.has(name)) deps.set(name, { name, range: gemRequirement(rest), type });
  }
  return { path, ecosystem: "ruby", name: "", version: "", resolution: "locked", deps: [...deps.values()] };
}

/** Pull dependencies out of a *.gemspec's `spec.add_dependency` /
 *  `add_development_dependency` calls (used when a Gemfile says `gemspec`). */
export function parseGemspec(text: string): Dep[] {
  const deps = new Map<string, Dep>();
  const re = /\badd(_runtime|_development)?_dependency\s*\(?\s*["']([^"']+)["']\s*(?:,\s*["']([^"']+)["'])?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const type: DepType = m[1] === "_development" ? "dev" : "prod";
    const name = m[2];
    if (!deps.has(name)) deps.set(name, { name, range: m[3]?.trim() ?? "", type });
  }
  return [...deps.values()];
}

/** Merge gemspec deps into a Gemfile-derived manifest (dedup by name; Gemfile
 *  wins since it's the more specific declaration). */
export function mergeGemDeps(gemfile: Dep[], gemspec: Dep[]): Dep[] {
  const byName = new Map(gemfile.map((d) => [d.name, d]));
  for (const d of gemspec) if (!byName.has(d.name)) byName.set(d.name, d);
  return [...byName.values()];
}

/** Resolved versions + sub-deps from a Gemfile.lock. Parses every `specs:` block
 *  (GEM, PATH, GIT): a 4-space-indented `name (1.2.3)` is a resolved spec; the
 *  6-space-indented lines beneath it are that spec's dependencies. */
export function gemfileLockInfo(text: string): Record<string, InstalledInfo> {
  const out: Record<string, InstalledInfo> = {};
  let inSpecs = false;
  let current: InstalledInfo | null = null;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\S/.test(raw)) inSpecs = false; // a new top-level section (col 0)
    if (/^\s{2}specs:\s*$/.test(raw)) {
      inSpecs = true;
      current = null;
      continue;
    }
    if (!inSpecs) continue;
    const spec = raw.match(/^ {4}([A-Za-z0-9._-]+) \(([^()]+)\)\s*$/);
    if (spec) {
      if (!out[spec[1]]) out[spec[1]] = { ...EMPTY_INFO, version: spec[2], deps: [] };
      current = out[spec[1]];
      continue;
    }
    const sub = raw.match(/^ {6}([A-Za-z0-9._-]+)(?: \(([^()]+)\))?\s*$/);
    if (sub && current) current.deps.push({ name: sub[1], range: sub[2] ?? "" });
  }
  return out;
}

/* ================================================================ Composer */

const skipPhpReq = (name: string): boolean =>
  name === "php" || name.startsWith("ext-") || name.startsWith("lib-") || name === "composer-runtime-api";

function composerTable(table: unknown, type: DepType, out: Map<string, Dep>): void {
  if (!isRecord(table)) return;
  for (const [name, range] of Object.entries(table)) {
    if (skipPhpReq(name) || out.has(name)) continue;
    out.set(name, { name, range: str(range), type });
  }
}

/** Parse a composer.json into a Manifest: `require` (prod), `require-dev` (dev).
 *  Platform requirements (php, ext-*, lib-*) are filtered out. */
export function parseComposerJson(path: string, text: string): Manifest | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(json)) return null;
  const deps = new Map<string, Dep>();
  composerTable(json.require, "prod", deps);
  composerTable(json["require-dev"], "dev", deps);
  return {
    path,
    ecosystem: "composer",
    name: str(json.name),
    version: str(json.version),
    resolution: "locked",
    deps: [...deps.values()],
  };
}

/** Resolved versions + metadata from a composer.lock (JSON). Unlike most locks,
 *  composer.lock carries description/license/homepage and each package's own
 *  `require` — so the detail panel is fully populated. */
export function composerLockInfo(text: string): Record<string, InstalledInfo> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return {};
  }
  if (!isRecord(json)) return {};
  const out: Record<string, InstalledInfo> = {};
  for (const section of ["packages", "packages-dev"]) {
    const list = json[section];
    if (!Array.isArray(list)) continue;
    for (const p of list) {
      if (!isRecord(p) || typeof p.name !== "string" || out[p.name]) continue;
      const license = Array.isArray(p.license)
        ? p.license.filter((l): l is string => typeof l === "string").join(" OR ")
        : str(p.license);
      const source = isRecord(p.source) ? str(p.source.url) : "";
      const deps = isRecord(p.require)
        ? Object.entries(p.require)
            .filter(([n]) => !skipPhpReq(n))
            .map(([name, range]) => ({ name, range: str(range) }))
        : [];
      out[p.name] = {
        version: str(p.version),
        description: str(p.description),
        license,
        homepage: str(p.homepage),
        repository: normalizeRepository(source),
        deps,
      };
    }
  }
  return out;
}

/* ====================================================================== Go */

/** Parse a go.mod into a Manifest. `require` directives (single or block) carry
 *  the selected version inline (Go's MVS pins exactly), so the constraint is the
 *  resolved version. A trailing `// indirect` marks a transitive dependency. */
export function parseGoMod(path: string, text: string): Manifest {
  const deps = new Map<string, Dep>();
  let modulePath = "";
  let inBlock = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("//")) continue;

    const mod = line.match(/^module\s+(\S+)/);
    if (mod) {
      modulePath = mod[1];
      continue;
    }
    if (/^require\s*\($/.test(line)) {
      inBlock = true;
      continue;
    }
    if (inBlock && line === ")") {
      inBlock = false;
      continue;
    }
    let req = "";
    if (inBlock) req = line;
    else {
      const single = line.match(/^require\s+(.+)$/);
      if (single) req = single[1];
    }
    if (!req) continue;
    const indirect = /\/\/\s*indirect/.test(req);
    const body = req.split("//")[0].trim();
    const m = body.match(/^(\S+)\s+(\S+)$/);
    if (!m) continue;
    const name = m[1];
    if (!deps.has(name)) deps.set(name, { name, range: m[2], type: indirect ? "indirect" : "prod" });
  }
  // Go pins versions in go.mod itself; expose them as resolved too.
  return { path, ecosystem: "go", name: modulePath, version: "", resolution: "locked", deps: [...deps.values()] };
}

/** go.work `use ./a ./b` directives (single or block) → relative module dirs. */
export function goWorkUses(text: string): string[] {
  const uses: string[] = [];
  let inBlock = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("//")) continue;
    if (/^use\s*\($/.test(line)) {
      inBlock = true;
      continue;
    }
    if (inBlock && line === ")") {
      inBlock = false;
      continue;
    }
    if (inBlock) {
      uses.push(line);
      continue;
    }
    const single = line.match(/^use\s+(.+)$/);
    if (single) uses.push(...single[1].split(/\s+/));
  }
  return uses.map((u) => u.replace(/^\.\//, "").replace(/\/+$/, "")).filter((u) => u && u !== ".");
}

/** The resolved versions for a go.mod are the require versions it already
 *  carries — there's no separate per-package metadata locally. */
export function goModInfo(text: string): Record<string, InstalledInfo> {
  const out: Record<string, InstalledInfo> = {};
  for (const d of parseGoMod("go.mod", text).deps) {
    out[d.name] = { ...EMPTY_INFO, version: d.range };
  }
  return out;
}
