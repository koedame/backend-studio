// A connection URL read the way `pg` reads it (pg-connection-string, then
// pg's ConnectionParameters). With `url:` set, pg takes host, port, user,
// database and TLS from the URL alone — the separate keys of the connection are
// not passed — and query parameters win over the authority (`?host=` over the
// host after `@`). The connection view and the default TLS mode are worked out
// from this, so what they show is where pg really connects and how.
// Pure (no pg, no fs); pg-url.test.ts checks it against the installed pg.

export interface PgUrl {
  /** "" when the URL names no host (pg then uses PGHOST, else localhost). */
  host: string;
  /** "" when the URL names no port. */
  port: string;
  user: string;
  database: string;
  params: URLSearchParams;
}

/** Undefined when pg could not parse the URL either. */
export function parsePgUrl(url: string): PgUrl | undefined {
  if (url.startsWith("/")) {
    // `/run/postgresql dbname`: a unix socket directory and a database.
    const [host, database = ""] = url.split(" ");
    return { host, port: "", user: "", database, params: new URLSearchParams() };
  }
  let str = url;
  if (/ |%[^a-f0-9]|%[a-f0-9][^a-f0-9]/i.test(str)) str = encodeURI(str).replace(/%25(\d\d)/g, "%$1");
  let u: URL;
  let dummyHost = false;
  try {
    try {
      u = new URL(str, "postgres://base");
    } catch {
      u = new URL(str.replace("@/", "@___DUMMY___/"), "postgres://base");
      dummyHost = true;
    }
    const params = u.searchParams;
    const user = params.get("user") || decodeURIComponent(u.username);
    if (u.protocol === "socket:") {
      return { host: decodeURI(u.pathname), port: "", user, database: params.get("db") ?? "", params };
    }
    const host = params.get("host") || decodeURIComponent(dummyHost ? "" : u.hostname);
    const port = params.get("port") || u.port;
    const path = u.pathname.slice(1);
    return { host, port, user, database: path ? decodeURI(path) : "", params };
  } catch {
    return undefined;
  }
}
