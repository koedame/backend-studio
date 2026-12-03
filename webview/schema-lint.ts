// Mechanical schema diagnostics for the ERD: cheap, deterministic checks that
// surface likely mistakes. Pure — derived entirely from the schema already sent
// to the webview, so it unit-tests directly.
//
// DB-aware: several checks depend on the engine, so they are dispatched through
// RULES (e.g. MySQL/InnoDB auto-indexes foreign keys; only Postgres is advised
// to prefer timestamptz; discouraged types and reserved words differ per engine).
// Add an engine by extending Dialect + RULES.

export type Dialect = "postgres" | "mysql" | "sqlite" | "mssql" | "oracle" | "unknown";

// Reserved identifiers that need quoting if used as a column/table name —
// grounded per engine, never folklore (a word listed for an engine where it is
// usable unquoted is a false positive; `type`, `comment`, `role` are usable in
// Postgres, MySQL and SQLite, so they appear nowhere):
//  - postgres: pg_get_keywords() catcode R/T on postgres:17, every word verified
//    to fail as an unquoted column name (101 words).
//  - mysql: information_schema.KEYWORDS WHERE RESERVED=1 on mysql:8, same
//    verification (259 words — MySQL also reserves its type names).
//  - sqlite: the pg+mysql union filtered through SQLite itself; SQLite accepts
//    most keywords as identifiers, so only 53 remain (e.g. `asc`, `desc`, `by`,
//    `user`, `key` are all fine there).
//  - mssql / oracle: no engine in the test rig — curated from the vendors'
//    documented reserved-word lists; conservative, so nothing is over-flagged.
// `npm run test:live` re-derives the postgres/mysql sets from live containers
// and asserts these constants match exactly; don't hand-edit those two.
const RESERVED_WORDS: Partial<Record<Dialect, string[]>> = {
  postgres: [
    "all",
    "analyse",
    "analyze",
    "and",
    "any",
    "array",
    "as",
    "asc",
    "asymmetric",
    "authorization",
    "binary",
    "both",
    "case",
    "cast",
    "check",
    "collate",
    "collation",
    "column",
    "concurrently",
    "constraint",
    "create",
    "cross",
    "current_catalog",
    "current_date",
    "current_role",
    "current_schema",
    "current_time",
    "current_timestamp",
    "current_user",
    "default",
    "deferrable",
    "desc",
    "distinct",
    "do",
    "else",
    "end",
    "except",
    "false",
    "fetch",
    "for",
    "foreign",
    "freeze",
    "from",
    "full",
    "grant",
    "group",
    "having",
    "ilike",
    "in",
    "initially",
    "inner",
    "intersect",
    "into",
    "is",
    "isnull",
    "join",
    "lateral",
    "leading",
    "left",
    "like",
    "limit",
    "localtime",
    "localtimestamp",
    "natural",
    "not",
    "notnull",
    "null",
    "offset",
    "on",
    "only",
    "or",
    "order",
    "outer",
    "overlaps",
    "placing",
    "primary",
    "references",
    "returning",
    "right",
    "select",
    "session_user",
    "similar",
    "some",
    "symmetric",
    "system_user",
    "table",
    "tablesample",
    "then",
    "to",
    "trailing",
    "true",
    "union",
    "unique",
    "user",
    "using",
    "variadic",
    "verbose",
    "when",
    "where",
    "window",
    "with",
  ],
  mysql: [
    "accessible",
    "add",
    "all",
    "alter",
    "analyze",
    "and",
    "as",
    "asc",
    "asensitive",
    "before",
    "between",
    "bigint",
    "binary",
    "blob",
    "both",
    "by",
    "call",
    "cascade",
    "case",
    "change",
    "char",
    "character",
    "check",
    "collate",
    "column",
    "condition",
    "constraint",
    "continue",
    "convert",
    "create",
    "cross",
    "cume_dist",
    "current_date",
    "current_time",
    "current_timestamp",
    "current_user",
    "cursor",
    "database",
    "databases",
    "day_hour",
    "day_microsecond",
    "day_minute",
    "day_second",
    "dec",
    "decimal",
    "declare",
    "default",
    "delayed",
    "delete",
    "dense_rank",
    "desc",
    "describe",
    "deterministic",
    "distinct",
    "distinctrow",
    "div",
    "double",
    "drop",
    "dual",
    "each",
    "else",
    "elseif",
    "empty",
    "enclosed",
    "escaped",
    "except",
    "exists",
    "exit",
    "explain",
    "false",
    "fetch",
    "first_value",
    "float",
    "float4",
    "float8",
    "for",
    "force",
    "foreign",
    "from",
    "fulltext",
    "function",
    "generated",
    "get",
    "grant",
    "group",
    "grouping",
    "groups",
    "having",
    "high_priority",
    "hour_microsecond",
    "hour_minute",
    "hour_second",
    "if",
    "ignore",
    "in",
    "index",
    "infile",
    "inner",
    "inout",
    "insensitive",
    "insert",
    "int",
    "int1",
    "int2",
    "int3",
    "int4",
    "int8",
    "integer",
    "intersect",
    "interval",
    "into",
    "io_after_gtids",
    "io_before_gtids",
    "is",
    "iterate",
    "join",
    "json_table",
    "key",
    "keys",
    "kill",
    "lag",
    "last_value",
    "lateral",
    "lead",
    "leading",
    "leave",
    "left",
    "like",
    "limit",
    "linear",
    "lines",
    "load",
    "localtime",
    "localtimestamp",
    "lock",
    "long",
    "longblob",
    "longtext",
    "loop",
    "low_priority",
    "match",
    "maxvalue",
    "mediumblob",
    "mediumint",
    "mediumtext",
    "middleint",
    "minute_microsecond",
    "minute_second",
    "mod",
    "modifies",
    "natural",
    "no_write_to_binlog",
    "not",
    "nth_value",
    "ntile",
    "null",
    "numeric",
    "of",
    "on",
    "optimize",
    "optimizer_costs",
    "option",
    "optionally",
    "or",
    "order",
    "out",
    "outer",
    "outfile",
    "over",
    "partition",
    "percent_rank",
    "precision",
    "primary",
    "procedure",
    "purge",
    "range",
    "rank",
    "read",
    "read_write",
    "reads",
    "real",
    "recursive",
    "references",
    "regexp",
    "release",
    "rename",
    "repeat",
    "replace",
    "require",
    "resignal",
    "restrict",
    "return",
    "revoke",
    "right",
    "rlike",
    "row",
    "row_number",
    "rows",
    "schema",
    "schemas",
    "second_microsecond",
    "select",
    "sensitive",
    "separator",
    "set",
    "show",
    "signal",
    "smallint",
    "spatial",
    "specific",
    "sql",
    "sql_big_result",
    "sql_calc_found_rows",
    "sql_small_result",
    "sqlexception",
    "sqlstate",
    "sqlwarning",
    "ssl",
    "starting",
    "stored",
    "straight_join",
    "system",
    "table",
    "terminated",
    "then",
    "tinyblob",
    "tinyint",
    "tinytext",
    "to",
    "trailing",
    "trigger",
    "true",
    "undo",
    "union",
    "unique",
    "unlock",
    "unsigned",
    "update",
    "usage",
    "use",
    "using",
    "utc_date",
    "utc_time",
    "utc_timestamp",
    "values",
    "varbinary",
    "varchar",
    "varcharacter",
    "varying",
    "virtual",
    "when",
    "where",
    "while",
    "window",
    "with",
    "write",
    "xor",
    "year_month",
    "zerofill",
  ],
  sqlite: [
    "add",
    "all",
    "alter",
    "and",
    "as",
    "between",
    "case",
    "check",
    "collate",
    "constraint",
    "create",
    "default",
    "deferrable",
    "delete",
    "distinct",
    "drop",
    "else",
    "except",
    "exists",
    "foreign",
    "from",
    "group",
    "having",
    "in",
    "index",
    "insert",
    "intersect",
    "into",
    "is",
    "isnull",
    "join",
    "limit",
    "not",
    "notnull",
    "null",
    "on",
    "or",
    "order",
    "primary",
    "references",
    "returning",
    "select",
    "set",
    "table",
    "then",
    "to",
    "union",
    "unique",
    "update",
    "using",
    "values",
    "when",
    "where",
  ],
  mssql: [
    "add",
    "all",
    "alter",
    "and",
    "any",
    "as",
    "asc",
    "authorization",
    "backup",
    "begin",
    "between",
    "break",
    "browse",
    "bulk",
    "by",
    "cascade",
    "case",
    "check",
    "checkpoint",
    "close",
    "clustered",
    "coalesce",
    "collate",
    "column",
    "commit",
    "compute",
    "constraint",
    "contains",
    "continue",
    "convert",
    "create",
    "cross",
    "current",
    "current_date",
    "current_time",
    "current_timestamp",
    "current_user",
    "cursor",
    "database",
    "dbcc",
    "deallocate",
    "declare",
    "default",
    "delete",
    "deny",
    "desc",
    "disk",
    "distinct",
    "distributed",
    "double",
    "drop",
    "dump",
    "else",
    "end",
    "errlvl",
    "escape",
    "except",
    "exec",
    "execute",
    "exists",
    "exit",
    "external",
    "fetch",
    "file",
    "fillfactor",
    "for",
    "foreign",
    "freetext",
    "from",
    "full",
    "function",
    "goto",
    "grant",
    "group",
    "having",
    "holdlock",
    "identity",
    "identity_insert",
    "identitycol",
    "if",
    "in",
    "index",
    "inner",
    "insert",
    "intersect",
    "into",
    "is",
    "join",
    "key",
    "kill",
    "left",
    "like",
    "lineno",
    "load",
    "merge",
    "national",
    "nocheck",
    "nonclustered",
    "not",
    "null",
    "nullif",
    "of",
    "off",
    "offsets",
    "on",
    "open",
    "openquery",
    "openrowset",
    "option",
    "or",
    "order",
    "outer",
    "over",
    "percent",
    "pivot",
    "plan",
    "precision",
    "primary",
    "print",
    "proc",
    "procedure",
    "public",
    "raiserror",
    "read",
    "readtext",
    "reconfigure",
    "references",
    "replication",
    "restore",
    "restrict",
    "return",
    "revert",
    "revoke",
    "right",
    "rollback",
    "rowcount",
    "rowguidcol",
    "rule",
    "save",
    "schema",
    "select",
    "session_user",
    "set",
    "setuser",
    "shutdown",
    "some",
    "statistics",
    "system_user",
    "table",
    "tablesample",
    "textsize",
    "then",
    "to",
    "top",
    "tran",
    "transaction",
    "trigger",
    "truncate",
    "union",
    "unique",
    "unpivot",
    "update",
    "updatetext",
    "use",
    "user",
    "values",
    "varying",
    "view",
    "waitfor",
    "when",
    "where",
    "while",
    "with",
    "writetext",
  ],
  oracle: [
    "access",
    "add",
    "all",
    "alter",
    "and",
    "any",
    "as",
    "asc",
    "audit",
    "between",
    "by",
    "char",
    "check",
    "cluster",
    "column",
    "comment",
    "compress",
    "connect",
    "create",
    "current",
    "date",
    "decimal",
    "default",
    "delete",
    "desc",
    "distinct",
    "drop",
    "else",
    "exclusive",
    "exists",
    "file",
    "float",
    "for",
    "from",
    "grant",
    "group",
    "having",
    "identified",
    "immediate",
    "in",
    "increment",
    "index",
    "initial",
    "insert",
    "integer",
    "intersect",
    "into",
    "is",
    "level",
    "like",
    "lock",
    "long",
    "maxextents",
    "minus",
    "mlslabel",
    "mode",
    "modify",
    "noaudit",
    "nocompress",
    "not",
    "nowait",
    "null",
    "number",
    "of",
    "offline",
    "on",
    "online",
    "option",
    "or",
    "order",
    "pctfree",
    "prior",
    "public",
    "raw",
    "rename",
    "resource",
    "revoke",
    "row",
    "rowid",
    "rownum",
    "rows",
    "select",
    "session",
    "set",
    "share",
    "size",
    "smallint",
    "start",
    "successful",
    "synonym",
    "sysdate",
    "table",
    "then",
    "to",
    "trigger",
    "uid",
    "union",
    "unique",
    "update",
    "user",
    "validate",
    "values",
    "varchar",
    "varchar2",
    "view",
    "whenever",
    "where",
    "with",
  ],
};
// For an unknown engine, claim only the portable core: words reserved in every
// grounded engine above. Anything engine-specific would be a guess.
const CORE_RESERVED = (RESERVED_WORDS.postgres ?? []).filter((w) =>
  (["mysql", "sqlite", "mssql", "oracle"] as const).every((d) => (RESERVED_WORDS[d] ?? []).includes(w)),
);

