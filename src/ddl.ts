// Reconstruct a database Schema by replaying a migration's SQL DDL — the
// tool-agnostic way to see the resulting schema (and its schema-lint warnings)
// WITHOUT a live database. Any migration tool that emits SQL files (dbmate,
// Flyway, golang-migrate, plain-SQL, and drizzle — whose migration files are SQL)
// is covered by this one path; tools that don't emit SQL (Rails schema.rb,
// Alembic op.*, Ridgepole/Prisma DSL) get their own adapter behind the same
// `Schema` interface. The output feeds the same `analyzeSchema` the live ERD uses,
// so warnings are identical regardless of source.
//
// Pure (no pg / vscode). Handles the common DDL subset migration tools emit:
// CREATE TABLE (inline + table constraints), ALTER TABLE with comma-separated
// multi-actions — ADD [COLUMN] / DROP COLUMN / ADD CONSTRAINT (incl. drizzle's
// separate FK statements) / DROP CONSTRAINT / ALTER COLUMN / RENAME (renames
// follow into FKs and indexes) — CREATE [UNIQUE] INDEX (incl. partial `WHERE`),
// DROP TABLE/INDEX, CREATE TYPE … AS ENUM. REFERENCES without a column list
// resolves to the target's primary key; dollar-quoted bodies ($$…$$) stay
// whole. It is not a full SQL parser — unrecognized statements are skipped,
// not fatal.

import type { Schema, Column, Index, Relation, Dialect } from "./schema.ts";
import { soleUniqueColumns } from "./schema.ts";

interface MCol {
  name: string;
  type: string;
  nullable: boolean;
  default: string;
  pkInline: boolean;
}
interface MUnique {
  name: string;
  cols: string[];
  partial: boolean;
}
interface MIndex {
  name: string;
  cols: string[];
  unique: boolean;
  partial: boolean;
}
interface MFk {
  fromTable: string;
  fromCol: string;
  toTable: string;
  toCol: string;
  cname?: string;
  onDelete?: string;
  onUpdate?: string;
}
interface MTable {
  name: string;
  cols: Map<string, MCol>;
  pk: string[];
  uniques: MUnique[];
  indexes: MIndex[];
}

/** Strip the quotes and any schema qualifier from an identifier: `"public"."t"` →
 *  `t`, `"Col"` → `Col`, `schema.tbl` → `tbl`. */
function unq(raw: string): string {
  let s = raw.trim();
  // take the last dotted segment, respecting quotes
  const parts = splitTopLevel(s, ".");
  s = parts[parts.length - 1].trim();
  if (s.startsWith('"') && s.endsWith('"')) s = s.slice(1, -1).replace(/""/g, '"');
  if (s.startsWith("`") && s.endsWith("`")) s = s.slice(1, -1);
  return s;
}

/** Split on a delimiter at bracket-depth 0 (parens AND square brackets — `,`
 *  inside `ARRAY[1,2]` must not split) and outside string/identifier quotes. */
function splitTopLevel(s: string, delim: string): string[] {
  const out: string[] = [];
  let depth = 0,
    q: string | null = null,
    buf = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      buf += c;
      if (c === q) {
        if (s[i + 1] === q) {
          buf += s[++i];
        } else q = null;
      }
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      q = c;
      buf += c;
      continue;
    }
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    if (depth === 0 && s.startsWith(delim, i)) {
      out.push(buf);
      buf = "";
      i += delim.length - 1;
      continue;
    }
    buf += c;
  }
  out.push(buf);
  return out;
}

// A dollar-quote opener at the match position: $$ or $tag$ (Postgres).
const DOLLAR_TAG = /\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$/y;

