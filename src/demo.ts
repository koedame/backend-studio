import type { TableData, Schema, DbInfo, DbSetting, DbExtension, DbRole } from "./db";
import { matchesFilters, sortRows, type RowFilter, type RowSort } from "./row-filter.ts";

export function demoDbInfo(): DbInfo {
  return {
    descriptor: {
      kind: "PostgreSQL",
      host: "localhost",
      port: 5432,
      user: "postgres",
      database: "demo",
      ssl: false,
      sslMode: "disable",
      sslVerification: "none",
      ssh: false,
      sshHostKey: "",
      envFile: "",
    },
    serverVersion: "16.2 (demo)",
  };
}

export function demoDbSettings(): { settings: DbSetting[]; extensions: DbExtension[] } {
  const s = (name: string, value: string, unit: string, category: string, description: string): DbSetting => ({
    name,
    value,
    unit,
    category,
    description,
  });
  return {
    extensions: [
      {
        name: "pg_trgm",
        version: "1.6",
        description: "text similarity measurement and index searching based on trigrams",
      },
      { name: "plpgsql", version: "1.0", description: "PL/pgSQL procedural language" },
    ],
    settings: [
      s(
        "listen_addresses",
        "*",
        "",
        "Connections and Authentication / Connection Settings",
        "Sets the host name or IP address(es) to listen to.",
      ),
      s(
        "max_connections",
        "100",
        "",
        "Connections and Authentication / Connection Settings",
        "Sets the maximum number of concurrent connections.",
      ),
      s(
        "port",
        "5432",
        "",
        "Connections and Authentication / Connection Settings",
        "Sets the TCP port the server listens on.",
      ),
      s(
        "shared_buffers",
        "16384",
        "8kB",
        "Resource Usage / Memory",
        "Sets the number of shared memory buffers used by the server.",
      ),
      s(
        "work_mem",
        "4096",
        "kB",
        "Resource Usage / Memory",
        "Sets the maximum memory to be used for query workspaces.",
      ),
      s("wal_level", "replica", "", "Write-Ahead Log / Settings", "Sets the level of information written to the WAL."),
      s("max_wal_size", "1024", "MB", "Write-Ahead Log / Checkpoints", "Sets the WAL size that triggers a checkpoint."),
      s(
        "server_encoding",
        "UTF8",
        "",
        "Client Connection Defaults / Locale and Formatting",
        "Sets the server (database) character set encoding.",
      ),
      s(
        "timezone",
        "Etc/UTC",
        "",
        "Client Connection Defaults / Locale and Formatting",
        "Sets the time zone for displaying and interpreting time stamps.",
      ),
      s(
        "log_min_duration_statement",
        "-1",
        "ms",
        "Reporting and Logging / When to Log",
        "Sets the minimum execution time above which all statements will be logged.",
      ),
    ],
  };
}

export function demoDbUsers(): { users: DbRole[] } {
  const u = (name: string, o: Partial<DbRole> = {}): DbRole => ({
    name,
    superuser: false,
    canLogin: false,
    createDb: false,
    createRole: false,
    replication: false,
    connLimit: -1,
    validUntil: "",
    memberOf: [],
    ...o,
  });
  return {
    users: [
      u("postgres", { superuser: true, canLogin: true, createDb: true, createRole: true, replication: true }),
      u("app", { canLogin: true, memberOf: ["readwrite"] }),
      u("reporting", { canLogin: true, connLimit: 5, validUntil: "2027-01-01", memberOf: ["readonly"] }),
      u("readwrite"),
      u("readonly"),
    ],
  };
}

// Demo data returned for connections that aren't actually live, so opening the
// extension without a database still shows the Database screen working.

export const DEMO_TABLES = ["users", "orders", "products"];

/** Sample estimated row counts (orders is intentionally large to show that big
 *  tables get an approximate count, not a heavy COUNT(*)). */