interface DialectRules {
  /** Engine creates an index for a foreign key automatically (MySQL/InnoDB). */
  autoIndexesForeignKeys: boolean;
  /** Advise timestamptz over `timestamp without time zone` (Postgres). */
  flagTimestampWithoutTz: boolean;
  /** Normalized data_type strings discouraged on this engine, mapped to a hint. */
  discouragedTypes: Record<string, string>;
  /** Lowercased identifiers that need quoting on this engine. */
  reservedWords: Set<string>;
  /** Product name for messages explaining engine-specific behavior ("PostgreSQL
   *  does not automatically index foreign keys") — naming the engine teaches the
   *  reader *why*. `unknown` has none and falls back to a generic message
   *  instead of claiming behavior we can't know. */
  label?: string;
}

const reserved = (d: Dialect) => new Set(RESERVED_WORDS[d] ?? CORE_RESERVED);

const RULES: Record<Dialect, DialectRules> = {
  postgres: {
    label: "PostgreSQL",
    autoIndexesForeignKeys: false,
    flagTimestampWithoutTz: true,
    discouragedTypes: { money: "numeric", character: "varchar/text" },
    reservedWords: reserved("postgres"),
  },
  mysql: {
    label: "MySQL",
    autoIndexesForeignKeys: true,
    flagTimestampWithoutTz: false,
    discouragedTypes: {},
    reservedWords: reserved("mysql"),
  },
  sqlite: {
    label: "SQLite",
    autoIndexesForeignKeys: false,
    flagTimestampWithoutTz: false,
    discouragedTypes: {},
    reservedWords: reserved("sqlite"),
  },
  mssql: {
    label: "SQL Server",
    autoIndexesForeignKeys: false,
    flagTimestampWithoutTz: false,
    discouragedTypes: {},
    reservedWords: reserved("mssql"),
  },
  oracle: {
    label: "Oracle",
    autoIndexesForeignKeys: false,
    flagTimestampWithoutTz: false,
    discouragedTypes: { char: "varchar2" },
    reservedWords: reserved("oracle"),
  },
  unknown: {
    autoIndexesForeignKeys: false,
    flagTimestampWithoutTz: false,
    discouragedTypes: {},
    reservedWords: reserved("unknown"),
  },
};

