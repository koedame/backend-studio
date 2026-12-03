// Schema drift: compare the declared schema (an ORM's schema-as-code) against the
// live database, and report where they differ — tables/columns present in one but
// not the other, plus type and nullability mismatches. This is what `drizzle-kit
// check` / `tbls diff` do, surfaced in the UI. Pure (operates on normalized schema
// objects; the host reads the snapshot file and introspects the DB), so it
// unit-tests directly. Read-only — Backend Studio shows the drift, it never alters
// the schema. The diff core is ORM-agnostic; per-ORM adapters (drizzle's meta
// snapshot, prisma's schema.prisma) just normalize their declaration into the
// common shape.

export interface DriftColumn {
  name: string;
  /** The raw type string from the source (pg type name for both sides). */
  type: string;
  nullable: boolean;
}
export interface DriftTable {
  name: string;
  columns: DriftColumn[];
}
export type DriftSchema = DriftTable[];

export type DriftKind =
  | "missing-table" // declared, absent from the DB (needs a migration)
  | "extra-table" // in the DB, not declared (orphan / manual)
  | "missing-column"
  | "extra-column"
  | "type-mismatch"
  | "nullable-mismatch";

export interface Drift {
  kind: DriftKind;
  table: string;
  column?: string;
  /** For type / nullability mismatches: the declared vs actual value. */
  declared?: string;
  actual?: string;
}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

// Canonical Postgres type names + the aliases an ORM declaration / introspection
// might use, so equivalent types (serial≡integer, varchar≡character varying,
// timestamptz≡timestamp with time zone) don't read as drift.
const ALIAS: Record<string, string> = {
  serial: "integer",
  serial4: "integer",
  int: "integer",
  int4: "integer",
  integer: "integer",
  bigserial: "bigint",
  serial8: "bigint",
  int8: "bigint",
  bigint: "bigint",
  smallserial: "smallint",
  serial2: "smallint",
  int2: "smallint",
  smallint: "smallint",
  varchar: "character varying",
  "character varying": "character varying",
  bpchar: "character",
  char: "character",
  character: "character",
  bool: "boolean",
  boolean: "boolean",
  float8: "double precision",
  "double precision": "double precision",
  float: "double precision",
  float4: "real",
  real: "real",
  decimal: "numeric",
  numeric: "numeric",
  timestamp: "timestamp without time zone",
  "timestamp without time zone": "timestamp without time zone",
  timestamptz: "timestamp with time zone",
  "timestamp with time zone": "timestamp with time zone",
  time: "time without time zone",
  "time without time zone": "time without time zone",
  timetz: "time with time zone",
  "time with time zone": "time with time zone",
  text: "text",
  uuid: "uuid",
  jsonb: "jsonb",
  json: "json",
  date: "date",
  bytea: "bytea",
  inet: "inet",
  cidr: "cidr",
  interval: "interval",
};

/** Canonical type name, or null when the type isn't one we recognize (an enum,
 *  array, or custom/domain type) — the caller then skips the type comparison
 *  rather than flagging a false mismatch. */
export function canonType(t: string): string | null {
  // Drop a trailing length/precision group: varchar(255) → varchar, numeric(10,2) →
  // numeric, timestamp(6) with time zone → timestamp with time zone.
  let s = t.trim().toLowerCase();
  // By index rather than a regex, so a long run without ")" is read once.
  const open = s.indexOf("(");
  const close = open < 0 ? -1 : s.indexOf(")", open);
  if (close >= 0) s = s.slice(0, open).trimEnd() + s.slice(close + 1);
  return ALIAS[s] ?? null;
}

/** Normalize a drizzle-kit meta snapshot (`<dir>/meta/NNNN_snapshot.json`) into the
 *  common shape. Drizzle stores Postgres type names already, so types compare
 *  cleanly against introspection. Table keys are schema-qualified ("public.users"). */
export function drizzleSnapshotToSchema(snap: unknown): DriftSchema {
  if (!isRec(snap) || !isRec(snap.tables)) return [];
  const out: DriftTable[] = [];
  for (const [key, tbl] of Object.entries(snap.tables)) {
    if (!isRec(tbl)) continue;
    const name = str(tbl.name) || key.replace(/^[^.]+\./, "");
    const columns: DriftColumn[] = [];
    if (isRec(tbl.columns)) {
      for (const col of Object.values(tbl.columns)) {
        if (isRec(col)) columns.push({ name: str(col.name), type: str(col.type), nullable: col.notNull !== true });
      }
    }
    out.push({ name, columns });
  }
  return out;
}

