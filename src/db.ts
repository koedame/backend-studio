import { Client, type ClientConfig, type QueryResult } from "pg";
import { Client as SshClient, type ConnectConfig } from "ssh2";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import {
  effectiveSslMode,
  explainTlsError,
  requireSslMode,
  sslVerification,
  tlsOptions,
  type SslMode,
  type SslVerification,
} from "./ssl.ts";
import { parsePgUrl } from "./pg-url.ts";
import {
  FINGERPRINT_RE,
  lookupHostKeys,
  parseKnownHosts,
  serverHostKeyAlgorithms,
  verifyHostKey,
  type KnownHostsEntry,
} from "./ssh-hostkey.ts";
import { assertTrusted } from "./trust.ts";
import {
  dialectFromKind,
  soleUniqueColumns,
  type Column,
  type Relation,
  type Index,
  type Dialect,
  type Schema,
} from "./schema.ts";
import { buildRowsQuery, type RowFilter, type RowSort } from "./row-filter.ts";

// Re-exported so existing importers keep using `./db` for the schema model; the
// definitions now live in the pure `./schema` module (shared with ddl.ts).
export { dialectFromKind, soleUniqueColumns };
export type { Column, Relation, Index, Dialect, Schema };

/** SSH tunnel for reaching a DB that isn't directly accessible (e.g. a managed
 *  staging/production DB behind a bastion). */
export interface SshConfig {
  host: string;
  port?: number; // default 22
  user: string;
  password?: string;
  privateKey?: string; // PEM contents
  privateKeyFile?: string; // path read on the host
  passphrase?: string;
  /** Pinned host key fingerprint (`SHA256:…`, as `ssh-keygen -l` prints it). When
   *  absent the server's key must already be in `~/.ssh/known_hosts`. */
  hostKey?: string;
}

/** A PostgreSQL connection from .backend.yml (after env interpolation). */
export interface PgConnection {
  name?: string;
  kind?: string;
  url?: string;
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
  /** TLS: `true` / `verify-full` (certificate and host name checked), `verify-ca`
   *  (certificate checked against `sslRootCert`), `require` (encrypted but NOT
   *  verified), `false` / `disable`. A URL's own `sslmode` takes precedence. */
  ssl?: boolean | SslMode;
  /** CA certificate (PEM file) that signed the server's certificate. Absolute on
   *  the host by the time it reaches here. */
  sslRootCert?: string;
  ssh?: SshConfig;
  /** Project-relative env file this connection's `${VAR}` placeholders resolve
   *  from (e.g. ".env.staging"), layered over the base `.env`. Lets a staging /
   *  production connection read its own credentials when several env files exist.
   *  Absent → resolved from `.env` only. A filename, not a secret. */
  envFile?: string;
}

/** True when the connection carries enough info to actually connect. */
export function isLive(conn: PgConnection): boolean {
  return Boolean(conn.url || conn.host || conn.ssh);
}

/** Non-secret descriptor of a connection for the "connection info" view —
 *  host/port/user/database (parsed from url when needed), never the password. */
export interface ConnDescriptor {
  kind: string;
  host: string;
  port: number;
  user: string;
  database: string;
  /** TLS is on. */
  ssl: boolean;
  sslMode: SslMode;
  /** What the TLS setting checks: nothing, the certificate chain, or chain + host name. */
  sslVerification: SslVerification;
  ssh: boolean;
  /** How the SSH server's identity is checked: a fingerprint pinned in .backend.yml,
   *  or `~/.ssh/known_hosts`. "" when there is no SSH tunnel. */
  sshHostKey: "pinned" | "known_hosts" | "";
  /** The env file this connection resolves its variables from (e.g.
   *  ".env.staging"); "" when it uses the default `.env`. Shown so the user can
   *  see where the credentials come from. */
  envFile: string;
}
export function descriptorOf(conn: PgConnection): ConnDescriptor {
  const sslMode = effectiveSslMode(conn);
  let host = conn.host ?? "";
  let port = conn.port;
  let user = conn.user ?? "";
  let database = conn.database ?? "";
  // pg is handed only the url when there is one (see clientConfig), so the target
  // shown is the one it reads from the url — not the separate keys.
  const parsed = conn.url && !conn.ssh ? parsePgUrl(conn.url) : undefined;
  if (parsed) {
    host = parsed.host;
    port = parsed.port ? Number(parsed.port) : undefined;
    user = parsed.user;
    database = parsed.database;
  }
  return {
    kind: conn.kind ?? "PostgreSQL",
    host: host || (conn.ssh ? conn.ssh.host : ""),
    port: port ?? 5432,
    user,
    database,
    ssl: sslMode !== "disable",
    sslMode,
    sslVerification: sslVerification(sslMode),
    ssh: Boolean(conn.ssh),
    sshHostKey: conn.ssh ? (conn.ssh.hostKey ? "pinned" : "known_hosts") : "",
    envFile: conn.envFile ?? "",
  };
}

