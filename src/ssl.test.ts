import { test } from "node:test";
import assert from "node:assert/strict";
import {
  effectiveSslMode,
  explainTlsError,
  parseSslSetting,
  requireSslMode,
  sslVerification,
  tlsOptions,
  urlSslMode,
} from "./ssl.ts";

// Spec: `ssl` in .backend.yml follows PostgreSQL's sslmode names. `true` verifies
// the certificate; switching verification off has to be written out as `require`.

test("ssl: true のとき、verify-full（証明書とホスト名を検証）として扱うこと", () => {
  assert.equal(parseSslSetting(true), "verify-full");
  assert.deepEqual(tlsOptions("verify-full"), { rejectUnauthorized: true });
});

test("ssl: false のとき、遠隔のホストでも TLS を使わないこと", () => {
  assert.equal(parseSslSetting(false), "disable");
  assert.equal(requireSslMode({ host: "db.example.com", ssl: false }), "disable");
  assert.equal(tlsOptions("disable"), undefined);
});

test("ssl が未設定で遠隔のホストのとき、verify-full で繋ぐこと", () => {
  for (const host of ["db.example.com", "203.0.113.5", "10.0.0.5", "2001:db8::1"])
    assert.equal(requireSslMode({ host }), "verify-full", host);
  assert.equal(requireSslMode({ url: "postgres://u@db.example.com/app" }), "verify-full");
  assert.equal(effectiveSslMode({ host: "db.example.com" }), "verify-full");
});

test("ssl が未設定で手元・compose のサービス名・ホスト不明のとき、TLS を使わないこと", () => {
  for (const host of ["localhost", "127.0.0.1", "::1", "db", "host.docker.internal", "${DB_HOST}"])
    assert.equal(requireSslMode({ host }), "disable", host);
  assert.equal(requireSslMode({}), "disable");
  assert.equal(effectiveSslMode({}), "disable");
});

test("ssl が未設定で 127. で始まる DNS 名のとき、手元ではないので verify-full で繋ぐこと", () => {
  for (const host of ["127.0.0.1.nip.io", "127.example.com"])
    assert.equal(requireSslMode({ host }), "verify-full", host);
  assert.equal(requireSslMode({ host: "127.1.2.3" }), "disable");
});

test("ssl が未設定で host と url が両方あるとき、接続に使われる url のホストで決めること", () => {
  assert.equal(requireSslMode({ host: "localhost", url: "postgres://u@db.example.com/app" }), "verify-full");
  assert.equal(requireSslMode({ host: "db.example.com", url: "postgres://u@localhost/app" }), "disable");
});

test("ssl が未設定で url のホストがクエリの host= にあるとき、その host で決めること", () => {
  assert.equal(requireSslMode({ url: "postgres:///app?host=db.example.com" }), "verify-full");
  assert.equal(requireSslMode({ url: "postgres:///app?host=/var/run/postgresql" }), "disable");
  assert.equal(requireSslMode({ url: "postgres://localhost/app?host=db.example.com" }), "verify-full");
});

test("ssl が未設定で ssh 経由のとき、遠隔のホスト名でも TLS を使わないこと", () => {
  assert.equal(requireSslMode({ host: "db.internal.example.com", ssh: { host: "bastion.example.com" } }), "disable");
});

test("url に sslmode があるとき、ホストが遠隔でも url の sslmode が実効値になること", () => {
  assert.equal(effectiveSslMode({ url: "postgres://u@db.example.com/app?sslmode=disable" }), "disable");
});

test("ssl: require のとき、暗号化するが証明書は検証しないこと（検証を切るのは明示したときだけ）", () => {
  assert.equal(parseSslSetting("require"), "require");
  assert.deepEqual(tlsOptions("require"), { rejectUnauthorized: false });
  assert.equal(sslVerification("require"), "none");
});

test("ssl: verify-ca のとき、CA で連鎖を検証しホスト名は確認しないこと", () => {
  const opts = tlsOptions("verify-ca", "PEM");
  assert.equal(opts?.rejectUnauthorized, true);
  assert.equal(opts?.ca, "PEM");
  assert.equal(opts?.checkServerIdentity?.("any", {} as never), undefined);
  assert.equal(sslVerification("verify-ca"), "chain");
});