export const dialectRules = (d: Dialect): DialectRules => RULES[d] ?? RULES.unknown;
/** The exact reserved-word list for a dialect — exported so test:live can assert
 *  the baked postgres/mysql data still matches the live engines. */
export const reservedWordList = (d: Dialect): string[] => [...(RESERVED_WORDS[d] ?? CORE_RESERVED)];

export type DiagnosticCode =
  | "fk-no-index"
  | "id-no-fk"
  | "fk-type-mismatch"
  | "money-float"
  | "timestamp-no-tz"
  | "discouraged-type"
  | "reserved-word"
  | "cross-type-mismatch"
  | "no-primary-key"
  | "redundant-index"
  | "orm-method-collision"
  | "unused-index"
  | "snapshot-fk"
  | "log-table-indexes";

// Column names that collide with a method/attribute the ORM generates on the
// model object — naming a column this shadows or breaks that method. Distinct
// from SQL reserved words (`type` is fine in SQL but makes ActiveRecord treat the
// table as STI; `metadata` is fine in SQL but is SQLAlchemy's declarative attr).
// Conservative — only well-documented collisions, lower-cased. `id` is NEVER here
// (every ORM expects it). Gated on the project's detected/declared ORM.
const ORM_METHODS: Record<string, string[]> = {
  activerecord: [
    "type",
    "attributes",
    "errors",
    "save",
    "destroy",
    "update",
    "reload",
    "changes",
    "valid",
    "persisted",
    "class",
    "hash",
    "method",
    "send",
    "object_id",
    "freeze",
    "dup",
    "clone",
    "becomes",
    "association",
    "transaction",
    "lock",
    "cache_key",
  ],
  django: ["clean", "full_clean", "save", "delete", "objects", "pk", "refresh_from_db", "check", "validate_unique"],
  sqlalchemy: ["metadata", "query", "registry"],
  typeorm: ["save", "remove", "reload", "hasid", "recover", "softremove"],
  sequelize: [
    "save",
    "reload",
    "destroy",
    "update",
    "get",
    "set",
    "changed",
    "previous",
    "tojson",
    "validate",
    "increment",
    "decrement",
  ],
  prisma: [],
  drizzle: [],
};
const ORM_LABEL: Record<string, string> = {
  activerecord: "ActiveRecord",
  django: "Django",
  sqlalchemy: "SQLAlchemy",
  typeorm: "TypeORM",
  sequelize: "Sequelize",
  prisma: "Prisma",
  drizzle: "Drizzle",
};

