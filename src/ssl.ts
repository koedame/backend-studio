// TLS policy of a database connection, named after PostgreSQL's `sslmode`.
// Pure (no pg, no fs) so the mapping unit-tests directly; db.ts turns the result
// into the options `pg` takes.
//
//   disable      no TLS
//   require      encrypted, certificate NOT verified (anyone in the path can read it)
//   verify-ca    certificate chain verified against sslRootCert, host name not checked
//   verify-full  chain and host name verified (the safe default)
//
// `ssl: true` in .backend.yml means verify-full — switching verification off has to
// be written out (`ssl: require`). With no `ssl` and no URL `sslmode`, a connection to
// a host across a network is verify-full too; plain text to such a host has to be
// written out (`ssl: false`).

import type { ConnectionOptions } from "node:tls";
import { parsePgUrl } from "./pg-url.ts";

export type SslMode = "disable" | "require" | "verify-ca" | "verify-full";

export const SSL_MODES: readonly SslMode[] = ["disable", "require", "verify-ca", "verify-full"];

/** What a connection's TLS setting actually checks, for display and lint. */
export type SslVerification = "none" | "chain" | "full";

export interface SslSettings {
  ssl?: unknown;
  url?: string;
  host?: unknown;
  ssh?: unknown;
}

/** The host a connection really connects to: the host pg reads from `url` when
 *  there is one (the connection then ignores `host`), else `host`. Undefined when
 *  there is none or it comes from `${VAR}` interpolation (not known here). */
export function connectionHost(c: { host?: unknown; url?: unknown }): string | undefined {
  if (typeof c.url === "string" && c.url !== "") {
    if (c.url.includes("${")) return undefined;
    return parsePgUrl(c.url)?.host || undefined;
  }
  if (typeof c.host === "string") return c.host.includes("${") ? undefined : c.host;
  return undefined;
}

/** A host reached over a network: not loopback, not a single-label name (a compose
 *  service such as `db`), not a Docker Desktop alias. Unknown → not remote. */
export function isRemoteHost(host: string | undefined): boolean {
  if (!host) return false;
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    h === "localhost" ||
    h === "::1" ||
    h === "host.docker.internal" ||
    /^127(\.\d+){3}$/.test(h) ||
    h.startsWith("/")
  )
    return false;
  return h.includes(".") || h.includes(":");
}

const isUnset = (value: unknown): boolean => value === undefined || value === null || value === "";

/** The mode of a connection that says nothing about TLS: verify-full to a remote
 *  host, none on this machine or inside a compose network. Behind an SSH tunnel the
 *  hop to the database is not across a network from the user's point of view, so it
 *  stays none, as before. */
export function unsetSslMode(conn: SslSettings): SslMode {
  return !conn.ssh && isRemoteHost(connectionHost(conn)) ? "verify-full" : "disable";
}

/** Read the value of `ssl` in .backend.yml: a boolean or a mode name. Anything else
 *  is `undefined` (lint reports it). */
export function parseSslSetting(value: unknown): SslMode | undefined {
  if (value === true) return "verify-full";
  if (value === false) return "disable";
  // A value that came through `${VAR}` interpolation is always a string.
  if (value === "true") return "verify-full";
  if (value === "false") return "disable";
  if (typeof value === "string" && (SSL_MODES as readonly string[]).includes(value)) return value as SslMode;
  return undefined;
}

/** The mode of the `ssl` key for connecting. An unset key falls back to
 *  `unsetSslMode`, but a value that is set and not understood throws: guessing
 *  "off" would silently drop TLS. */
export function requireSslMode(conn: SslSettings): SslMode {
  if (isUnset(conn.ssl)) return unsetSslMode(conn);
  const mode = parseSslSetting(conn.ssl);
  if (!mode) {
    throw new Error(
      `Invalid ssl value ${JSON.stringify(conn.ssl)} in .backend.yml. Use true (verify the certificate), verify-full, verify-ca, require (encrypt without verifying) or false.`,
    );
  }
  return mode;
}

/** The TLS handling a connection URL decides, as `pg` reads it — it applies this
 *  over any option we pass, so the effective mode has to come from the URL then.
 *  Undefined when the URL says nothing about TLS.
 *
 *  `sslmode` or any of `sslcert` / `sslkey` / `sslrootcert` replaces TLS with an
 *  options object (verified unless the mode turns it off); otherwise `ssl=`
 *  decides: `true` / `1` verify, `no-verify` does not, `0` or empty is plain text. */
