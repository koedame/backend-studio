// Lint a migration's SQL for common footguns — heuristic (regex over statements),
// not a full SQL parser, so it favors clear, low-false-positive checks:
//   - add a NOT NULL column with no DEFAULT (fails / locks on a non-empty table)
//   - a destructive DROP TABLE / DROP COLUMN in the "up" direction (data loss)
//   - an up that changes the schema but ships no "down" (can't be rolled back)
// The per-statement checks lint only the "up" section (dbmate "-- migrate:up" ..
// "-- migrate:down"); drops in the down section are expected. The rollback check
// inspects the down section's presence and only fires when the file uses the
// up/down convention (a "-- migrate:up" marker), so forward-only formats that
// have no down by design — e.g. drizzle — are not nagged.
//
// "*_id column without a foreign key" is deliberately NOT checked here. Whether the
// final schema has an FK on a column is a schema-level property, not a per-file
// operation hazard: adding the column in one migration and its FK constraint in a
// later one is a normal pattern (add → backfill → constrain), so a per-file check
// false-positives across the migration history. That property is covered correctly
// (with cross-migration awareness) by the resulting-schema warnings, which replay
// every migration into a schema and run the same analyzeSchema the ERD uses.

import { splitStatements } from "./ddl.ts";

export type MigrationWarnCode = "notnull-no-default" | "destructive" | "no-down";

export interface MigrationWarning {
  code: MigrationWarnCode;
  messageKey: string;
  vars: Record<string, string>;
}

const KEY: Record<MigrationWarnCode, string> = {
  "notnull-no-default": "migration.warn.notNullNoDefault",
  destructive: "migration.warn.destructive",
  "no-down": "migration.warn.noDown",
};
const warn = (code: MigrationWarnCode, vars: Record<string, string>): MigrationWarning => ({
  code,
  messageKey: KEY[code],
  vars,
});

/** The "up" portion of the SQL (dbmate markers), or the whole text when unmarked. */
function upSection(sql: string): string {
  const up = sql.search(/--\s*migrate:up/i);
  if (up === -1) return sql;
  const after = sql.slice(up);
  const down = after.search(/--\s*migrate:down/i);
  return down === -1 ? after : after.slice(0, down);
}

/** True when the file uses the up/down convention (a "-- migrate:up" marker),
 *  i.e. it's meant to be reversible. Forward-only formats (plain SQL, drizzle)
 *  have no such marker and are exempt from the rollback check. */
function hasUpDownConvention(sql: string): boolean {
  return /--\s*migrate:up/i.test(sql);
}

/** Statements in the "down" portion (after the "-- migrate:down" marker). Empty
 *  when there is no down marker, or the down body is only comments/whitespace. */
function downStatements(sql: string): string[] {
  const m = sql.match(/--\s*migrate:down/i);
  if (!m || m.index === undefined) return [];
  return statements(sql.slice(m.index));
}

export interface MigrationSqlSections {
  /** True when the file uses the dbmate up/down markers (so it has two directions
   *  to show); false for forward-only formats (plain SQL, drizzle). */
  marked: boolean;
  /** The up body (marker line stripped), or the whole SQL when unmarked. */
  up: string;
  /** The down body (marker line stripped); empty when there's no down. */
  down: string;
}

/** Split a migration into its up/down bodies for display in the detail panel.
 *  Keeps comments inside each body; only the "-- migrate:up/down" marker lines
 *  are removed. Unmarked files come back as `{marked:false, up:<whole>, down:""}`. */
export function splitMigrationSql(sql: string): MigrationSqlSections {
  const upIdx = sql.search(/--\s*migrate:up/i);
  if (upIdx === -1) return { marked: false, up: sql.trim(), down: "" };
  const downM = sql.match(/--\s*migrate:down/i);
  const downIdx = downM?.index;
  const upRaw = downIdx === undefined ? sql.slice(upIdx) : sql.slice(upIdx, downIdx);
  const up = upRaw.replace(/--\s*migrate:up[^\n]*\n?/i, "").trim();
  const down =
    downIdx === undefined
      ? ""
      : sql
          .slice(downIdx)
          .replace(/--\s*migrate:down[^\n]*\n?/i, "")
          .trim();
  return { marked: true, up, down };
}

/** Split into statements via the shared quote/comment/dollar-aware splitter (a
 *  naive regex split here would break on ';' or '--' inside string literals and
 *  disagree with the schema reconstruction over the same file), then normalize
 *  whitespace for the single-line regexes below. */
function statements(sql: string): string[] {
  return splitStatements(sql).map((s) => s.replace(/\s+/g, " ").trim());
}

// A column def: "name type ...modifiers". The value part is any run of non-comma
// text or a parenthesised group, so numeric(10,2) / varchar(255) stay intact.
const VALUE = "(?:[^,;()]|\\([^()]*\\))*";
const COLUMN_DEF = new RegExp(`(?:if\\s+not\\s+exists\\s+)?["\`]?(\\w+)["\`]?\\s+(${VALUE})`, "i");

function addColumns(stmt: string): Array<{ name: string; def: string }> {
  const out: Array<{ name: string; def: string }> = [];
  const re = new RegExp(`add\\s+column\\s+((?:if\\s+not\\s+exists\\s+)?["\`]?\\w+["\`]?\\s+${VALUE})`, "gi");
  for (const m of stmt.matchAll(re)) {
    const cm = m[1].match(COLUMN_DEF);
    if (cm) out.push({ name: cm[1], def: cm[2] });
  }
  return out;
}

export function lintMigrationSql(sql: string): MigrationWarning[] {
  const out: MigrationWarning[] = [];
  const seen = new Set<string>();
  const add = (w: MigrationWarning) => {
    const k = `${w.code}:${w.vars.column ?? w.vars.what ?? ""}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(w);
    }
  };

  const upStmts = statements(upSection(sql));
  for (const stmt of upStmts) {
    const lower = stmt.toLowerCase();
    if (/\bdrop\s+table\b/.test(lower)) add(warn("destructive", { what: "DROP TABLE" }));
    if (/\bdrop\s+column\b/.test(lower)) add(warn("destructive", { what: "DROP COLUMN" }));

    // Newly ADDED columns: NOT NULL without DEFAULT breaks on a populated table.
    for (const c of addColumns(stmt)) {
      const d = c.def.toLowerCase();
      if (/\bnot\s+null\b/.test(d) && !/\bdefault\b/.test(d)) add(warn("notnull-no-default", { column: c.name }));
    }
  }

  // Rollback: an up that changes the schema but ships no down can't be undone.
  // Only flag files that opt into reversibility (have a "-- migrate:up" marker).
  if (hasUpDownConvention(sql) && upStmts.length > 0 && downStatements(sql).length === 0) {
    add(warn("no-down", {}));
  }
  return out;
}