export interface Diagnostic {
  code: DiagnosticCode;
  /** i18n key; the view renders translate(locale, messageKey, vars). */
  messageKey: string;
  vars: Record<string, string>;
}

/** Diagnostics split by where they attach in the ERD. */
export interface SchemaDiagnostics {
  columns: Map<string, Diagnostic[]>; // `${table}.${column}`
  tables: Map<string, Diagnostic[]>; // table name
  indexes: Map<string, Diagnostic[]>; // `${table}::${indexName}`
}

// Structural shapes — a subset of the ERD schema types, so callers pass their
// own richer Column/Index/etc. objects directly.
interface LintColumn {
  name: string;
  type: string;
  pk: boolean;
  fk: boolean;
  enumValues?: string[];
}
interface LintIndex {
  name: string;
  columns: string;
  unique: boolean;
  primary: boolean;
  partial?: boolean;
  scans?: number;
}
interface LintTable {
  name: string;
  columns: LintColumn[];
  indexes: LintIndex[];
  reads?: number;
}
interface LintRelation {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
}
interface LintSchema {
  tables: LintTable[];
  relations: LintRelation[];
  orms?: string[];
}

const normType = (t: string) => t.trim().toLowerCase();
const indexCols = (idx: LintIndex) =>
  idx.columns
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
const looksLikeForeignKey = (name: string) => /_id$/.test(name);
const FLOAT_TYPES = new Set(["real", "double precision", "float", "double", "float4", "float8"]);
const MONEY_NAME = /(amount|price|total|subtotal|cost|balance|fee|salary|payment|tax|discount|revenue|wage)/;

