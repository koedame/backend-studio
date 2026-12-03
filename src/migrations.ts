// Read-only migration status (no apply/rollback — Backend Studio doesn't run
// destructive operations). Pure logic: given the migration files on disk and the
// applied records in the tool's tracking table, compute what's applied / pending
// / missing. The common "ordered files + a row per applied version" shape (dbmate,
// Flyway, golang-migrate, Rails) goes through computeMigrationStatus. Tools whose
// tracking table has no version column enumerate their files differently and call
// reconcile() with an explicit match key — drizzle records `created_at` (== the
// journal `when`), not a version, so it keys on that. DAG / declarative tools
// (Alembic, Ridgepole) would need their own adapter.

import type { MigrationWarning } from "./migration-lint";

export type MigrationState = "applied" | "pending" | "missing";

export interface MigrationItem {
  version: string;
  name: string;
  /** Filename on disk, when present (absent for a "missing" record). */
  file?: string;
  state: MigrationState;
  /** Lint findings for the migration's SQL (common footguns). Attached by the host. */
  warnings?: MigrationWarning[];
}

export interface MigrationStatus {
  configured: boolean;
  tool: string;
  dir: string;
  table: string;
  migrations: MigrationItem[]; // ordered by version
  applied: number;
  pending: number;
}

/** Parse a migration filename into { version, name }. Handles the common
 *  conventions: "<version>_<name>.sql" (dbmate / Rails / golang-migrate, with an
 *  optional ".up"/".down"), "V<version>__<name>.sql" (Flyway). Version is the
 *  leading number; returns null when there's no numeric prefix. */
export function parseMigrationFilename(file: string): { version: string; name: string } | null {
  const base = file.replace(/\.(up|down)\.sql$/i, "").replace(/\.[^.]+$/, "");
  const withName = base.match(/^V?(\d[\d.]*)_+(.+)$/i);
  if (withName) return { version: withName[1], name: withName[2].replace(/[_-]+/g, " ").trim() || withName[1] };
  const versionOnly = base.match(/^V?(\d[\d.]*)$/i);
  if (versionOnly) return { version: versionOnly[1], name: versionOnly[1] };
  return null;
}

const byVersionAsc = (a: MigrationItem, b: MigrationItem) =>
  a.version.localeCompare(b.version, undefined, { numeric: true });

/** A migration enumerated from disk, paired with the `matchKey` the tracking
 *  table uses to mark it applied. File-based tools key on the version string; a
 *  drizzle migration keys on its journal `when` (the value drizzle stores in
 *  `created_at`, since its log has no version column). */
export interface MigrationFile {
  version: string;
  name: string;
  /** Filename on disk (used for SQL lint); absent only for synthetic records. */
  file?: string;
  matchKey: string;
}

/** Reconcile enumerated migrations with the applied match keys from the tracking
 *  table. Pure: how files are enumerated and what "applied" means per engine is
 *  resolved by the caller, so this works for both the version-keyed and the
 *  drizzle (created_at-keyed) shapes. */
export function reconcile(opts: {
  tool: string;
  dir: string;
  table: string;
  files: MigrationFile[];
  applied: string[];
}): MigrationStatus {
  const appliedSet = new Set(opts.applied);
  const byVersion = new Map<string, MigrationItem>();

  for (const f of opts.files) {
    // up/down pairs (golang-migrate) share a version — keep the first file seen.
    if (byVersion.has(f.version)) continue;
    byVersion.set(f.version, {
      version: f.version,
      name: f.name,
      file: f.file,
      state: appliedSet.has(f.matchKey) ? "applied" : "pending",
    });
  }
  // An applied record with no file on disk is an anomaly worth flagging.
  const fileKeys = new Set(opts.files.map((f) => f.matchKey));
  for (const key of opts.applied) {
    if (fileKeys.has(key) || byVersion.has(key)) continue;
    byVersion.set(key, { version: key, name: key, state: "missing" });
  }

  const migrations = [...byVersion.values()].sort(byVersionAsc);
  return {
    configured: true,
    tool: opts.tool,
    dir: opts.dir,
    table: opts.table,
    migrations,
    applied: migrations.filter((m) => m.state === "applied").length,
    pending: migrations.filter((m) => m.state === "pending").length,
  };
}

/** Version-keyed reconcile for file-based tools: each filename's version is both
 *  what's displayed and what's matched against the tracking table. */
export function computeMigrationStatus(opts: {
  tool: string;
  dir: string;
  table: string;
  files: string[];
  applied: string[];
}): MigrationStatus {
  const files: MigrationFile[] = [];
  for (const file of opts.files) {
    const parsed = parseMigrationFilename(file);
    if (!parsed) continue;
    files.push({ version: parsed.version, name: parsed.name, file, matchKey: parsed.version });
  }
  return reconcile({ tool: opts.tool, dir: opts.dir, table: opts.table, files, applied: opts.applied });
}