/** Split a SQL script into statements, dropping line and block comments (so
 *  drizzle's `--> statement-breakpoint` markers vanish too), at top-level `;`
 *  outside strings. Postgres dollar-quoted bodies ($$…$$ / $tag$…$tag$, e.g. a
 *  CREATE FUNCTION trigger body) are kept whole — the `;` and comment markers
 *  inside them must not split or strip, or body fragments would leak into the
 *  replay as phantom statements. */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let buf = "",
    q: string | null = null,
    line = false,
    block = false;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i],
      n = sql[i + 1];
    if (line) {
      if (c === "\n") {
        line = false;
        buf += c;
      }
      continue;
    }
    if (block) {
      if (c === "*" && n === "/") {
        block = false;
        i++;
      }
      continue;
    }
    if (q) {
      buf += c;
      if (c === q) {
        if (sql[i + 1] === q) buf += sql[++i];
        else q = null;
      }
      continue;
    }
    if (c === "-" && n === "-") {
      line = true;
      continue;
    }
    if (c === "/" && n === "*") {
      block = true;
      i++;
      continue;
    }
    if (c === "$") {
      DOLLAR_TAG.lastIndex = i;
      const m = DOLLAR_TAG.exec(sql);
      if (m) {
        const tag = m[0];
        const end = sql.indexOf(tag, i + tag.length);
        const stop = end === -1 ? sql.length : end + tag.length;
        buf += sql.slice(i, stop);
        i = stop - 1;
        continue;
      }
    }
    if (c === "'" || c === '"' || c === "`") {
      q = c;
      buf += c;
      continue;
    }
    if (c === ";") {
      if (buf.trim()) out.push(buf.trim());
      buf = "";
      continue;
    }
    buf += c;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

/** Find the first parenthesized group and return text before `(`, inside, after. */
function outerParen(s: string): { before: string; inner: string; after: string } | null {
  const start = s.indexOf("(");
  if (start < 0) return null;
  let depth = 0,
    q: string | null = null;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === q) {
        if (s[i + 1] === q) i++;
        else q = null;
      }
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      q = c;
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) return { before: s.slice(0, start), inner: s.slice(start + 1, i), after: s.slice(i + 1) };
    }
  }
  return null;
}

const COL_LIST = (inner: string) =>
  splitTopLevel(inner, ",")
    .map((c) => unq(c.trim().replace(/\s+(asc|desc)\b.*$/i, "")))
    .filter(Boolean);

const MOD = /\b(primary\s+key|not\s+null|null|default|unique|references|generated|check|collate)\b/i;

// Postgres serial pseudo-types → the type the engine actually stores (and what
// information_schema reports back). Keeping "serial" would make the reconstructed
// schema disagree with the live one over the same database.
const SERIAL_TYPES: Record<string, string> = {
  serial: "integer",
  serial4: "integer",
  bigserial: "bigint",
  serial8: "bigint",
  smallserial: "smallint",
  serial2: "smallint",
};

const ACTIONS: Record<string, string> = {
  cascade: "CASCADE",
  "set null": "SET NULL",
  "set default": "SET DEFAULT",
  restrict: "RESTRICT",
  "no action": "NO ACTION",
};
const action = (raw?: string): string | undefined =>
  raw ? (ACTIONS[raw.trim().toLowerCase()] ?? raw.trim().toUpperCase()) : undefined;

// A possibly schema-qualified identifier: `"public"."users"` / `users` / `` `t` ``.
const IDENT = /^\s*((?:"[^"]+"|\x60[^\x60]+\x60|[\w$]+)(?:\s*\.\s*(?:"[^"]+"|\x60[^\x60]+\x60|[\w$]+))*)/;

/** Parse `REFERENCES <table>[(<cols>)] [ON DELETE x] [ON UPDATE y] …`. The column
 *  list is optional in SQL — it defaults to the referenced table's primary key,
 *  which emit() resolves once all tables are known (toCols comes back empty).
 *  `after` is everything past the referenced table/columns, so callers can scan
 *  the *remaining* column modifiers (a trailing UNIQUE / NOT NULL is legal after
 *  REFERENCES) without the referenced table's name reading as a keyword. */