// A table that records events / immutable facts (orders, invoices, payments,
// shipments, anything *_history / *_log / audit_*). On such a table a value like
// the shipping address or the unit price must be frozen as it was at the time of
// the event — see snapshot-fk. Conservative on purpose (name-based heuristic).
const RECORD_TABLE =
  /^(orders?|order_(items?|lines?)|line_items?|invoices?|invoice_(items?|lines?)|receipts?|bills?|payments?|shipments?|deliveries|fulfil?lments?|bookings?|reservations?|sales?|sale_items?|purchases?|purchase_orders?|transactions?)$|(^|_)(history|histories|log|logs|audit|audits|archive|archives|snapshots?|ledger|journal)$/;
// Foreign-key columns whose *value* should be snapshotted on a record table —
// the address / price / rate the event used. Deliberately narrow: a plain
// customer_id / product_id / user_id reference is correct and is NOT matched
// (you do want to know which customer; it's the address/price that must freeze).
const SNAPSHOT_VALUE_COL =
  /(^|_)(shipping|billing|delivery|mailing|home|work)_address(_id)?$|(^|_)address_id$|(^|_)(unit_)?price_id$|(^|_)tax_rate_id$|(^|_)rate_id$|(^|_)tariff_id$/;
// A table whose name marks it as append-heavy (log / audit / events / history).
// On these, every extra secondary index is paid on every insert — see
// log-table-indexes.
const LOG_TABLE = /(^|_)(logs?|audit|audits|events?|histor(y|ies)|activit(y|ies)|traces?|metrics?)$/;
const LOG_TABLE_INDEX_THRESHOLD = 3;
// An index's job is to serve reads, so idx_scan = 0 only means "unused" once the
// table has actually been queried. Require this many reads (seq + index scans
// since stats reset) before claiming any index on it is unused — otherwise a
// brand-new / pre-launch DB (every index at 0) would flood with false positives.
// The write-heavy-but-never-read case is handled separately by log-table-indexes.
const UNUSED_INDEX_MIN_TABLE_READS = 50;
const isPrefix = (short: string[], long: string[]) =>
  short.length <= long.length && short.every((c, i) => c === long[i]);

