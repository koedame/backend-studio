// Simple row filters for the Data tab (TablePlus-style: column / operator /
// value rows ANDed together). Pure module: builds the parameterized SQL for the
// live path and evaluates filters in JS for the demo path. Injection safety:
// the caller validates `column` against the live catalog before this module
// quotes it; values always travel as query parameters, never interpolated.

export type FilterOp =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "contains"
  | "ncontains"
  | "begins"
  | "ends"
  | "isnull"
  | "notnull";

export interface RowFilter {
  column: string;
  op: FilterOp;
  /** Comparison value; ignored by isnull/notnull. */
  value: string;
}

/** Operators that don't take a value (the UI hides the value input for these). */
export const NO_VALUE_OPS: ReadonlySet<FilterOp> = new Set(["isnull", "notnull"]);

export const FILTER_OPS: readonly FilterOp[] = [
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "contains",
  "ncontains",
  "begins",
  "ends",
  "isnull",
  "notnull",
];

export function isFilterOp(op: string): op is FilterOp {
  return (FILTER_OPS as readonly string[]).includes(op);
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** Escape LIKE metacharacters in a user value so "10%" matches a literal
 *  percent sign (backslash is Postgres' default ESCAPE character). */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (m) => `\\${m}`);
}

/** Operators that match on the column's text form (vs typed comparisons). */
const TEXT_MATCH_OPS: ReadonlySet<FilterOp> = new Set(["contains", "ncontains", "begins", "ends"]);

/** Canonical text form of a uuid (8-4-4-4-12, case-insensitive). */
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One filter as SQL. Text-match operators cast the column to text so they
 *  work on any column type (ILIKE on an integer column would otherwise error);
 *  comparison operators keep the column's own type and let Postgres coerce the
 *  text parameter (so `total > '100'` compares numerically on a numeric column). */
function filterSql(f: RowFilter, param: number, uuidCol: boolean): { sql: string; value?: string } {
  // uuid renders as hyphenated 8-4-4-4-12 text, so a substring that crosses a
  // group boundary ("ab31994279c6") would never match the hyphenated form.
  // Strip hyphens from both sides for text matches so either input shape hits.
  const textCol =
    uuidCol && TEXT_MATCH_OPS.has(f.op)
      ? `replace(${quoteIdent(f.column)}::text, '-', '')`
      : `${quoteIdent(f.column)}::text`;
  const textVal = uuidCol ? f.value.replace(/-/g, "") : f.value;
  const col = quoteIdent(f.column);
  switch (f.op) {
    case "eq":
      return { sql: `${col} = $${param}`, value: f.value };
    case "neq":
      return { sql: `${col} <> $${param}`, value: f.value };
    case "gt":
      return { sql: `${col} > $${param}`, value: f.value };
    case "gte":
      return { sql: `${col} >= $${param}`, value: f.value };
    case "lt":
      return { sql: `${col} < $${param}`, value: f.value };
    case "lte":
      return { sql: `${col} <= $${param}`, value: f.value };
    case "contains":
      return { sql: `${textCol} ILIKE $${param}`, value: `%${escapeLike(textVal)}%` };
    case "ncontains":
      return { sql: `${textCol} NOT ILIKE $${param}`, value: `%${escapeLike(textVal)}%` };
    case "begins":
      return { sql: `${textCol} ILIKE $${param}`, value: `${escapeLike(textVal)}%` };
    case "ends":
      return { sql: `${textCol} ILIKE $${param}`, value: `%${escapeLike(textVal)}` };
    case "isnull":
      return { sql: `${col} IS NULL` };
    case "notnull":
      return { sql: `${col} IS NOT NULL` };
  }
}

/** Header-click sort. One column at a time (the Data tab cycles desc → asc → off). */
export interface RowSort {
  column: string;
  dir: "asc" | "desc";
}

/** Build the paged SELECT for the Data tab. `table`, every filter column and
 *  the sort column must already be catalog-validated by the caller. Fetches
 *  limit+1 rows so the caller can detect whether a next page exists without a
 *  COUNT(*). */
export function buildRowsQuery(
  table: string,
  filters: RowFilter[],
  limit: number,
  offset: number,
  sort?: RowSort,
  uuidColumns?: ReadonlySet<string>,
): { text: string; values: string[] } {
  const values: string[] = [];
  const where: string[] = [];
  for (const f of filters) {
    const part = filterSql(f, values.length + 1, uuidColumns?.has(f.column) ?? false);
    where.push(part.sql);
    if (part.value !== undefined) values.push(part.value);
  }
  const whereSql = where.length ? ` where ${where.join(" and ")}` : "";
  const orderSql = sort ? ` order by ${quoteIdent(sort.column)} ${sort.dir === "desc" ? "desc" : "asc"}` : "";
  const text =
    `select * from ${quoteIdent(table)}${whereSql}${orderSql}` +
    ` limit $${values.length + 1} offset $${values.length + 2}`;
  values.push(String(limit + 1), String(offset));
  return { text, values };
}

/** JS evaluation of one filter for the demo (non-live) path, mirroring the SQL
 *  semantics: comparisons go numeric when both sides parse as numbers, text
 *  matches are case-insensitive. */
export function matchesFilter(row: Record<string, unknown>, f: RowFilter): boolean {
  const raw = row[f.column];
  if (f.op === "isnull") return raw === null || raw === undefined;
  if (f.op === "notnull") return raw !== null && raw !== undefined;
  if (raw === null || raw === undefined) return false; // SQL comparisons with NULL are never true
  let s = String(raw);
  let v = f.value;
  // Mirror the live path's uuid handling. The demo path has no catalog, so a
  // uuid column is recognized by the row value's canonical text shape.
  if (TEXT_MATCH_OPS.has(f.op) && UUID_SHAPE.test(s)) {
    s = s.replace(/-/g, "");
    v = v.replace(/-/g, "");
  }
  const cmp = (): number => {
    const a = Number(s);
    const b = Number(f.value);
    if (Number.isFinite(a) && Number.isFinite(b) && f.value.trim() !== "") return a - b;
    return s < f.value ? -1 : s > f.value ? 1 : 0;
  };
  switch (f.op) {
    case "eq":
      return s === f.value || cmp() === 0;
    case "neq":
      return !(s === f.value || cmp() === 0);
    case "gt":
      return cmp() > 0;
    case "gte":
      return cmp() >= 0;
    case "lt":
      return cmp() < 0;
    case "lte":
      return cmp() <= 0;
    case "contains":
      return s.toLowerCase().includes(v.toLowerCase());
    case "ncontains":
      return !s.toLowerCase().includes(v.toLowerCase());
    case "begins":
      return s.toLowerCase().startsWith(v.toLowerCase());
    case "ends":
      return s.toLowerCase().endsWith(v.toLowerCase());
  }
}

export function matchesFilters(row: Record<string, unknown>, filters: RowFilter[]): boolean {
  return filters.every((f) => matchesFilter(row, f));
}

/** Value comparison for the demo path's sort, mirroring Postgres closely
 *  enough: numbers compare numerically, Dates chronologically, everything else
 *  lexicographically; NULLs sort last ascending (so reversing for desc puts
 *  them first, like Postgres' default). */
export function compareValues(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  const sa = String(a);
  const sb = String(b);
  const na = Number(sa);
  const nb = Number(sb);
  if (Number.isFinite(na) && Number.isFinite(nb) && sa.trim() !== "" && sb.trim() !== "") return na - nb;
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** Demo-path sort (the live path sorts in SQL). */
export function sortRows(rows: Array<Record<string, unknown>>, sort: RowSort): Array<Record<string, unknown>> {
  const sorted = [...rows].sort((x, y) => compareValues(x[sort.column], y[sort.column]));
  return sort.dir === "desc" ? sorted.reverse() : sorted;
}

/** Parse the untyped sort payload from the bridge (runtime validation — the
 *  TS type is not trusted; the column is catalog-checked later). */
export function sanitizeSort(input: unknown): RowSort | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const { column, dir } = input as Record<string, unknown>;
  if (typeof column !== "string" || column === "") return undefined;
  return { column, dir: dir === "desc" ? "desc" : "asc" };
}

/** Parse the untyped filter payload coming over the webview bridge. Drops
 *  malformed entries and unknown operators (runtime allowlist — the TS type on
 *  the channel is not trusted). Returns at most `max` filters. */
export function sanitizeFilters(input: unknown, max = 10): RowFilter[] {
  if (!Array.isArray(input)) return [];
  const out: RowFilter[] = [];
  for (const item of input) {
    if (out.length >= max) break;
    if (typeof item !== "object" || item === null) continue;
    const { column, op, value } = item as Record<string, unknown>;
    if (typeof column !== "string" || column === "" || typeof op !== "string" || !isFilterOp(op)) continue;
    out.push({ column, op, value: typeof value === "string" ? value : "" });
  }
  return out;
}