// Prisma scalar → its Postgres default type (what `prisma migrate` emits when a
// field carries no `@db.*` native attribute). Compared canonically, so e.g. a
// DateTime maps to "timestamp" and reconciles with introspection's "timestamp
// without time zone".
const PRISMA_SCALAR: Record<string, string> = {
  String: "text",
  Boolean: "boolean",
  Int: "integer",
  BigInt: "bigint",
  Float: "double precision",
  Decimal: "numeric",
  DateTime: "timestamp",
  Json: "jsonb",
  Bytes: "bytea",
};

// Prisma `@db.<Native>` name (lowercased) → the Postgres type it generates. Names
// not listed fall through as-is — canonType returns null for the unknown ones, so
// they're left type-uncompared rather than mismatched.
const PRISMA_NATIVE: Record<string, string> = {
  varchar: "varchar",
  char: "char",
  text: "text",
  uuid: "uuid",
  citext: "citext",
  integer: "integer",
  smallint: "smallint",
  bigint: "bigint",
  boolean: "boolean",
  real: "real",
  doubleprecision: "double precision",
  decimal: "numeric",
  money: "money",
  timestamp: "timestamp",
  timestamptz: "timestamptz",
  date: "date",
  time: "time",
  timetz: "timetz",
  jsonb: "jsonb",
  json: "json",
  bytea: "bytea",
  inet: "inet",
  xml: "xml",
};

/** Strip Prisma `//` line comments (the DSL has no block comments), leaving `//`
 *  that sits inside a double-quoted string — e.g. a URL in `@default("http://…")`
 *  — intact so the field line still parses. */
function stripPrismaComments(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      let inStr = false;
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '"') inStr = !inStr;
        else if (!inStr && line[i] === "/" && line[i + 1] === "/") return line.slice(0, i);
      }
      return line;
    })
    .join("\n");
}

/** Split a Prisma schema into its top-level blocks. Prisma blocks never nest
 *  braces (attributes use `()`/`[]`), so each body runs from `{` to the next `}`. */
function prismaBlocks(src: string): { kind: string; name: string; body: string }[] {
  const out: { kind: string; name: string; body: string }[] = [];
  const re = /\b(model|enum|view|type)\s+([A-Za-z_]\w*)\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const end = src.indexOf("}", re.lastIndex);
    if (end === -1) break;
    out.push({ kind: m[1], name: m[2], body: src.slice(re.lastIndex, end) });
    re.lastIndex = end + 1;
  }
  return out;
}

/** The Postgres type a Prisma field column carries: its `@db.*` native type if
 *  present, otherwise the scalar's Postgres default. Arrays and enum/custom types
 *  resolve to a string canonType won't recognize, so only their presence and
 *  nullability are checked — never a false type mismatch. */
function prismaColumnType(baseType: string, line: string, isList: boolean): string {
  if (isList) return `${baseType}[]`;
  const native = line.match(/@db\.([A-Za-z]+)/);
  if (native) {
    const key = native[1].toLowerCase();
    return PRISMA_NATIVE[key] ?? key;
  }
  return PRISMA_SCALAR[baseType] ?? baseType;
}

/** Normalize a Prisma schema (`schema.prisma`, or the concatenation of a multi-file
 *  `prisma/schema/` folder) into the common shape. Only `model` blocks become tables
 *  — `@@map("…")` overrides the name, `@@ignore` drops the block, and a non-public
 *  `@@schema("…")` block is skipped (introspection is public-only, so we can't
 *  compare it and must not report a phantom missing table). `view` blocks are NOT
 *  emitted: Postgres reports every view column as nullable, so comparing them would
 *  fire a false nullable-mismatch on each — drift is a base-table concern, and the
 *  host drops DB views from the live side to match (see schemaDrift). Relation fields
 *  (type is another model/view, or carry `@relation`) are not columns and are
 *  skipped; the scalar foreign-key field is the column. `@map` overrides a column
 *  name; a trailing `?` marks it nullable (lists are non-null). */