/** Diagnostics for one column from local info only (cross-table checks live in
 *  analyzeSchema). Given its table, the whole schema and the engine. */
export function columnDiagnostics(
  table: LintTable,
  col: LintColumn,
  schema: LintSchema,
  dialect: Dialect,
): Diagnostic[] {
  const out: Diagnostic[] = [];
  const rules = dialectRules(dialect);
  const type = normType(col.type);

  if (col.fk) {
    if (!rules.autoIndexesForeignKeys) {
      // A partial index (WHERE predicate) only covers the matching rows, so it
      // does NOT cover the FK for cascade/JOIN — don't count it as coverage.
      const indexed = table.indexes.some((ix) => !ix.partial && indexCols(ix)[0] === col.name);
      if (!indexed) {
        const db = rules.label;
        out.push(
          db
            ? { code: "fk-no-index", messageKey: "erd.warn.fkNoIndexDb", vars: { column: col.name, db } }
            : { code: "fk-no-index", messageKey: "erd.warn.fkNoIndex", vars: { column: col.name } },
        );
      }
    }
    const rel = schema.relations.find((r) => r.fromTable === table.name && r.fromColumn === col.name);
    if (rel) {
      const refCol = schema.tables.find((t) => t.name === rel.toTable)?.columns.find((c) => c.name === rel.toColumn);
      // Deliberately compares enum columns by their *names* — unlike the
      // cross-type check's enum folding. An FK's two endpoints must be the same
      // type (the engine rejects an FK between two different named enums), so a
      // name difference here is a real error, not a per-context vocabulary.
      if (refCol && normType(refCol.type) !== type) {
        out.push({
          code: "fk-type-mismatch",
          messageKey: "erd.warn.fkTypeMismatch",
          vars: { column: col.name, type: col.type, ref: `${rel.toTable}.${rel.toColumn}`, refType: refCol.type },
        });
      }
      // A record/history table referencing a mutable master for a value that must
      // be frozen at event time (shipping address, unit price). Editing the master
      // later would silently rewrite the historical record. Advisory — both name
      // gates must match, and the message says to ignore it when intentional.
      if (RECORD_TABLE.test(table.name.toLowerCase()) && SNAPSHOT_VALUE_COL.test(col.name.toLowerCase())) {
        out.push({
          code: "snapshot-fk",
          messageKey: "erd.warn.snapshotFk",
          vars: { column: col.name, table: table.name, ref: rel.toTable },
        });
      }
    }
  } else if (!col.pk && looksLikeForeignKey(col.name)) {
    out.push({ code: "id-no-fk", messageKey: "erd.warn.idNoFk", vars: { column: col.name } });
  }

  if (FLOAT_TYPES.has(type) && MONEY_NAME.test(col.name)) {
    out.push({ code: "money-float", messageKey: "erd.warn.moneyFloat", vars: { column: col.name, type: col.type } });
  }
  if (rules.flagTimestampWithoutTz && type === "timestamp without time zone") {
    out.push({ code: "timestamp-no-tz", messageKey: "erd.warn.timestampNoTz", vars: { column: col.name } });
  }
  if (rules.discouragedTypes[type]) {
    out.push({
      code: "discouraged-type",
      messageKey: "erd.warn.discouragedType",
      vars: { column: col.name, type: col.type, suggest: rules.discouragedTypes[type] },
    });
  }
  if (rules.reservedWords.has(col.name.toLowerCase())) {
    out.push({ code: "reserved-word", messageKey: "erd.warn.reservedWord", vars: { name: col.name } });
  }
  // ORM method collision — only when the project's ORM is known (detected or
  // declared). One warning per column even if several active ORMs collide.
  const name = col.name.toLowerCase();
  for (const orm of schema.orms ?? []) {
    if ((ORM_METHODS[orm] ?? []).includes(name)) {
      out.push({
        code: "orm-method-collision",
        messageKey: "erd.warn.ormMethodCollision",
        vars: { column: col.name, orm: ORM_LABEL[orm] ?? orm },
      });
      break;
    }
  }
  return out;
}

