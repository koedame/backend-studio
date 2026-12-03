// The schema model shared by every source that can describe a database's shape —
// the live-DB introspection (db.ts) and the migration-SQL reconstruction (ddl.ts)
// both produce this, and the webview's schema linter consumes it. Pure (no pg /
// vscode), so a reconstructor and its tests depend on it without pulling a driver.

export interface Column {
  name: string;
  type: string;
  pk: boolean;
  fk: boolean;
  nullable: boolean;
  comment: string;
  /** Column default expression (e.g. "now()", "false", "'active'::text"); "" if none. */
  default: string;
  /** For a named enum type: its allowed labels, in declared order. The `type`
   *  then holds the enum's name (e.g. "member_role"), not "USER-DEFINED". */
  enumValues?: string[];
}

/** A foreign-key relation. `cardinality` is "1:1" when the referencing column is
 *  itself unique (a single-column UNIQUE/PK), otherwise "1:N". `onDelete` /
 *  `onUpdate` are the referential actions (CASCADE / SET NULL / RESTRICT / …),
 *  surfaced so a destructive CASCADE is visible on the diagram. */
export interface Relation {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  cardinality: "1:1" | "1:N";
  onDelete?: string;
  onUpdate?: string;
}

export interface Index {
  name: string;
  columns: string;
  unique: boolean;
  primary: boolean;
  /** A partial index (has a WHERE predicate). It only covers the rows matching the
   *  predicate, so it does NOT satisfy a foreign key for cascade/JOIN purposes. */
  partial?: boolean;
  /** Times this index has been used to satisfy a scan since statistics were last
   *  reset (`pg_stat_user_indexes.idx_scan`). Only the live-DB introspection sets
   *  it; undefined from migration reconstruction (where usage is unknowable), so
   *  the unused-index lint stays silent offline rather than claiming "0 = unused". */
  scans?: number;
}

/** Database engine, so the ERD can apply engine-specific advice (e.g. MySQL
 *  auto-indexes foreign keys; Postgres does not). Derived from the connection
 *  `kind`; the webview's schema linter maps it to per-engine rules. */
export type Dialect = "postgres" | "mysql" | "sqlite" | "mssql" | "oracle" | "unknown";
export function dialectFromKind(kind?: string): Dialect {
  const k = (kind ?? "").toLowerCase();
  if (k.includes("postgre")) return "postgres";
  if (k.includes("mysql") || k.includes("maria")) return "mysql";
  if (k.includes("sqlite")) return "sqlite";
  if (k.includes("mssql") || k.includes("sqlserver") || k.includes("sql server")) return "mssql";
  if (k.includes("oracle")) return "oracle";
  return "unknown";
}

export interface Schema {
  /** `reads` = how many times the table has been scanned (seq + index) since
   *  stats were reset; live-only (undefined from reconstruction). Gates the
   *  unused-index lint so it fires only on tables that have actually been read. */
  tables: Array<{ name: string; columns: Column[]; indexes: Index[]; reads?: number }>;
  relations: Relation[];
  dialect: Dialect;
  /** ORM/runtime(s) that read this schema, for the method-collision lint. Detected
   *  from the migration tool or set explicitly via `.backend.yml` `database.orm`. */
  orms?: string[];
}

/** ORM/runtime ids the method-collision lint maintains a set for. */
export const ORM_IDS = ["activerecord", "django", "sqlalchemy", "prisma", "drizzle", "typeorm", "sequelize"] as const;
export type Orm = (typeof ORM_IDS)[number];

/** Map a migration tool to the ORM/runtime bundled with it (so a column name can
 *  be checked against that ORM's generated methods). Tool-agnostic SQL migrators
 *  (dbmate / Flyway / golang-migrate) bundle no ORM — the app's language decides,
 *  so the user names it via `database.orm`; those return null here. */
export function ormFromMigrationTool(tool?: string): Orm | null {
  switch ((tool ?? "").toLowerCase()) {
    case "rails":
    case "ridgepole":
      return "activerecord";
    case "django":
      return "django";
    case "alembic":
      return "sqlalchemy";
    case "prisma":
      return "prisma";
    case "drizzle":
      return "drizzle";
    case "typeorm":
      return "typeorm";
    case "sequelize":
      return "sequelize";
    default:
      return null;
  }
}

/** Normalize an explicit `database.orm` (string | string[]) to known, deduped,
 *  lower-cased orm ids. Unknown ids are dropped. */
export function normalizeOrms(value: unknown): Orm[] {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  const known = new Set<string>(ORM_IDS);
  const out = raw
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.toLowerCase())
    .filter((v) => known.has(v));
  return [...new Set(out)] as Orm[];
}

/** Column keys ("table.column") that are unique on their own — the sole column of
 *  a PRIMARY KEY or UNIQUE constraint. A column that's only *part of* a composite
 *  PK/UNIQUE is not unique by itself, so an FK referencing it is 1:N, not 1:1.
 *  Used to classify relationship cardinality in the ERD. */
export function soleUniqueColumns(
  keys: Array<{ kind: string; table_name: string; column_name: string; constraint_name: string }>,
): Set<string> {
  // Group columns by their constraint; a constraint covering exactly one column
  // makes that column individually unique.
  const byConstraint = new Map<string, Array<{ table: string; col: string }>>();
  for (const k of keys) {
    if (k.kind !== "PRIMARY KEY" && k.kind !== "UNIQUE") continue;
    const id = `${k.table_name} ${k.constraint_name}`;
    const list = byConstraint.get(id) ?? [];
    list.push({ table: k.table_name, col: k.column_name });
    byConstraint.set(id, list);
  }
  const sole = new Set<string>();
  for (const cols of byConstraint.values()) {
    if (cols.length === 1) sole.add(`${cols[0].table}.${cols[0].col}`);
  }
  return sole;
}
