import { parseDocument, isSeq } from "yaml";

/** A database connection as entered in the Add-tool form. Empty/undefined
 *  fields are dropped so URL-mode connections don't carry blank host/port and
 *  vice-versa. */
export interface ConnectionInput {
  name?: string;
  kind?: string;
  host?: string;
  /** A literal port, or a `${VAR}` / `${file::VAR}` reference string the host
   *  resolves to a number at connect time. */
  port?: number | string;
  user?: string;
  password?: string;
  database?: string;
  /** File-based engines (SQLite) — a path instead of host/port/user/password. */
  file?: string;
  url?: string;
  /** Env file this connection's `${VAR}` resolve from (e.g. ".env.staging"). */
  envFile?: string;
}

function prune(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    if (typeof v === "string" && v.trim() === "") continue;
    out[k] = v;
  }
  return out;
}

/** The config section a tool stores its settings in (named after the tool id).
 *  Tools absent here read project files directly (packages, cicd) and have no
 *  section. Used to make `tools` explicit and to drop a tool's config on removal. */
const TOOL_SECTION: Record<string, string> = { database: "database", containers: "containers", env: "env" };

/** Add the given tool ids to `tools`, creating the list when absent. Making tools
 *  explicit is intentional: tools are added one at a time, so the sidebar should
 *  show exactly what's enabled rather than defaulting to "show all". */
function ensureTools(doc: ReturnType<typeof parseDocument>, tools: string[]): void {
  const cur = doc.get("tools");
  const have: unknown =
    cur && typeof (cur as { toJSON?: () => unknown }).toJSON === "function"
      ? (cur as { toJSON: () => unknown }).toJSON()
      : null;
  if (!Array.isArray(have)) {
    doc.set("tools", tools);
    return;
  }
  for (const a of tools) if (!have.includes(a)) doc.addIn(["tools"], a);
}

/** Append a connection to `database.connections` (creating the path as needed) and
 *  enable the Database tool. Preserves existing content and comments via the YAML
 *  Document API. */
export function addConnection(yamlText: string, conn: ConnectionInput): string {
  const doc = parseDocument(yamlText.trim() ? yamlText : "");
  const node = prune(conn as Record<string, unknown>);
  const seq = doc.getIn(["database", "connections"]);
  if (isSeq(seq)) seq.add(node);
  else doc.setIn(["database", "connections"], [node]);
  ensureTools(doc, ["database"]);
  return doc.toString();
}

/** Set `containers.compose` and enable the Containers tool. */
export function addCompose(yamlText: string, relPath: string): string {
  const doc = parseDocument(yamlText.trim() ? yamlText : "");
  doc.setIn(["containers", "compose"], relPath);
  ensureTools(doc, ["containers"]);
  return doc.toString();
}

/** Enable a file-backed tool (Packages, CI/CD) — it reads project files directly
 *  (package.json, .github/workflows) so it has nothing to configure; "adding" it
 *  just gives it a slot in `tools` so it shows. */
export function enableArea(yamlText: string, toolId: string): string {
  const doc = parseDocument(yamlText.trim() ? yamlText : "");
  ensureTools(doc, [toolId]);
  return doc.toString();
}

export interface MigrationInput {
  tool?: string;
  dir?: string;
  table?: string;
}

/** Set `database.migrations` (tool / dir / table) and enable the Database tool —
 *  migration status is a facet of the database (a tab in its area). Empty fields
 *  are dropped. */
export function setMigrations(yamlText: string, mig: MigrationInput): string {
  const doc = parseDocument(yamlText.trim() ? yamlText : "");
  doc.setIn(["database", "migrations"], prune(mig as Record<string, unknown>));
  ensureTools(doc, ["database"]);
  return doc.toString();
}

/** Remove a tool: drop its id from `tools` and delete its config section (the
 *  database's connections, the containers' compose, …). File-backed tools
 *  (packages, cicd) have no section, so only the `tools` entry is removed. Leaves
 *  an explicit (possibly empty) `tools` list so the sidebar shows exactly what
 *  remains rather than falling back to "show all". */
export function removeTool(yamlText: string, toolId: string): string {
  const doc = parseDocument(yamlText.trim() ? yamlText : "");
  const cur = doc.get("tools");
  if (isSeq(cur)) {
    for (let i = cur.items.length - 1; i >= 0; i--) {
      const v = cur.items[i];
      const id =
        v && typeof (v as { toJSON?: () => unknown }).toJSON === "function"
          ? (v as { toJSON: () => unknown }).toJSON()
          : v;
      if (id === toolId) cur.delete(i);
    }
  }
  const section = TOOL_SECTION[toolId];
  if (section) doc.delete(section);
  return doc.toString();
}

/** Remove one connection (by name) from `database.connections`, preserving the
 *  rest and comments. If it was the last connection, the Database tool has nothing
 *  left to connect to, so the whole tool is removed (same as removeTool). */
export function removeConnection(yamlText: string, name: string): string {
  const doc = parseDocument(yamlText.trim() ? yamlText : "");
  const seq = doc.getIn(["database", "connections"]);
  if (!isSeq(seq)) return doc.toString();
  for (let i = seq.items.length - 1; i >= 0; i--) {
    const item = seq.items[i];
    const obj =
      item && typeof (item as { toJSON?: () => unknown }).toJSON === "function"
        ? (item as { toJSON: () => unknown }).toJSON()
        : null;
    const itemName = obj && typeof obj === "object" ? (obj as { name?: unknown }).name : undefined;
    if (itemName === name || (name === "" && itemName == null)) seq.delete(i);
  }
  if (seq.items.length === 0) return removeTool(doc.toString(), "database");
  return doc.toString();
}

/** Conventional migration directories → the tool and its default tracking table.
 *  The host checks these paths to pre-fill the migration config form (Detect). */
export const MIGRATION_PRESETS: ReadonlyArray<{ dir: string; tool: string; table: string }> = [
  { dir: "prisma/migrations", tool: "prisma", table: "_prisma_migrations" },
  { dir: "supabase/migrations", tool: "supabase", table: "supabase_migrations" },
  { dir: "db/migrate", tool: "rails", table: "schema_migrations" },
  { dir: "db/migrations", tool: "dbmate", table: "schema_migrations" },
  { dir: "drizzle", tool: "drizzle", table: "__drizzle_migrations" },
  { dir: "alembic/versions", tool: "alembic", table: "alembic_version" },
  { dir: "migrations", tool: "dbmate", table: "schema_migrations" },
];