/** Table-level diagnostics: missing primary key, reserved-word table name. */
export function tableDiagnostics(table: LintTable, dialect: Dialect): Diagnostic[] {
  const out: Diagnostic[] = [];
  if (!table.columns.some((c) => c.pk)) {
    out.push({ code: "no-primary-key", messageKey: "erd.warn.noPrimaryKey", vars: { table: table.name } });
  }
  if (dialectRules(dialect).reservedWords.has(table.name.toLowerCase())) {
    out.push({ code: "reserved-word", messageKey: "erd.warn.reservedWord", vars: { name: table.name } });
  }
  // A log/audit/events table carrying many droppable (non-PK, non-UNIQUE)
  // indexes: each one is maintained on every insert, which hurts a high-write
  // table. Static counterpart to the live unused-index check; both name gate +
  // count threshold must hold to keep it conservative.
  if (LOG_TABLE.test(table.name.toLowerCase())) {
    const secondary = table.indexes.filter((ix) => !ix.primary && !ix.unique).length;
    if (secondary >= LOG_TABLE_INDEX_THRESHOLD) {
      out.push({
        code: "log-table-indexes",
        messageKey: "erd.warn.logTableIndexes",
        vars: { table: table.name, count: String(secondary) },
      });
    }
  }
  return out;
}

/** Index-level diagnostics: an index made redundant by another (its columns are a
 *  prefix of a longer index, or it duplicates the primary key). A unique index is
 *  never reported as redundant against a non-unique one — it enforces a constraint
 *  the other doesn't. Partial indexes are out on both sides: one only indexes the
 *  rows matching its WHERE predicate, so it can't cover a full index, and it is
 *  itself a constraint / a different slice — never "redundant" against anything
 *  (real case: a full FK index next to a partial unique like `WHERE type =
 *  'favorite'` is NOT redundant; the partial doesn't index the other rows).
 *  Engine-agnostic. Returns a map of indexName → diagnostics. */