/** TLS options for a connection. A URL that carries its own `sslmode` overrides
 *  these inside `pg` (see urlSslMode), so the `ssl` key only matters without one. */
function sslOptions(conn: PgConnection) {
  const ca = conn.sslRootCert ? readFileSync(conn.sslRootCert, "utf8") : undefined;
  return tlsOptions(requireSslMode(conn), ca);
}

function clientConfig(conn: PgConnection): ClientConfig {
  const ssl = sslOptions(conn);
  if (conn.url) return { connectionString: conn.url, ssl };
  return {
    host: conn.host,
    port: conn.port,
    user: conn.user,
    password: conn.password,
    database: conn.database,
    ssl,
  };
}

/** The known_hosts files `ssh` consults: the user's, then the system-wide one. */
export function defaultKnownHostsFiles(): string[] {
  return [join(homedir(), ".ssh", "known_hosts"), "/etc/ssh/ssh_known_hosts"];
}

function readKnownHosts(files: string[]): KnownHostsEntry[] {
  const entries: KnownHostsEntry[] = [];
  for (const f of files) {
    try {
      entries.push(...parseKnownHosts(readFileSync(f, "utf8")));
    } catch {
      // A missing or unreadable file knows no hosts.
    }
  }
  return entries;
}

/** Open an SSH connection to `ssh.host`, refusing any server whose host key is not
 *  the pinned one / not in known_hosts. Rejects with the reason (unknown, changed
 *  or revoked key, with the fix) rather than ssh2's generic handshake error. */
export async function connectSsh(ssh: SshConfig, opts: { knownHostsFiles?: string[] } = {}): Promise<SshClient> {
  if (ssh.hostKey !== undefined && !FINGERPRINT_RE.test(ssh.hostKey)) {
    throw new Error(
      `Invalid ssh.hostKey ${JSON.stringify(ssh.hostKey)}: expected a fingerprint like SHA256:… as printed by ssh-keygen -lf <key file>.`,
    );
  }
  const port = ssh.port ?? 22;
  const privateKey = ssh.privateKey ?? (ssh.privateKeyFile ? readFileSync(ssh.privateKeyFile, "utf8") : undefined);
  const knownHosts = readKnownHosts(opts.knownHostsFiles ?? defaultKnownHostsFiles());
  // Only offer host key types we already know for this server, like OpenSSH, so a
  // server that prefers another type is not mistaken for one with a changed key.
  const known = lookupHostKeys(knownHosts, ssh.host, port).keys.map((k) => k.keyType);
  const algorithms = ssh.hostKey ? [] : serverHostKeyAlgorithms(known);
  const conn = new SshClient();
  let refusal: Error | undefined;
  await new Promise<void>((resolve, reject) => {
    conn
      .on("ready", () => resolve())
      .on("error", (err) => reject(refusal ?? err))
      .connect({
        host: ssh.host,
        port,
        username: ssh.user,
        password: ssh.password,
        privateKey,
        passphrase: ssh.passphrase,
        ...(algorithms.length
          ? { algorithms: { serverHostKey: algorithms as NonNullable<ConnectConfig["algorithms"]>["serverHostKey"] } }
          : {}),
        hostVerifier: (key: Buffer, callback: (valid: boolean) => void) => {
          const verdict = verifyHostKey({
            key,
            host: ssh.host,
            port,
            user: ssh.user,
            knownHosts,
            pinned: ssh.hostKey,
          });
          if (!verdict.ok) refusal = new Error(verdict.message);
          callback(verdict.ok);
        },
      });
  }).catch((e) => {
    conn.end();
    throw e;
  });
  return conn;
}

/** `pg` drives its stream like a `net.Socket` — it calls setNoDelay / setKeepAlive and
 *  connect(port, host), then waits for "connect". An ssh2 forwarded channel is
 *  already connected and has none of these, so give it no-op versions and announce
 *  "connect" once pg is listening. */