export function urlSslMode(url: string | undefined): { mode: SslMode; verification: SslVerification } | undefined {
  if (!url) return undefined;
  const params = parsePgUrl(url)?.params;
  if (!params) return undefined;
  const none = { mode: "require", verification: "none" } as const;
  const full = { mode: "verify-full", verification: "full" } as const;
  const sslmode = params.get("sslmode") ?? "";
  if (sslmode || params.get("sslcert") || params.get("sslkey") || params.get("sslrootcert")) {
    const libpqCompat = params.get("uselibpqcompat") === "true";
    const hasRoot = Boolean(params.get("sslrootcert"));
    switch (sslmode) {
      case "disable":
        return { mode: "disable", verification: "none" };
      case "no-verify":
        return libpqCompat ? full : none;
      case "prefer":
        return libpqCompat ? none : full;
      case "require":
        if (!libpqCompat) return full;
        return hasRoot ? { mode: "verify-ca", verification: "chain" } : none;
      case "verify-ca":
        return libpqCompat ? { mode: "verify-ca", verification: "chain" } : full;
      default:
        return full;
    }
  }
  if (!params.has("ssl")) return undefined;
  switch (params.get("ssl")) {
    case "0":
    case "":
      return { mode: "disable", verification: "none" };
    case "no-verify":
      return none;
    default:
      // `true` / `1` verify. pg asks for TLS on any other value too, and then fails
      // to connect — it never falls back to plain text.
      return full;
  }
}

/** The mode a connection really uses: what the URL says about TLS when it says
 *  anything, else the `ssl` key, else the default for its host. */
export function effectiveSslMode(conn: SslSettings): SslMode {
  // Through an SSH tunnel pg is given the separate keys, not the URL.
  const fromUrl = conn.ssh ? undefined : urlSslMode(conn.url);
  return fromUrl?.mode ?? parseSslSetting(conn.ssl) ?? (isUnset(conn.ssl) ? unsetSslMode(conn) : "disable");
}

export function sslVerification(mode: SslMode): SslVerification {
  if (mode === "verify-full") return "full";
  if (mode === "verify-ca") return "chain";
  return "none";
}

/** Node TLS options for a mode, or `undefined` for no TLS. `ca` (PEM contents)
 *  replaces the default trust store, like libpq's `sslrootcert`. */
export function tlsOptions(mode: SslMode, ca?: string): ConnectionOptions | undefined {
  switch (mode) {
    case "disable":
      return undefined;
    case "require":
      // Deliberate, like libpq's sslmode=require: encrypt without verifying the
      // certificate. Only used when the user sets `ssl: require` explicitly; the
      // default for a remote host is verify-full.
      // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification
      return { rejectUnauthorized: false };
    case "verify-ca":
      if (!ca) {
        throw new Error(
          "ssl: verify-ca needs sslRootCert (the CA certificate file). Without it the check would accept any certificate a public CA signed, for any host — use ssl: verify-full, or add sslRootCert.",
        );
      }
      return { rejectUnauthorized: true, ca, checkServerIdentity: () => undefined };
    case "verify-full":
      return ca ? { rejectUnauthorized: true, ca } : { rejectUnauthorized: true };
  }
}

const TLS_ERRORS: Record<string, string> = {
  DEPTH_ZERO_SELF_SIGNED_CERT: "the server's certificate is self-signed",
  SELF_SIGNED_CERT_IN_CHAIN: "the certificate chain contains a self-signed certificate that is not trusted",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "the certificate was not signed by a CA this machine trusts",
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: "the CA that signed the certificate is not trusted on this machine",
  CERT_HAS_EXPIRED: "the server's certificate has expired",
  CERT_NOT_YET_VALID: "the server's certificate is not valid yet",
  ERR_TLS_CERT_ALTNAME_INVALID: "the certificate is not issued for the host name used to connect",
};

/** A connection error rewritten for the user when it is a certificate failure:
 *  what failed, why it matters, and the fix. Other errors pass through. */
export function explainTlsError(e: unknown): Error {
  const err = e instanceof Error ? e : new Error(String(e));
  if (err.message === "The server does not support SSL connections") {
    return new Error(
      "The database server does not support TLS, and a connection to a remote host is encrypted and verified unless ssl says otherwise. Enable TLS on the server, or set ssl: false in .backend.yml if plain text over this network is acceptable.",
      { cause: err },
    );
  }
  const code = (err as { code?: unknown }).code;
  const reason = typeof code === "string" ? TLS_ERRORS[code] : undefined;
  if (!reason) return err;
  return new Error(
    `The database connection was refused because ${reason} (${String(code)}). Backend Studio checks the server certificate so that the password and data cannot be read by someone in between. Set sslRootCert to the CA certificate that signed the server's certificate, or fix the certificate. Use ssl: require only if you accept that the connection is not protected against interception.`,
    { cause: err },
  );
}