function parseRefs(
  text: string,
): { toTable: string; toCols: string[]; after: string; onDelete?: string; onUpdate?: string } | null {
  const tm = IDENT.exec(text);
  if (!tm) return null;
  const toTable = unq(tm[1]);
  let rest = text.slice(tm[0].length);
  let toCols: string[] = [];
  if (/^\s*\(/.test(rest)) {
    const p = outerParen(rest);
    if (p) {
      toCols = COL_LIST(p.inner);
      rest = p.after;
    }
  }
  const del = /on\s+delete\s+(cascade|set\s+null|set\s+default|restrict|no\s+action)/i.exec(rest);
  const upd = /on\s+update\s+(cascade|set\s+null|set\s+default|restrict|no\s+action)/i.exec(rest);
  return { toTable, toCols, after: rest, onDelete: action(del?.[1]), onUpdate: action(upd?.[1]) };
}

export function reconstructSchema(sql: string, dialect: Dialect = "postgres"): Schema {
  const tables = new Map<string, MTable>();
  const fks: MFk[] = [];
  const dropFks = (pred: (f: MFk) => boolean) => {
    for (let i = fks.length - 1; i >= 0; i--) if (pred(fks[i])) fks.splice(i, 1);
  };
  // Named enum types (CREATE TYPE … AS ENUM) → labels, so columns of that type
  // carry their allowed values like the live introspection does.
  const enums = new Map<string, string[]>();
  const table = (name: string): MTable => {
    let t = tables.get(name);
    if (!t) {
      t = { name, cols: new Map(), pk: [], uniques: [], indexes: [] };
      tables.set(name, t);
    }
    return t;
  };

  // A column definition (in CREATE TABLE or ADD COLUMN): `"name" TYPE [modifiers]`.
  const addColumn = (t: MTable, def: string) => {
    const m = /^\s*("[^"]+"|\x60[^\x60]+\x60|[\w$]+)\s+([\s\S]+)$/.exec(def);
    if (!m) return;
    const name = unq(m[1]);
    const rest = m[2].trim();
    const rawType =
      rest
        .split(MOD)[0]
        .trim()
        .replace(/^"(.+)"$/, "$1") || rest;
    // serial/bigserial are write-time shorthands; the engine stores integer/bigint
    // and that's what live introspection reports. Normalize so the reconstructed
    // warnings match the live ones (`id serial` + `user_id integer REFERENCES …`
    // must not read as an fk-type-mismatch). serial also implies NOT NULL.
    const serial = SERIAL_TYPES[rawType.toLowerCase()];
    const type = serial ?? rawType;
    const notNull = serial !== undefined || /\bnot\s+null\b/i.test(rest);
    const def2 =
      /\bdefault\s+([\s\S]+?)(?=\s+(?:not\s+null|null|primary\s+key|unique|references|generated|check|collate)\b|$)/i.exec(
        rest,
      );
    const col: MCol = {
      name,
      type,
      nullable: !notNull,
      default: def2 ? def2[1].trim() : "",
      pkInline: /\bprimary\s+key\b/i.test(rest),
    };
    t.cols.set(name, col);
    if (col.pkInline && !t.pk.includes(name)) t.pk.push(name);
    const ref = /\breferences\s+([\s\S]+)$/i.exec(rest);
    const r = ref ? parseRefs(ref[1]) : null;
    if (r)
      fks.push({
        fromTable: t.name,
        fromCol: name,
        toTable: r.toTable,
        toCol: r.toCols[0] ?? "",
        onDelete: r.onDelete,
        onUpdate: r.onUpdate,
      });
    // Column constraints are order-free, so UNIQUE may sit before or after a
    // REFERENCES clause. Scan the modifiers with the REFERENCES target cut out,
    // so a trailing UNIQUE is caught and a table named "unique" isn't.
    const mods = ref ? `${rest.slice(0, ref.index)} ${r?.after ?? ""}` : rest;
    if (/\bunique\b/i.test(mods)) t.uniques.push({ name: `${t.name}_${name}_key`, cols: [name], partial: false });
  };

  // A table-level constraint (in CREATE TABLE body, or after ALTER TABLE ADD).
  const addConstraint = (t: MTable, body: string, cname: string) => {
    let b = body.trim();
    const cm = /^constraint\s+("[^"]+"|\x60[^\x60]+\x60|[\w]+)\s+([\s\S]+)$/i.exec(b);
    if (cm) {
      cname = unq(cm[1]);
      b = cm[2].trim();
    }
    if (/^primary\s+key\b/i.test(b)) {
      const p = outerParen(b);
      if (p) for (const c of COL_LIST(p.inner)) if (!t.pk.includes(c)) t.pk.push(c);
      return;
    }
    if (/^unique\b/i.test(b)) {
      const p = outerParen(b);
      if (p) t.uniques.push({ name: cname || `${t.name}_unique`, cols: COL_LIST(p.inner), partial: false });
      return;
    }
    if (/^foreign\s+key\b/i.test(b)) {
      const p = outerParen(b);
      if (!p) return;
      const fromCols = COL_LIST(p.inner);
      const rm = /\breferences\s+([\s\S]+)$/i.exec(p.after);
      const r = rm ? parseRefs(rm[1]) : null;
      if (r)
        fromCols.forEach((fc, i) => {
          fks.push({
            fromTable: t.name,
            fromCol: fc,
            toTable: r.toTable,
            toCol: r.toCols[i] ?? r.toCols[0] ?? "",
            cname,
            onDelete: r.onDelete,
            onUpdate: r.onUpdate,
          });
        });
      return;
    }
    // CHECK / EXCLUDE / other table constraints — not needed for the schema model.
  };

  // Keywords that mean "this ADD is a constraint, not a column". key/index/
  // fulltext/spatial are MySQL constraint syntax but legal column names on
  // Postgres (`ALTER TABLE t ADD key int` adds a column there) — dialect-gated.
  const constraintKeyword =
    dialect === "mysql"
      ? /^(constraint|primary|unique|foreign|check|exclude|index|key|fulltext|spatial)\b/i
      : /^(constraint|primary|unique|foreign|check|exclude)\b/i;

  // One ALTER TABLE action (the part after the table name; a statement may
  // carry several, comma-separated).
  const applyAlterAction = (t: MTable, act: string) => {
    let a: RegExpExecArray | null;
    // The COLUMN keyword is optional (`ALTER TABLE t ADD subtitle text` is valid
    // Postgres/MySQL); anything starting with a constraint keyword goes to the
    // ADD-constraint branch instead.
    if ((a = /^add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?([\s\S]+)$/i.exec(act)) && !constraintKeyword.test(a[1])) {
      addColumn(t, a[1]);
    } else if ((a = /^drop\s+column\s+(?:if\s+exists\s+)?("[^"]+"|\x60[^\x60]+\x60|[\w]+)/i.exec(act))) {
      const c = unq(a[1]);
      t.cols.delete(c);
      t.pk = t.pk.filter((x) => x !== c);
      // The engine drops the column's dependent constraints and indexes with it.
      dropFks((f) => (f.fromTable === t.name && f.fromCol === c) || (f.toTable === t.name && f.toCol === c));
      t.uniques = t.uniques.filter((u) => !u.cols.includes(c));
      t.indexes = t.indexes.filter((ix) => !ix.cols.includes(c));
    } else if ((a = /^drop\s+constraint\s+(?:if\s+exists\s+)?("[^"]+"|\x60[^\x60]+\x60|[\w]+)/i.exec(act))) {
      // A dropped constraint must leave the model, or removed FKs/uniques keep
      // drawing phantom relations. Named constraints match their recorded name;
      // an inline FK (no recorded name) matches the Postgres default pattern
      // <table>_<col>_fkey — but only when nameless, so an unrelated constraint
      // that happens to be named like the pattern can't drop a named FK.
      const n = unq(a[1]);
      dropFks((f) => f.fromTable === t.name && (f.cname === n || (!f.cname && `${t.name}_${f.fromCol}_fkey` === n)));
      t.uniques = t.uniques.filter((u) => u.name !== n);
      if (n === `${t.name}_pkey`) t.pk = [];
    } else if ((a = /^add\s+(?:constraint\s+("[^"]+"|\x60[^\x60]+\x60|[\w]+)\s+)?([\s\S]+)$/i.exec(act))) {
      addConstraint(t, a[2], a[1] ? unq(a[1]) : "");
    } else if ((a = /^alter\s+column\s+("[^"]+"|\x60[^\x60]+\x60|[\w]+)\s+([\s\S]+)$/i.exec(act))) {
      const c = t.cols.get(unq(a[1]));
      if (c) {
        const rest = a[2];
        if (/^set\s+not\s+null/i.test(rest)) c.nullable = false;
        else if (/^drop\s+not\s+null/i.test(rest)) c.nullable = true;
        else if (/^drop\s+default/i.test(rest)) c.default = "";
        else {
          const d = /^set\s+default\s+([\s\S]+)$/i.exec(rest);
          if (d) c.default = d[1].trim();
          const ty = /^(?:set\s+data\s+)?type\s+([\s\S]+?)(?:\s+using\b[\s\S]*)?$/i.exec(rest);
          if (ty) c.type = ty[1].trim().replace(/^"(.+)"$/, "$1");
        }
      }
    } else if (
      (a = /^rename\s+column\s+("[^"]+"|\x60[^\x60]+\x60|[\w]+)\s+to\s+("[^"]+"|\x60[^\x60]+\x60|[\w]+)/i.exec(act))
    ) {
      const from = unq(a[1]),
        to = unq(a[2]);
      const c = t.cols.get(from);
      if (c) {
        c.name = to;
        const reordered = new Map<string, MCol>();
        for (const [k, v] of t.cols) reordered.set(k === from ? to : k, v);
        t.cols = reordered;
        // Everything keyed by the column name follows the rename, or the FK
        // flag / relation / index coverage silently detaches from the column.
        const ren = (x: string) => (x === from ? to : x);
        t.pk = t.pk.map(ren);
        for (const u of t.uniques) u.cols = u.cols.map(ren);
        for (const ix of t.indexes) ix.cols = ix.cols.map(ren);
        for (const f of fks) {
          if (f.fromTable === t.name && f.fromCol === from) f.fromCol = to;
          if (f.toTable === t.name && f.toCol === from) f.toCol = to;
        }
      }
    } else if ((a = /^rename\s+to\s+("[^"]+"|\x60[^\x60]+\x60|[\w]+)/i.exec(act))) {
      const to = unq(a[1]);
      tables.delete(t.name);
      // Relations referencing the old name follow, or emit() would drop them
      // (it filters on the current table-name set).
      for (const f of fks) {
        if (f.fromTable === t.name) f.fromTable = to;
        if (f.toTable === t.name) f.toTable = to;
      }
      t.name = to;
      tables.set(to, t);
    }
  };

  for (const stmt of splitStatements(sql)) {
    const s = stmt.trim();
    let m: RegExpExecArray | null;

    if (/^create\s+table\b/i.test(s)) {
      const p = outerParen(s);
      if (!p) continue;
      const nameM = /^create\s+table\s+(?:if\s+not\s+exists\s+)?([\s\S]+)$/i.exec(p.before);
      if (!nameM) continue;
      const t = table(unq(nameM[1]));
      for (const raw of splitTopLevel(p.inner, ",")) {
        const item = raw.trim();
        if (!item) continue;
        if (
          /^(constraint\s+("[^"]+"|\x60[^\x60]+\x60|[\w]+)\s+)?(primary\s+key|unique|foreign\s+key|check|exclude)\b/i.test(
            item,
          )
        )
          addConstraint(t, item, "");
        else if (/^(like|using)\b/i.test(item)) continue;
        else addColumn(t, item);
      }
      continue;
    }

    if (
      (m = /^alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?("[^"]+"|\x60[^\x60]+\x60|[\w."]+)\s+([\s\S]+)$/i.exec(s))
    ) {
      // Don't materialize a table the replay never created (CREATE TABLE … AS,
      // partitions, or a skipped statement) — a fabricated 0-column table would
      // draw an empty entity and a false no-primary-key warning.
      const t = tables.get(unq(m[1]));
      if (!t) continue;
      // One statement can carry several comma-separated actions
      // (`ADD COLUMN a int, ADD COLUMN b int`) — dispatch each.
      for (const rawAct of splitTopLevel(m[2], ",")) applyAlterAction(t, rawAct.trim());
      continue;
    }

    if (
      (m =
        /^create\s+(unique\s+)?index\s+(?:concurrently\s+)?(?:if\s+not\s+exists\s+)?("[^"]+"|\x60[^\x60]+\x60|[\w]+)\s+on\s+(?:only\s+)?("[^"]+"|\x60[^\x60]+\x60|[\w."]+)([\s\S]+)$/i.exec(
          s,
        ))
    ) {
      const unique = !!m[1];
      const name = unq(m[2]);
      const t = tables.get(unq(m[3])); // unknown target → skip, don't fabricate
      if (!t) continue;
      const tail = m[4];
      const p = outerParen(tail.replace(/^\s*using\s+\w+\s*/i, ""));
      if (!p) continue;
      const partial = /\bwhere\b/i.test(p.after);
      t.indexes.push({ name, cols: COL_LIST(p.inner), unique, partial });
      continue;
    }

    if ((m = /^drop\s+table\s+(?:if\s+exists\s+)?("[^"]+"|\x60[^\x60]+\x60|[\w."]+)/i.exec(s))) {
      tables.delete(unq(m[1]));
      continue;
    }
    if ((m = /^drop\s+index\s+(?:concurrently\s+)?(?:if\s+exists\s+)?("[^"]+"|\x60[^\x60]+\x60|[\w."]+)/i.exec(s))) {
      const n = unq(m[1]);
      for (const t of tables.values()) t.indexes = t.indexes.filter((ix) => ix.name !== n);
      continue;
    }
    if ((m = /^create\s+type\s+("[^"]+"|[\w."]+)\s+as\s+enum\s*\(([\s\S]*)\)/i.exec(s))) {
      const labels = [...m[2].matchAll(/'((?:[^']|'')*)'/g)].map((x) => x[1].replace(/''/g, "'"));
      enums.set(unq(m[1]).toLowerCase(), labels);
    }
    // Other CREATE TYPE forms / SCHEMA / EXTENSION / SET / etc. — not needed; skip.
  }

  return emit(tables, fks, dialect, enums);
}