export function prismaSchemaToSchema(text: string): DriftSchema {
  const blocks = prismaBlocks(stripPrismaComments(text));
  // A field whose type is a model/view name is a relation, not a column. Enums are
  // intentionally NOT here — an enum-typed field IS a column (its type is left
  // uncompared, so only presence/nullability are checked).
  const relationTargets = new Set(blocks.filter((b) => b.kind === "model" || b.kind === "view").map((b) => b.name));
  const out: DriftTable[] = [];
  for (const b of blocks) {
    if (b.kind !== "model") continue;
    if (/@@ignore\b/.test(b.body)) continue;
    const schemaAttr = b.body.match(/@@schema\(\s*"([^"]+)"\s*\)/);
    if (schemaAttr && schemaAttr[1] !== "public") continue; // multi-schema: non-public is not introspected
    const mapped = b.body.match(/@@map\(\s*"([^"]+)"\s*\)/);
    const columns: DriftColumn[] = [];
    for (const raw of b.body.split("\n")) {
      const line = raw.trim();
      if (!line || line.startsWith("@@")) continue;
      // The name + type + modifiers (`?`, `[]`) precede any `@attribute`; split there
      // so a parenthesised `Unsupported("…")?` or a `@default(...)` value can't fool
      // the nullable / list detection.
      const at = line.indexOf("@");
      const head = (at === -1 ? line : line.slice(0, at)).trim();
      const fm = head.match(/^([A-Za-z_]\w*)\s+([A-Za-z_]\w*)/);
      if (!fm) continue;
      const [, fieldName, baseType] = fm;
      // Relation fields and explicitly-ignored fields aren't database columns. The
      // `(?<!@)` keeps `@map`/`@ignore` from matching inside the block-level
      // `@@map`/`@@ignore` when a field shares its line.
      if (relationTargets.has(baseType) || /@relation\b/.test(line) || /(?<!@)@ignore\b/.test(line)) continue;
      const colMap = line.match(/(?<!@)@map\(\s*"([^"]+)"\s*\)/);
      const isList = head.includes("[]");
      columns.push({
        name: colMap ? colMap[1] : fieldName,
        type: prismaColumnType(baseType, line, isList),
        nullable: !isList && head.endsWith("?"),
      });
    }
    out.push({ name: mapped ? mapped[1] : b.name, columns });
  }
  return out;
}

/** Tables in the live DB that schema-as-code never declares, so they must not read
 *  as drift. The migration tracking table (any tool), plus — for prisma — everything
 *  in prisma's reserved `_`-prefixed namespace: `_prisma_migrations` and the implicit
 *  many-to-many join tables (`_AToB`) prisma generates from relations but never
 *  models. Application tables effectively never start with `_`, and prisma owns that
 *  prefix, so excluding it recognises prisma's namespace rather than guessing. */
export function isUnmanagedTrackingTable(name: string, tool: string, trackingTable?: string): boolean {
  if (trackingTable && name === trackingTable) return true;
  return tool === "prisma" && name.startsWith("_");
}

const ORDER: DriftKind[] = [
  "missing-table",
  "extra-table",
  "missing-column",
  "extra-column",
  "type-mismatch",
  "nullable-mismatch",
];

/** Diff a declared schema against the actual (live) schema. Tables/columns are
 *  matched by name (case-sensitive, as Postgres folds unquoted identifiers to
 *  lowercase already). Type mismatches are reported only when both types are
 *  recognized and canonically differ — unknown types are left uncompared to avoid
 *  false positives. */
export function diffSchema(declared: DriftSchema, actual: DriftSchema): Drift[] {
  const drifts: Drift[] = [];
  const decl = new Map(declared.map((t) => [t.name, t]));
  const act = new Map(actual.map((t) => [t.name, t]));

  for (const t of declared) if (!act.has(t.name)) drifts.push({ kind: "missing-table", table: t.name });
  for (const t of actual) if (!decl.has(t.name)) drifts.push({ kind: "extra-table", table: t.name });

  for (const dt of declared) {
    const at = act.get(dt.name);
    if (!at) continue;
    const dcols = new Map(dt.columns.map((c) => [c.name, c]));
    const acols = new Map(at.columns.map((c) => [c.name, c]));
    for (const dc of dt.columns)
      if (!acols.has(dc.name)) drifts.push({ kind: "missing-column", table: dt.name, column: dc.name });
    for (const ac of at.columns)
      if (!dcols.has(ac.name)) drifts.push({ kind: "extra-column", table: dt.name, column: ac.name });
    for (const dc of dt.columns) {
      const ac = acols.get(dc.name);
      if (!ac) continue;
      const dCanon = canonType(dc.type);
      const aCanon = canonType(ac.type);
      if (dCanon && aCanon && dCanon !== aCanon) {
        drifts.push({ kind: "type-mismatch", table: dt.name, column: dc.name, declared: dc.type, actual: ac.type });
      }
      if (dc.nullable !== ac.nullable) {
        drifts.push({
          kind: "nullable-mismatch",
          table: dt.name,
          column: dc.name,
          declared: nullLabel(dc.nullable),
          actual: nullLabel(ac.nullable),
        });
      }
    }
  }

  drifts.sort(
    (a, b) =>
      ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) ||
      a.table.localeCompare(b.table) ||
      (a.column ?? "").localeCompare(b.column ?? ""),
  );
  return drifts;
}

function nullLabel(nullable: boolean): string {
  return nullable ? "NULL" : "NOT NULL";
}