function asSocket(channel: Duplex): Duplex {
  const socket = channel as Duplex & {
    setNoDelay: () => Duplex;
    setKeepAlive: () => Duplex;
    connect: () => Duplex;
  };
  socket.setNoDelay = () => socket;
  socket.setKeepAlive = () => socket;
  socket.connect = () => {
    setImmediate(() => socket.emit("connect"));
    return socket;
  };
  return socket;
}

/** Open an SSH connection and forward to the DB target, yielding the tunnel
 *  stream to pass to pg as its socket. The SSH connection stays up for the call. */
async function withSshTunnel<T>(
  ssh: SshConfig,
  target: { host: string; port: number },
  use: (stream: Duplex) => Promise<T>,
): Promise<T> {
  const conn = await connectSsh(ssh);
  try {
    const stream = await new Promise<Duplex>((resolve, reject) => {
      conn.forwardOut("127.0.0.1", 0, target.host, target.port, (err, ch) => (err ? reject(err) : resolve(ch)));
    });
    return await use(stream);
  } finally {
    conn.end();
  }
}

/** One SQL statement Backend Studio executed against a connection, for the
 *  "SQL Log" tab. The full statement text is kept (never truncated); values are
 *  the bind parameters, stringified — they are shown so a logged query can be
 *  reproduced, which is acceptable because the log never leaves the extension
 *  host except into the local webview. */
export interface SqlLogEntry {
  /** ISO-8601 timestamp of when the statement finished. */
  at: string;
  /** Connection name from .backend.yml ("" when the connection is unnamed). */
  connection: string;
  sql: string;
  params: string[];
  ms: number;
  /** Rows returned/affected; 0 when the driver reports none. */
  rows: number;
  error?: string;
}

const SQL_LOG: SqlLogEntry[] = [];
const SQL_LOG_MAX = 300;

/** The recorded statements, newest first. Lives for the extension-host session
 *  (a ring buffer — oldest entries fall off past SQL_LOG_MAX). */
export function sqlLog(connection?: string): SqlLogEntry[] {
  const all = connection === undefined ? SQL_LOG : SQL_LOG.filter((e) => e.connection === connection);
  return [...all].reverse();
}

function recordSql(entry: SqlLogEntry): void {
  SQL_LOG.push(entry);
  if (SQL_LOG.length > SQL_LOG_MAX) SQL_LOG.splice(0, SQL_LOG.length - SQL_LOG_MAX);
}

/** Wrap client.query so every statement (introspection included) lands in the
 *  SQL log with its duration and row count. All our calls are promise-style
 *  `query(text, values?)`, which is what this wrapper preserves. */