function emit(tables: Map<string, MTable>, fks: MFk[], dialect: Dialect, enums: Map<string, string[]>): Schema {
  const fkCols = new Set(fks.map((f) => `${f.fromTable}.${f.fromCol}`));

  // Sole-unique columns (for 1:1 vs 1:N), reusing the shared classifier. Only
  // non-partial uniques count — a partial unique index isn't globally unique.
  const keyRows: Array<{ kind: string; table_name: string; column_name: string; constraint_name: string }> = [];
  for (const t of tables.values()) {
    for (const c of t.pk)
      keyRows.push({ kind: "PRIMARY KEY", table_name: t.name, column_name: c, constraint_name: `${t.name}_pkey` });
    for (const u of t.uniques)
      if (!u.partial)
        for (const c of u.cols)
          keyRows.push({ kind: "UNIQUE", table_name: t.name, column_name: c, constraint_name: u.name });
    for (const ix of t.indexes)
      if (ix.unique && !ix.partial)
        for (const c of ix.cols)
          keyRows.push({ kind: "UNIQUE", table_name: t.name, column_name: c, constraint_name: ix.name });
  }
  const sole = soleUniqueColumns(keyRows);

  const schemaTables = [...tables.values()].map((t) => {
    const columns: Column[] = [...t.cols.values()].map((c) => {
      const vals = enums.get(unq(c.type).toLowerCase());
      return {
        name: c.name,
        type: c.type,
        pk: t.pk.includes(c.name),
        fk: fkCols.has(`${t.name}.${c.name}`),
        nullable: c.nullable,
        comment: "",
        default: c.default,
        ...(vals ? { enumValues: vals } : {}),
      };
    });
    const indexes: Index[] = [];
    if (t.pk.length)
      indexes.push({ name: `${t.name}_pkey`, columns: t.pk.join(", "), unique: true, primary: true, partial: false });
    for (const u of t.uniques)
      indexes.push({ name: u.name, columns: u.cols.join(", "), unique: true, primary: false, partial: u.partial });
    for (const ix of t.indexes)
      indexes.push({
        name: ix.name,
        columns: ix.cols.join(", "),
        unique: ix.unique,
        primary: false,
        partial: ix.partial,
      });
    return { name: t.name, columns, indexes };
  });

  const names = new Set(tables.keys());
  const relations: Relation[] = fks
    .filter((f) => names.has(f.fromTable) && names.has(f.toTable))
    .map((f) => ({
      // `REFERENCES t` without a column list targets t's primary key — resolved
      // here, where every table (including ones declared later) is known.
      fromTable: f.fromTable,
      fromColumn: f.fromCol,
      toTable: f.toTable,
      toColumn: f.toCol || (tables.get(f.toTable)?.pk[0] ?? f.fromCol),
      cardinality: sole.has(`${f.fromTable}.${f.fromCol}`) ? ("1:1" as const) : ("1:N" as const),
      onDelete: f.onDelete,
      onUpdate: f.onUpdate,
    }));

  return { tables: schemaTables, relations, dialect };
}