/** A migration "file" reference safe to join under the migrations dir. Either a
 *  single `.sql` file (dbmate / Rails / golang-migrate / Flyway / drizzle), or
 *  prisma's `<migration_name>/migration.sql` (one extra directory level). Rejects
 *  any traversal (`..`, absolute, deeper nesting) — names come from repo content /
 *  the webview, so this is the guard; spaces/non-ASCII in a single segment are fine. */
export function isSafeMigrationFileName(f: string): boolean {
  if (/^[^/\\]+\.sql$/i.test(f)) return true;
  const m = f.match(/^([^/\\]+)\/migration\.sql$/i);
  return m !== null && m[1] !== "." && m[1] !== "..";
}

/** Enumerate prisma migrations from its directory layout: each child directory
 *  `<migration_name>/` (e.g. `20240101120000_init`) holds a `migration.sql`, and
 *  `_prisma_migrations.migration_name` records that directory name — so the match
 *  key is the directory name itself (no version column, like drizzle keys on
 *  `created_at`). Ordered lexicographically, which sorts the timestamp prefixes
 *  correctly. `dirNames` are the child directory names under the migrations dir. */
export function prismaMigrations(dirNames: string[]): MigrationFile[] {
  return dirNames
    .filter((d) => d !== "" && !d.includes("/") && !d.includes("\\"))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((d) => {
      const parsed = parseMigrationFilename(d);
      return { version: parsed?.version ?? d, name: parsed?.name ?? d, file: `${d}/migration.sql`, matchKey: d };
    });
}

/** The files whose SQL builds the schema *forward*, in replay order. Excludes
 *  rollback halves: golang-migrate's `.down.sql`, and for Flyway everything but
 *  `V*` versioned scripts (`U*` = undo, `R__*` = repeatable — views etc. that
 *  would otherwise replay before the tables they reference, since R sorts
 *  before V). Marker-style files (dbmate) keep their down out via
 *  splitMigrationSql, not here. */
export function upMigrationFiles(files: string[], tool: string): string[] {
  return files
    .filter(isSafeMigrationFileName)
    .filter((f) => !/\.down\.sql$/i.test(f) && (tool !== "flyway" || /^V/i.test(f)))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/** Enumerate drizzle migrations from its journal (`<dir>/meta/_journal.json`), the
 *  ordered source of truth. Each entry maps to a `<tag>.sql` file with the journal
 *  `when` as the match key — drizzle's `drizzle.__drizzle_migrations.created_at`
 *  stores exactly that, so applied-ness is matched on the timestamp, not the
 *  `0000` filename prefix. */
export function parseDrizzleJournal(text: string): MigrationFile[] {
  let journal: { entries?: Array<{ when?: unknown; tag?: unknown }> };
  try {
    journal = JSON.parse(text);
  } catch {
    return [];
  }
  const out: MigrationFile[] = [];
  for (const e of journal.entries ?? []) {
    if (typeof e.tag !== "string" || typeof e.when !== "number") continue;
    const parsed = parseMigrationFilename(`${e.tag}.sql`);
    out.push({
      version: parsed?.version ?? e.tag,
      name: parsed?.name ?? e.tag,
      file: `${e.tag}.sql`,
      matchKey: String(e.when),
    });
  }
  return out;
}

/** From a file discovered anywhere under a preset's conventional migration
 *  directory, return that directory itself — the path truncated right after the
 *  `presetDir` suffix. So a file at `services/api/db/migrate/0001.sql` with preset
 *  dir `db/migrate` resolves to `services/api/db/migrate`. The suffix must match
 *  on whole path segments (so `db/migrate` matches `.../db/migrate/...` but not
 *  `.../adb/migratex/...`), and the *shallowest* (left-most) occurrence wins when
 *  it appears more than once. Returns null when the suffix doesn't occur. */
export function migrationDirForFile(filePath: string, presetDir: string): string | null {
  const segs = filePath.split("/");
  const want = presetDir.split("/");
  for (let i = 0; i + want.length <= segs.length; i++) {
    if (want.every((w, j) => segs[i + j] === w)) return segs.slice(0, i + want.length).join("/");
  }
  return null;
}

/** A detected migration setup, paired with its preset's priority for tie-breaking. */
export interface MigrationCandidate {
  tool: string;
  dir: string;
  table: string;
  /** Preset priority — lower wins when two candidates sit at the same depth. */
  order: number;
}

/** Choose which detected migration setup pre-fills the config form. The shallowest
 *  directory wins (a root-level setup beats one buried deep in a monorepo package);
 *  ties break by preset `order`, then by path for determinism. Returns null when
 *  there are no candidates. */
export function pickMigrationSetup(candidates: MigrationCandidate[]): MigrationCandidate | null {
  const depth = (d: string) => d.split("/").length;
  return (
    [...candidates].sort((a, b) => depth(a.dir) - depth(b.dir) || a.order - b.order || a.dir.localeCompare(b.dir))[0] ??
    null
  );
}