export function indexDiagnostics(table: LintTable): Map<string, Diagnostic[]> {
  const m = new Map<string, Diagnostic[]>();
  const pk = table.indexes.find((ix) => ix.primary);
  const pkCols = pk ? indexCols(pk) : null;
  for (const a of table.indexes) {
    if (a.primary) continue;
    if (a.partial) continue; // a partial index is a constraint / its own slice — never redundant
    const aCols = indexCols(a);
    let coveredBy: string | null = null;
    if (pkCols && aCols.length === pkCols.length && isPrefix(aCols, pkCols)) {
      coveredBy = pk!.name; // duplicates the PK's index
    } else {
      for (const b of table.indexes) {
        if (b === a || b.partial || !isPrefix(aCols, indexCols(b))) continue; // a partial b covers only its predicate's rows
        const bCols = indexCols(b);
        const longer = bCols.length > aCols.length;
        const exactDupKeepFirst = bCols.length === aCols.length && b.name < a.name;
        if (!longer && !exactDupKeepFirst) continue;
        if (a.unique && !b.unique) continue; // unique A still enforces uniqueness
        coveredBy = b.name;
        break;
      }
    }
    if (coveredBy) {
      m.set(a.name, [
        {
          code: "redundant-index",
          messageKey: "erd.warn.redundantIndex",
          vars: { index: a.name, columns: a.columns, by: coveredBy },
        },
      ]);
    }
  }
  // Unused index: never served a scan since stats were reset, yet still maintained
  // on every write. Only the live introspection sets `scans`, so `=== 0` (not
  // `!scans`) keeps this silent when usage is unknown (reconstruction / undefined).
  // PK- and UNIQUE-backing indexes are excluded — they enforce correctness even
  // when never scanned, so "drop it" would be wrong. Gated on the table having
  // actually been read (UNUSED_INDEX_MIN_TABLE_READS): on a fresh / pre-launch DB
  // every index is at 0, which is no evidence of being unused — only once the
  // table is being queried does a 0-scan index mean it is never chosen.
  const reads = table.reads ?? 0;
  if (reads >= UNUSED_INDEX_MIN_TABLE_READS) {
    for (const ix of table.indexes) {
      if (ix.scans === 0 && !ix.primary && !ix.unique) {
        const cur = m.get(ix.name) ?? [];
        cur.push({
          code: "unused-index",
          messageKey: "erd.warn.unusedIndex",
          vars: { index: ix.name, reads: String(reads) },
        });
        m.set(ix.name, cur);
      }
    }
  }
  return m;
}

/** All diagnostics for a schema, split by attachment point. Includes the global
 *  cross-table check (a column name with conflicting types across tables). */
export function analyzeSchema(schema: LintSchema, dialect: Dialect): SchemaDiagnostics {
  const columns = new Map<string, Diagnostic[]>();
  const tables = new Map<string, Diagnostic[]>();
  const indexes = new Map<string, Diagnostic[]>();

  // Column name → distinct types across the whole schema: `cmp` is the folded
  // comparison token, `disp` the actual type names for the message. Named enum
  // types all fold into one "enum" token: two *different* named enums on the same
  // column name (role = member_role / artist_role) are per-context vocabularies
  // that are never joined or compared — flagging them was a false positive. An
  // enum next to a non-enum (or int vs bigint) still counts as a mismatch.
  const typesByName = new Map<string, { cmp: Set<string>; disp: Set<string> }>();
  for (const t of schema.tables) {
    for (const c of t.columns) {
      let entry = typesByName.get(c.name);
      if (!entry) typesByName.set(c.name, (entry = { cmp: new Set(), disp: new Set() }));
      entry.cmp.add(c.enumValues ? "enum" : normType(c.type));
      // Mark enums in the display name: an enum and a non-enum can share the
      // same type string, and the message must not list one identical name twice.
      entry.disp.add(c.enumValues ? `${normType(c.type)} (enum)` : normType(c.type));
    }
  }

  for (const t of schema.tables) {
    const td = tableDiagnostics(t, dialect);
    if (td.length) tables.set(t.name, td);
    for (const [name, diags] of indexDiagnostics(t)) indexes.set(`${t.name}::${name}`, diags);
    for (const c of t.columns) {
      const diags = columnDiagnostics(t, c, schema, dialect);
      const conflicting = typesByName.get(c.name);
      if (conflicting && conflicting.cmp.size > 1) {
        diags.push({
          code: "cross-type-mismatch",
          messageKey: "erd.warn.crossTypeMismatch",
          vars: { column: c.name, types: [...conflicting.disp].join(", ") },
        });
      }
      if (diags.length) columns.set(`${t.name}.${c.name}`, diags);
    }
  }
  return { columns, tables, indexes };
}