test("ssl: verify-ca で CA が無いとき、公的 CA の証明書を何でも通してしまうため拒否すること", () => {
  assert.throws(() => tlsOptions("verify-ca"), /sslRootCert/);
});

test("sslRootCert があるとき、その CA だけを信頼すること（既定の信頼ストアを置き換える）", () => {
  assert.deepEqual(tlsOptions("verify-full", "PEM"), { rejectUnauthorized: true, ca: "PEM" });
});

test('${VAR} 経由で文字列 "true"・"false" が来たとき、真偽値と同じに扱うこと', () => {
  assert.equal(parseSslSetting("true"), "verify-full");
  assert.equal(parseSslSetting("false"), "disable");
});

test("ssl の値が未知のとき、TLS を黙って切らず接続前にエラーにすること（リグレッション防止）", () => {
  assert.equal(parseSslSetting("yes"), undefined);
  assert.throws(() => requireSslMode({ ssl: "yes" }), /Invalid ssl value/);
  assert.throws(() => requireSslMode({ ssl: "prefer" }), /Invalid ssl value/);
});

// Spec: a URL's own sslmode decides TLS inside `pg`, so the effective mode must be
// read from the URL, using the same semantics as the installed pg-connection-string.

test("url に sslmode が無いとき、url からは何も読まないこと", () => {
  assert.equal(urlSslMode("postgres://u:p@h/db"), undefined);
  assert.equal(urlSslMode(undefined), undefined);
});

test("url の sslmode が disable のとき、TLS 無しと読むこと", () => {
  assert.deepEqual(urlSslMode("postgres://h/db?sslmode=disable"), { mode: "disable", verification: "none" });
});

test("url の sslmode が require・prefer のとき（pg の既定）、検証付きと読むこと", () => {
  assert.equal(urlSslMode("postgres://h/db?sslmode=require")?.verification, "full");
  assert.equal(urlSslMode("postgres://h/db?sslmode=prefer")?.verification, "full");
});

test("url の sslmode が no-verify のとき、検証無しと読むこと", () => {
  assert.deepEqual(urlSslMode("postgres://h/db?sslmode=no-verify"), { mode: "require", verification: "none" });
});

test("url が uselibpqcompat=true で sslmode=require のとき、CA が無ければ検証無し・あれば連鎖のみと読むこと", () => {
  assert.equal(urlSslMode("postgres://h/db?sslmode=require&uselibpqcompat=true")?.verification, "none");
  assert.equal(
    urlSslMode("postgres://h/db?sslmode=require&uselibpqcompat=true&sslrootcert=/ca.pem")?.verification,
    "chain",
  );
});

test("url に sslmode と ssl キーが両方あるとき、url の sslmode が実効値になること", () => {
  assert.equal(effectiveSslMode({ url: "postgres://h/db?sslmode=no-verify", ssl: true }), "require");
  assert.equal(effectiveSslMode({ url: "postgres://h/db", ssl: true }), "verify-full");
  assert.equal(effectiveSslMode({}), "disable");
});

// Spec: a certificate failure is explained (what, why, fix); other errors pass through.

test("自己署名証明書のエラーのとき、何が起きたかと直し方を含む説明に書き換えること", () => {
  const raw = Object.assign(new Error("self-signed certificate"), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" });
  const e = explainTlsError(raw);
  assert.match(e.message, /self-signed/);
  assert.match(e.message, /sslRootCert/);
  assert.equal(e.cause, raw);
});

test("サーバーが TLS に対応していないとき、ssl: false で平文を明示する直し方を含む説明に書き換えること", () => {
  const raw = new Error("The server does not support SSL connections");
  const e = explainTlsError(raw);
  assert.match(e.message, /ssl: false/);
  assert.equal(e.cause, raw);
});

test("証明書以外のエラーのとき、そのまま返すこと", () => {
  const raw = Object.assign(new Error("password authentication failed"), { code: "28P01" });
  assert.equal(explainTlsError(raw), raw);
});
