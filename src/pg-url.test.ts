import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePgUrl } from "./pg-url.ts";
import { urlSslMode } from "./ssl.ts";

// Spec: parsePgUrl and urlSslMode read a connection URL exactly as the installed
// pg does. The truth is pg's own ConnectionParameters, so a pg upgrade that reads
// URLs differently fails here instead of making the connection view wrong.

const require = createRequire(import.meta.url);
const ConnectionParameters = require("pg/lib/connection-parameters.js") as new (
  config: unknown,
) => { host: string; port: number; user: string; database: string | null; ssl: unknown };

// pg falls back to these when the URL leaves a part out; keep the run independent of them.
for (const k of ["PGHOST", "PGPORT", "PGUSER", "PGDATABASE", "PGSSLMODE"]) delete process.env[k];

const dir = mkdtempSync(join(tmpdir(), "bs-pg-url-"));
const pem = join(dir, "ca.pem");
writeFileSync(pem, "-----BEGIN CERTIFICATE-----\n-----END CERTIFICATE-----\n");

/** The option we pass next to the URL; pg keeps it only when the URL says nothing about TLS. */
const OURS = { ours: true };

/** What pg will check on the connection, from the ssl value it ended up with. */
function pgVerification(ssl: unknown): "ours" | "plain" | "none" | "chain" | "full" {
  if (ssl === OURS) return "ours";
  if (!ssl) return "plain";
  if (ssl === true || typeof ssl === "string") return "full"; // a string other than no-verify fails to connect
  const o = ssl as { rejectUnauthorized?: boolean; checkServerIdentity?: unknown };
  if (o.rejectUnauthorized === false) return "none";
  if (typeof o.checkServerIdentity === "function") return "chain";
  return "full";
}

function oursVerification(url: string): "ours" | "plain" | "none" | "chain" | "full" {
  const r = urlSslMode(url);
  if (!r) return "ours";
  return r.mode === "disable" ? "plain" : r.verification;
}

test("url の TLS のパラメータの組み合わせのとき、TLS の有無と検証の範囲を pg と同じに読むこと", () => {
  const sslmodes = [undefined, "", "disable", "prefer", "require", "verify-ca", "verify-full", "no-verify", "allow"];
  const ssls = [undefined, "true", "1", "0", "", "no-verify"];
  let checked = 0;
  for (const sslmode of sslmodes)
    for (const ssl of ssls)
      for (const root of [false, true])
        for (const compat of [false, true]) {
          const q = new URLSearchParams();
          if (sslmode !== undefined) q.set("sslmode", sslmode);
          if (ssl !== undefined) q.set("ssl", ssl);
          if (root) q.set("sslrootcert", pem);
          if (compat) q.set("uselibpqcompat", "true");
          const url = `postgres://u:p@db.example.com/shop${q.size ? `?${q}` : ""}`;
          let truth: ReturnType<typeof pgVerification>;
          try {
            truth = pgVerification(new ConnectionParameters({ connectionString: url, ssl: OURS }).ssl);
          } catch {
            continue; // pg refuses this URL outright (verify-ca without a CA in libpq mode)
          }
          assert.equal(oursVerification(url), truth, url);
          checked++;
        }
  assert.ok(checked > 200);
});

test("url に sslcert・sslkey だけがあるとき、pg と同じく検証付きの TLS と読むこと", () => {
  const url = `postgres://u:p@db.example.com/shop?sslcert=${pem}&sslkey=${pem}&ssl=0`;
  const truth = pgVerification(new ConnectionParameters({ connectionString: url, ssl: OURS }).ssl);
  assert.equal(truth, "full");
  assert.equal(oursVerification(url), truth);
});

test("url の書き方が違っても、接続先の host・port・user・database を pg と同じに読むこと", () => {
  const urls = [
    "postgres://app:pw@db.example.com:6543/shop",
    "postgres://app:pw@localhost:5432/shop?host=db.example.com",
    "postgres://app:pw@localhost/shop?host=10.0.0.5&port=7000",
    "postgres://app:pw@/shop?host=db.example.com",
    "postgres://app@[2001:db8::1]:5433/shop",
    "postgres://app:pw@db%2Eexample.com/shop",
    "postgres://app:pw@db.example.com/my shop",
    "postgres://app:pw@db.example.com/shop?user=other",
    "postgresql://app:pw@db.example.com/shop",
    "socket:/var/run/postgresql?db=shop&user=app",
    "/var/run/postgresql shop",
  ];
  for (const url of urls) {
    const p = parsePgUrl(url);
    assert.ok(p, url);
    const cp = new ConnectionParameters({ connectionString: url, user: "app" });
    assert.equal(p.host || "localhost", cp.host, `${url} host`);
    assert.equal(Number(p.port || 5432), cp.port, `${url} port`);
    assert.equal(p.user || "app", cp.user, `${url} user`);
    assert.equal(p.database, cp.database ?? "", `${url} database`);
  }
});