export function demoTableCounts(): Record<string, number> {
  return { users: 1280, orders: 23400000, products: 320 };
}

const DATA: Record<string, Array<Record<string, unknown>>> = {
  users: [
    { id: 1, name: "Taro Tanaka", email: "tanaka@example.com", status: "active", created_at: "2024-12-15" },
    { id: 2, name: "Hanako Sato", email: "sato@example.com", status: "active", created_at: "2024-12-14" },
    { id: 3, name: "Ichiro Suzuki", email: "suzuki@example.com", status: "suspended", created_at: "2024-12-10" },
    { id: 4, name: "Misaki Yamada", email: "yamada@example.com", status: "active", created_at: "2024-11-28" },
    { id: 5, name: "Kenta Takahashi", email: "takahashi@example.com", status: "pending", created_at: "2024-11-20" },
  ],
  orders: [
    { id: 1001, user_id: 1, total: 4980, status: "paid", created_at: "2024-12-15" },
    { id: 1002, user_id: 2, total: 12800, status: "shipped", created_at: "2024-12-14" },
    { id: 1003, user_id: 4, total: 760, status: "pending", created_at: "2024-12-13" },
  ],
  products: [
    { id: 1, sku: "A-100", name: "Keyboard", price: 8900, stock: 42 },
    { id: 2, sku: "A-101", name: "Mouse", price: 3200, stock: 17 },
    { id: 3, sku: "B-200", name: "Monitor", price: 39800, stock: 5 },
  ],
};

/** Demo rows with the same paging/filter/sort semantics as the live path, so
 *  the sample connection exercises the toolbar and footer realistically. */
export function demoTableData(
  table: string,
  opts: { limit?: number; offset?: number; filters?: RowFilter[]; sort?: RowSort } = {},
): TableData {
  const limit = opts.limit ?? 100;
  const offset = opts.offset ?? 0;
  const all = DATA[table] ?? [];
  let shown = opts.filters?.length ? all.filter((r) => matchesFilters(r, opts.filters!)) : all;
  if (opts.sort) shown = sortRows(shown, opts.sort);
  const columns = all.length ? Object.keys(all[0]) : [];
  return {
    columns,
    rows: shown.slice(offset, offset + limit),
    hasMore: shown.length > offset + limit,
  };
}

export function demoSchema(): Schema {
  const col = (
    name: string,
    type: string,
    extra: Partial<
      Pick<Schema["tables"][number]["columns"][number], "pk" | "fk" | "nullable" | "comment" | "default">
    > = {},
  ) => ({ name, type, pk: false, fk: false, nullable: false, comment: "", default: "", ...extra });
  return {
    dialect: "postgres",
    tables: [
      {
        name: "users",
        columns: [
          col("id", "integer", { pk: true }),
          col("name", "text"),
          col("email", "text", { comment: "Unique login email" }),
          col("status", "text", { nullable: true }),
        ],
        indexes: [
          { name: "users_pkey", columns: "id", unique: true, primary: true },
          { name: "users_email_key", columns: "email", unique: true, primary: false },
        ],
      },
      {
        name: "orders",
        columns: [
          col("id", "integer", { pk: true }),
          col("user_id", "integer", { fk: true, comment: "Buyer" }),
          col("total", "integer"),
          col("status", "text", { nullable: true }),
        ],
        indexes: [
          { name: "orders_pkey", columns: "id", unique: true, primary: true },
          { name: "orders_user_id_idx", columns: "user_id", unique: false, primary: false },
        ],
      },
      {
        name: "products",
        columns: [col("id", "integer", { pk: true }), col("sku", "text"), col("name", "text"), col("price", "integer")],
        indexes: [{ name: "products_pkey", columns: "id", unique: true, primary: true }],
      },
    ],
    relations: [{ fromTable: "orders", fromColumn: "user_id", toTable: "users", toColumn: "id", cardinality: "1:N" }],
  };
}