function instrument(client: Client, connName: string): void {
  const orig = client.query.bind(client) as (
    text: unknown,
    values?: unknown[],
  ) => Promise<{ rowCount?: number | null }>;
  (client as unknown as { query: unknown }).query = async (text: unknown, values?: unknown[]) => {
    const sql = typeof text === "string" ? text : String((text as { text?: string })?.text ?? text);
    const params = Array.isArray(values) ? values.map((v) => String(v)) : [];
    const start = Date.now();
    try {
      const res = await orig(text, values);
      recordSql({
        at: new Date().toISOString(),
        connection: connName,
        sql,
        params,
        ms: Date.now() - start,
        rows: res?.rowCount ?? 0,
      });
      return res;
    } catch (e) {
      recordSql({
        at: new Date().toISOString(),
        connection: connName,
        sql,
        params,
        ms: Date.now() - start,
        rows: 0,
        error: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
  };
}

/** Backend Studio only reads, so every connection is opened read-only: the server
 *  itself then refuses any INSERT/UPDATE/DDL, not just the code paths we wrote.
 *  Sent through the instrumented client so the SQL Log shows it. */
async function readOnlySession(client: Client): Promise<void> {
  await client.query("SET default_transaction_read_only = on");
}

export async function withClient<T>(conn: PgConnection, fn: (c: Client) => Promise<T>): Promise<T> {
  assertTrusted();
  if (conn.ssh) {
    // The DB target as seen from the SSH host (defaults to localhost:5432 there).
    const target = { host: conn.host ?? "localhost", port: conn.port ?? 5432 };
    return withSshTunnel(conn.ssh, target, async (stream) => {
      const client = new Client({
        user: conn.user,
        password: conn.password,
        database: conn.database,
        ssl: sslOptions(conn),
        stream: () => asSocket(stream),
      });
      await client.connect().catch((e) => {
        throw explainTlsError(e);
      });
      instrument(client, conn.name ?? "");
      try {
        await readOnlySession(client);
        return await fn(client);
      } finally {
        await client.end();
      }
    });
  }
  const client = new Client(clientConfig(conn));
  await client.connect().catch((e) => {
    throw explainTlsError(e);
  });
  instrument(client, conn.name ?? "");
  try {
    await readOnlySession(client);
    return await fn(client);
  } finally {
    await client.end();
  }
}

const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/** Versions recorded in a migration tool's tracking table (e.g. dbmate's
 *  `schema_migrations.version`). `exists` distinguishes "the tracking table is
 *  there and empty" (nothing applied) from "the table is missing" (migrations
 *  not initialized) — so the UI doesn't claim everything is pending when a schema
 *  clearly exists. Identifiers are validated before quoting. */
export async function appliedMigrations(
  conn: PgConnection,
  table: string,
  versionColumn = "version",
): Promise<{ exists: boolean; versions: string[] }> {
  if (!IDENT_RE.test(table) || !IDENT_RE.test(versionColumn)) {
    throw new Error(`Invalid migration table/column identifier: ${table}.${versionColumn}`);
  }
  return withClient(conn, async (c) => {
    const reg = await c.query<{ t: string | null }>("select to_regclass($1) as t", [`public.${table}`]);
    if (!reg.rows[0]?.t) return { exists: false, versions: [] };
    const res = await c.query<{ v: string }>(`select "${versionColumn}"::text as v from "${table}"`);
    return { exists: true, versions: res.rows.map((r) => r.v) };
  });
}

/** Prisma's applied log lives in `_prisma_migrations`, which has no version column:
 *  each row records a `migration_name` (the migration's directory name) plus
 *  `finished_at` / `rolled_back_at`. A migration counts as applied when it finished
 *  and wasn't rolled back, so applied-ness is matched on `migration_name` for those
 *  rows (the column names are fixed by prisma = literals; only `table` is validated).
 *  `exists` distinguishes an empty log from a missing table. */
export async function prismaApplied(conn: PgConnection, table: string): Promise<{ exists: boolean; names: string[] }> {
  if (!IDENT_RE.test(table)) throw new Error(`Invalid migration table identifier: ${table}`);
  return withClient(conn, async (c) => {
    const reg = await c.query<{ t: string | null }>("select to_regclass($1) as t", [`public.${table}`]);
    if (!reg.rows[0]?.t) return { exists: false, names: [] };
    const res = await c.query<{ v: string }>(
      `select migration_name as v from "${table}" where finished_at is not null and rolled_back_at is null`,
    );
    return { exists: true, names: res.rows.map((r) => r.v) };
  });
}

/** Drizzle's applied log lives in `drizzle.__drizzle_migrations` (schema and table
 *  fixed by the tool, so the identifiers are literals — no injection surface) and
 *  has no version column: each row is { hash, created_at }, created_at being the
 *  journal `when`. Applied-ness is matched on created_at, which the caller reconciles
 *  against the journal. `exists` distinguishes an empty log from a missing table. */
export async function drizzleApplied(conn: PgConnection): Promise<{ exists: boolean; createdAt: string[] }> {
  return withClient(conn, async (c) => {
    const reg = await c.query<{ t: string | null }>("select to_regclass('drizzle.__drizzle_migrations') as t");
    if (!reg.rows[0]?.t) return { exists: false, createdAt: [] };
    const res = await c.query<{ v: string }>("select created_at::text as v from drizzle.__drizzle_migrations");
    return { exists: true, createdAt: res.rows.map((r) => r.v) };
  });
}

export async function listTables(conn: PgConnection): Promise<string[]> {
  return withClient(conn, async (c) => {
    const res = await c.query<{ table_name: string }>(
      `select table_name from information_schema.tables
       where table_schema = 'public' and table_type = 'BASE TABLE'
       order by table_name`,
    );
    return res.rows.map((r) => r.table_name);
  });
}

/** Estimated row counts per public table, read from the planner statistics
 *  (`pg_class.reltuples`). This is instant and never scans the heap, so it stays
 *  cheap even on a 100M-row table — unlike `COUNT(*)`. Never-analyzed tables
 *  report a negative reltuples and are omitted (shown as unknown, not a fake 0). */
export async function tableRowCounts(conn: PgConnection): Promise<Record<string, number>> {
  return withClient(conn, async (c) => {
    const res = await c.query<{ name: string; est: string }>(
      `select c.relname as name, c.reltuples::bigint as est
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'p')`,
    );
    const out: Record<string, number> = {};
    for (const r of res.rows) {
      const est = Number(r.est);
      if (Number.isFinite(est) && est >= 0) out[r.name] = est;
    }
    return out;
  });
}

export interface TableData {
  columns: string[];
  rows: Array<Record<string, unknown>>;
  /** True when another page exists past this one (detected by fetching one
   *  row beyond the page size — no COUNT(*) involved). */
  hasMore: boolean;
}

/** Quote a SQL identifier for interpolation by doubling embedded double-quotes.
 *  This is a backstop: the primary injection defense is validating the name
 *  against the live catalog (information_schema) before it's ever quoted. */
export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** Fetch one page of `table` with optional filters and sort. The table name,
 *  every filter column and the sort column are validated against the catalog
 *  before being quoted, so none can be used for SQL injection; filter values
 *  travel as bind parameters. Fetches limit+1 rows to report `hasMore` without
 *  a COUNT(*). */
export async function fetchRows(
  conn: PgConnection,
  table: string,
  opts: { limit?: number; offset?: number; filters?: RowFilter[]; sort?: RowSort } = {},
): Promise<TableData> {
  const limit = opts.limit ?? 100;
  const offset = opts.offset ?? 0;
  const filters = opts.filters ?? [];
  return withClient(conn, async (c) => {
    const cols = await c.query<{ column_name: string; udt_name: string }>(
      `select column_name, udt_name from information_schema.columns
       where table_schema = 'public' and table_name = $1
       order by ordinal_position`,
      [table],
    );
    if (cols.rowCount === 0) throw new Error(`Unknown table: ${table}`);
    const known = new Set(cols.rows.map((r) => r.column_name));
    const uuidCols = new Set(cols.rows.filter((r) => r.udt_name === "uuid").map((r) => r.column_name));
    for (const f of filters) {
      if (!known.has(f.column)) throw new Error(`Unknown column: ${table}.${f.column}`);
    }
    if (opts.sort && !known.has(opts.sort.column)) {
      throw new Error(`Unknown column: ${table}.${opts.sort.column}`);
    }

    const q = buildRowsQuery(table, filters, limit, offset, opts.sort, uuidCols);
    let res: QueryResult;
    try {
      res = await c.query(q.text, q.values);
    } catch (e) {
      // A filter value that can't be cast to the column's type (e.g. a malformed
      // uuid or "abc" against an integer column) raises a data exception
      // (SQLSTATE class 22). No row could ever match such a value, so this is a
      // "no results" outcome, not an error. Everything else still propagates.
      if (filters.length > 0 && String((e as { code?: unknown }).code ?? "").startsWith("22")) {
        return { columns: cols.rows.map((r) => r.column_name), rows: [], hasMore: false };
      }
      throw e;
    }
    const rows = res.rows as Array<Record<string, unknown>>;
    return {
      columns: res.fields.map((f) => f.name),
      rows: rows.slice(0, limit),
      hasMore: rows.length > limit,
    };
  });
}

/** Connection descriptor + live server version, for the "Connection" tab. */
export interface DbInfo {
  descriptor: ConnDescriptor;
  serverVersion: string;
}

export async function dbInfo(conn: PgConnection): Promise<DbInfo> {
  return withClient(conn, async (c) => {
    const ver = await c.query<{ server_version: string }>("show server_version");
    return {
      descriptor: descriptorOf(conn),
      serverVersion: ver.rows[0]?.server_version ?? "",
    };
  });
}

/** One server configuration parameter (a row of pg_settings), for the
 *  "Settings" tab. `unit` is "" when the value is unitless; `category` groups
 *  related parameters; `description` is the short human summary. */
export interface DbSetting {
  name: string;
  value: string;
  unit: string;
  category: string;
  description: string;
}

/** One installed extension (pg_extension). Extensions are per-database
 *  objects; the Settings tab shows them alongside server parameters. */
export interface DbExtension {
  name: string;
  version: string;
  description: string;
}

/** Every server configuration parameter, so the Settings tab can show the full
 *  picture (not a hand-picked few). The webview groups by category and searches.
 *  Installed extensions ride along; pg_extension is a pg_catalog table readable
 *  by any role, so this works on least-privilege connections too. */
export async function dbSettings(conn: PgConnection): Promise<{ settings: DbSetting[]; extensions: DbExtension[] }> {
  return withClient(conn, async (c) => {
    const res = await c.query<{
      name: string;
      setting: string;
      unit: string | null;
      category: string | null;
      short_desc: string | null;
    }>(`select name, setting, unit, category, short_desc from pg_settings order by category, name`);
    const ext = await c.query<{ extname: string; extversion: string; comment: string | null }>(
      `select e.extname, e.extversion, obj_description(e.oid, 'pg_extension') as comment
       from pg_extension e order by e.extname`,
    );
    return {
      settings: res.rows.map((r) => ({
        name: r.name,
        value: r.setting,
        unit: r.unit ?? "",
        category: r.category ?? "",
        description: r.short_desc ?? "",
      })),
      extensions: ext.rows.map((r) => ({
        name: r.extname,
        version: r.extversion,
        description: r.comment ?? "",
      })),
    };
  });
}

/** A database role/user, for the "Users" tab. `connLimit` is -1 for unlimited;
 *  `validUntil` is "" when the password never expires; `memberOf` lists the group
 *  roles this role belongs to. Only non-secret attributes (never the password). */
export interface DbRole {
  name: string;
  superuser: boolean;
  canLogin: boolean;
  createDb: boolean;
  createRole: boolean;
  replication: boolean;
  connLimit: number;
  validUntil: string;
  memberOf: string[];
}

/** All roles (the `\du` view): login users first, then group/system roles. Reads
 *  pg_roles, which is world-readable and omits the password. */
export async function dbUsers(conn: PgConnection): Promise<{ users: DbRole[] }> {
  return withClient(conn, async (c) => {
    const res = await c.query<{
      rolname: string;
      rolsuper: boolean;
      rolcanlogin: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      rolreplication: boolean;
      rolconnlimit: number;
      validuntil: string | null;
      memberof: string[] | null;
    }>(
      `select r.rolname, r.rolsuper, r.rolcanlogin, r.rolcreatedb, r.rolcreaterole,
              r.rolreplication, r.rolconnlimit,
              to_char(r.rolvaliduntil, 'YYYY-MM-DD') as validuntil,
              coalesce(array_agg(m.rolname::text) filter (where m.rolname is not null), array[]::text[]) as memberof
         from pg_roles r
         left join pg_auth_members am on am.member = r.oid
         left join pg_roles m on m.oid = am.roleid
        group by r.oid, r.rolname, r.rolsuper, r.rolcanlogin, r.rolcreatedb,
                 r.rolcreaterole, r.rolreplication, r.rolconnlimit, r.rolvaliduntil
        order by r.rolcanlogin desc, r.rolname`,
    );
    return {
      users: res.rows.map((r) => ({
        name: r.rolname,
        superuser: r.rolsuper,
        canLogin: r.rolcanlogin,
        createDb: r.rolcreatedb,
        createRole: r.rolcreaterole,
        replication: r.rolreplication,
        connLimit: r.rolconnlimit,
        validUntil: r.validuntil ?? "",
        memberOf: r.memberof ?? [],
      })),
    };
  });
}

/** Names of the public views and materialized views. `schema()` reads columns from
 *  information_schema.columns, which lists view columns too — but a view's columns
 *  are all reported nullable, so schema-drift must drop views from the live side to
 *  avoid false nullable-mismatches. Read from pg_catalog (relkind v/m), which any
 *  role that can see the schema may read — so a least-privilege connection still
 *  gets the full set (information_schema.views would be privilege-filtered). */
export async function viewNames(conn: PgConnection): Promise<Set<string>> {
  return withClient(conn, async (c) => {
    const res = await c.query<{ relname: string }>(
      `select c.relname from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('v', 'm')`,
    );
    return new Set(res.rows.map((r) => r.relname));
  });
}

/** Read the public schema for the ERD: tables with columns (PK/FK, nullability
 *  and comments) and foreign-key relations with cardinality. */
export async function schema(conn: PgConnection): Promise<Schema> {
  return withClient(conn, async (c) => {
    const cols = await c.query<{
      table_name: string;
      column_name: string;
      data_type: string;
      udt_name: string;
      is_nullable: string;
      column_default: string | null;
      comment: string | null;
    }>(
      `select c.table_name, c.column_name, c.data_type, c.udt_name, c.is_nullable, c.column_default,
              col_description(format('%I.%I', c.table_schema, c.table_name)::regclass::oid, c.ordinal_position) as comment
       from information_schema.columns c
       where c.table_schema = 'public'
       order by c.table_name, c.ordinal_position`,
    );
    // Named enum types and their labels (pg_catalog — readable by any role, like
    // the constraint queries below). A column whose data_type is "USER-DEFINED"
    // is resolved to its enum name + allowed values, so the ERD can show
    // "member_role" with its labels instead of the opaque "USER-DEFINED". Skipped
    // when no column needs it — queries on one client run serially, so an
    // unconditional query adds a full round-trip (noticeable over an SSH tunnel)
    // to every enum-free schema load.
    const enumVals = new Map<string, string[]>();
    if (cols.rows.some((r) => r.data_type === "USER-DEFINED")) {
      const enumRows = await c.query<{ typname: string; enumlabel: string }>(
        `select t.typname, e.enumlabel
         from pg_type t
         join pg_enum e on e.enumtypid = t.oid
         join pg_namespace n on n.oid = t.typnamespace
         where n.nspname = 'public'
         order by t.typname, e.enumsortorder`,
      );
      for (const r of enumRows.rows) enumVals.set(r.typname, [...(enumVals.get(r.typname) ?? []), r.enumlabel]);
    }
    // Constraints come from pg_catalog, NOT information_schema. The
    // information_schema constraint views are privilege-filtered — in particular
    // referential_constraints only exposes FKs on tables the *current role owns*,
    // so a least-privilege app role (e.g. a staging connection that isn't the
    // table owner) sees zero foreign keys and the ERD draws no relation lines even
    // though the FKs exist. pg_catalog is visible to any role that can see the
    // schema, so the same FKs show regardless of who owns the tables. conkey is
    // the array of referencing column attnums (paired with confkey by ordinality
    // for composite keys); the action chars map to the SQL-standard words the ERD
    // expects (c=CASCADE, n=SET NULL, d=SET DEFAULT, r=RESTRICT, a=NO ACTION).
    const keys = await c.query<{ table_name: string; column_name: string; kind: string; constraint_name: string }>(
      `select case con.contype when 'p' then 'PRIMARY KEY' when 'f' then 'FOREIGN KEY' when 'u' then 'UNIQUE' end as kind,
              con.conname as constraint_name, cl.relname as table_name, att.attname as column_name
       from pg_constraint con
       join pg_class cl on cl.oid = con.conrelid
       join pg_namespace ns on ns.oid = cl.relnamespace
       join unnest(con.conkey) with ordinality as k(attnum, ord) on true
       join pg_attribute att on att.attrelid = con.conrelid and att.attnum = k.attnum
       where ns.nspname = 'public' and con.contype in ('p', 'f', 'u') and cl.relkind in ('r', 'p')
       order by cl.relname, con.conname, k.ord`,
    );
    const fkRows = await c.query<{
      from_table: string;
      from_col: string;
      to_table: string;
      to_col: string;
      on_delete: string | null;
      on_update: string | null;
    }>(
      `select src.relname as from_table, fa.attname as from_col,
              tgt.relname as to_table, ta.attname as to_col,
              case con.confdeltype when 'c' then 'CASCADE' when 'n' then 'SET NULL' when 'd' then 'SET DEFAULT' when 'r' then 'RESTRICT' when 'a' then 'NO ACTION' end as on_delete,
              case con.confupdtype when 'c' then 'CASCADE' when 'n' then 'SET NULL' when 'd' then 'SET DEFAULT' when 'r' then 'RESTRICT' when 'a' then 'NO ACTION' end as on_update
       from pg_constraint con
       join pg_class src on src.oid = con.conrelid
       join pg_namespace ns on ns.oid = src.relnamespace
       join pg_class tgt on tgt.oid = con.confrelid
       join unnest(con.conkey)  with ordinality as fk(attnum, ord) on true
       join unnest(con.confkey) with ordinality as rk(attnum, ord) on fk.ord = rk.ord
       join pg_attribute fa on fa.attrelid = con.conrelid  and fa.attnum = fk.attnum
       join pg_attribute ta on ta.attrelid = con.confrelid and ta.attnum = rk.attnum
       where con.contype = 'f' and ns.nspname = 'public'
       order by src.relname, con.conname, fk.ord`,
    );

    const idxRows = await c.query<{
      table_name: string;
      index_name: string;
      is_unique: boolean;
      is_primary: boolean;
      is_partial: boolean;
      columns: string;
      idx_scan: string | null;
    }>(
      // indpred is non-null for a partial index (it has a WHERE predicate). Such an
      // index only covers the matching rows, so it does NOT satisfy a foreign key
      // for cascade/JOIN purposes — surfaced as `partial` so fk-no-index can ignore it.
      // s.idx_scan is how many times the index has served a scan since the stats
      // were last reset (null if the stats collector has no row yet) — feeds the
      // unused-index lint. pg_stat_user_indexes is readable without table ownership,
      // so this stays within a minimal-privilege connection.
      `select t.relname as table_name, i.relname as index_name,
              ix.indisunique as is_unique, ix.indisprimary as is_primary,
              ix.indpred is not null as is_partial, s.idx_scan as idx_scan,
              string_agg(a.attname, ', ' order by k.n) as columns
       from pg_class t
       join pg_namespace ns on ns.oid = t.relnamespace
       join pg_index ix on ix.indrelid = t.oid
       join pg_class i on i.oid = ix.indexrelid
       left join pg_stat_user_indexes s on s.indexrelid = i.oid
       join unnest(ix.indkey) with ordinality k(attnum, n) on true
       join pg_attribute a on a.attrelid = t.oid and a.attnum = k.attnum
       where ns.nspname = 'public' and t.relkind = 'r'
       group by t.relname, i.relname, ix.indisunique, ix.indisprimary, ix.indpred, s.idx_scan
       order by t.relname, i.relname`,
    );

    const setOf = (kind: string) =>
      new Set(keys.rows.filter((k) => k.kind === kind).map((k) => `${k.table_name}.${k.column_name}`));
    const pk = setOf("PRIMARY KEY");
    const fk = setOf("FOREIGN KEY");
    // Sole-column PK/UNIQUE only — a column that's merely part of a composite
    // PK/UNIQUE isn't unique by itself (so its FK is 1:N, not 1:1).
    const soleUnique = soleUniqueColumns(keys.rows);

    const byTable = new Map<string, Column[]>();
    for (const row of cols.rows) {
      const key = `${row.table_name}.${row.column_name}`;
      const list = byTable.get(row.table_name) ?? [];
      const vals = row.data_type === "USER-DEFINED" ? enumVals.get(row.udt_name) : undefined;
      list.push({
        name: row.column_name,
        type: vals ? row.udt_name : row.data_type,
        pk: pk.has(key),
        fk: fk.has(key),
        nullable: row.is_nullable === "YES",
        comment: row.comment ?? "",
        default: row.column_default ?? "",
        ...(vals ? { enumValues: vals } : {}),
      });
      byTable.set(row.table_name, list);
    }

    const idxByTable = new Map<string, Index[]>();
    for (const r of idxRows.rows) {
      const list = idxByTable.get(r.table_name) ?? [];
      list.push({
        name: r.index_name,
        columns: r.columns,
        unique: r.is_unique,
        primary: r.is_primary,
        partial: r.is_partial,
        ...(r.idx_scan == null ? {} : { scans: Number(r.idx_scan) }),
      });
      idxByTable.set(r.table_name, list);
    }

    // How many times each table has been read (seq + index scans) since stats
    // were last reset. The unused-index lint gates on this: idx_scan = 0 only
    // means "unused" once the table has actually been queried — on a brand-new or
    // pre-launch DB every index reads 0, which is not evidence of anything.
    const statRows = await c.query<{ table_name: string; reads: string }>(
      `select relname as table_name, coalesce(seq_scan, 0) + coalesce(idx_scan, 0) as reads
       from pg_stat_user_tables where schemaname = 'public'`,
    );
    const readsByTable = new Map(statRows.rows.map((r) => [r.table_name, Number(r.reads)]));

    return {
      dialect: dialectFromKind(conn.kind),
      tables: [...byTable.entries()].map(([name, columns]) => ({
        name,
        columns,
        indexes: idxByTable.get(name) ?? [],
        reads: readsByTable.get(name) ?? 0,
      })),
      // pg_catalog lists every FK in the schema, including ones whose endpoint
      // table the role can't read (so it isn't in the column query above). Drop
      // those so we never draw an edge to an entity the ERD didn't render.
      relations: fkRows.rows
        .filter((r) => byTable.has(r.from_table) && byTable.has(r.to_table))
        .map((r) => ({
          fromTable: r.from_table,
          fromColumn: r.from_col,
          toTable: r.to_table,
          toColumn: r.to_col,
          cardinality: soleUnique.has(`${r.from_table}.${r.from_col}`) ? ("1:1" as const) : ("1:N" as const),
          onDelete: r.on_delete ?? undefined,
          onUpdate: r.on_update ?? undefined,
        })),
    };
  });
}
