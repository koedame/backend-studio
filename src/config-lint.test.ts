import { test } from "node:test";
import assert from "node:assert/strict";
import { lintConfig } from "./config-lint.ts";

const find = (ps: ReturnType<typeof lintConfig>, key: string, path?: string) =>
  ps.find((p) => p.messageKey === `config.lint.${key}` && (path === undefined || p.path === path));

test("正常な最小構成のとき、エラーを出さないこと", () => {
  const ps = lintConfig({ tools: ["database"] });
  assert.equal(ps.filter((p) => p.severity === "error").length, 0);
});

test("マッピングでない（配列/文字列）とき、notObject エラーを出すこと", () => {
  assert.ok(find(lintConfig([]), "notObject"));
  assert.ok(find(lintConfig("x"), "notObject"));
});

test("未知のトップレベルキーのとき、unknownKey 警告を出すこと（タイポ検出）", () => {
  const p = find(lintConfig({ tool: ["database"] }), "unknownKey", "tool");
  assert.equal(p?.severity, "warning");
  assert.equal(p?.vars.key, "tool");
});

test("廃止された name / language / docker / migrations を書いたとき、unknownKey 警告を出すこと（仕様外）", () => {
  for (const key of ["name", "language", "docker", "migrations"]) {
    const p = find(lintConfig({ [key]: "x" } as Record<string, unknown>), "unknownKey", key);
    assert.equal(p?.severity, "warning", `${key} should warn`);
  }
});

test("tools に area id 以外（旧 tab id 含む）があるとき、toolUnknown エラーを出すこと", () => {
  for (const bad of ["databse", "erd", "migration", "docker"]) {
    const p = find(lintConfig({ tools: ["database", bad] }), "toolUnknown", "tools[1]");
    assert.equal(p?.severity, "error", `${bad} should be unknown`);
  }
});

test("tools が空配列のとき、toolsEmpty 警告を出すこと", () => {
  assert.equal(find(lintConfig({ tools: [] }), "toolsEmpty")?.severity, "warning");
});

test("tools が配列でないとき、型エラーを出すこと", () => {
  assert.ok(find(lintConfig({ tools: "database" }), "mustBeArray", "tools"));
});

test("接続名が重複するとき、connDuplicate エラーを出すこと", () => {
  const ps = lintConfig({
    database: {
      connections: [
        { name: "A", host: "h" },
        { name: "A", host: "h" },
      ],
    },
  });
  assert.equal(find(ps, "connDuplicate", "database.connections[1].name")?.severity, "error");
});

test("接続に url/host/ssh が無いとき、connNotLive 警告を出すこと", () => {
  assert.equal(
    find(lintConfig({ database: { connections: [{ name: "A", kind: "PostgreSQL" }] } }), "connNotLive")?.severity,
    "warning",
  );
});

test("接続に url/host/ssh のいずれかがあるとき、connNotLive を出さないこと", () => {
  assert.equal(
    find(lintConfig({ database: { connections: [{ name: "A", url: "postgres://..." }] } }), "connNotLive"),
    undefined,
  );
});

test("SQLite の接続が file を持つとき、host/url 無しでも connNotLive を出さないこと", () => {
  assert.equal(
    find(lintConfig({ database: { connections: [{ name: "A", kind: "SQLite", file: "./app.db" }] } }), "connNotLive"),
    undefined,
  );
});

test("接続の envFile が文字列のとき、エラーを出さないこと", () => {
  const ps = lintConfig({ database: { connections: [{ name: "A", url: "postgres://...", envFile: ".env.staging" }] } });
  assert.equal(ps.filter((p) => p.severity === "error").length, 0);
});

test("接続の envFile が文字列でないとき、型エラーを出すこと", () => {
  const ps = lintConfig({ database: { connections: [{ name: "A", url: "postgres://...", envFile: 42 }] } });
  assert.equal(find(ps, "mustBeString", "database.connections[0].envFile")?.severity, "error");
});

test("password がリテラル（${} でない）のとき、connHardcodedSecret 警告を出すこと", () => {
  const ps = lintConfig({ database: { connections: [{ name: "A", host: "h", password: "plaintext" }] } });
  assert.equal(find(ps, "connHardcodedSecret")?.severity, "warning");
  const ps2 = lintConfig({ database: { connections: [{ name: "A", host: "h", password: "${PGPASSWORD}" }] } });
  assert.equal(find(ps2, "connHardcodedSecret"), undefined);
});

test("password が file-scoped 参照（${.env::DB_PASSWORD}）のとき、connHardcodedSecret を出さないこと", () => {
  const ps = lintConfig({ database: { connections: [{ name: "A", host: "h", password: "${.env::DB_PASSWORD}" }] } });
  assert.equal(find(ps, "connHardcodedSecret"), undefined);
});

test("port が整数でないとき、型エラーを出すこと", () => {
  assert.ok(
    find(
      lintConfig({ database: { connections: [{ name: "A", host: "h", port: "5432" }] } }),
      "mustBeInteger",
      "database.connections[0].port",
    ),
  );
});

test("port が ${VAR} 参照文字列のとき、型エラーを出さないこと（host で数値に解決される）", () => {
  assert.equal(
    find(
      lintConfig({ database: { connections: [{ name: "A", host: "h", port: "${.env::PG_PORT}" }] } }),
      "mustBeInteger",
    ),
    undefined,
  );
});

test("複数接続で name 無しの接続があるとき、connNoName 警告を出すこと", () => {
  const ps = lintConfig({ database: { connections: [{ name: "A", host: "h" }, { host: "h2" }] } });
  assert.equal(find(ps, "connNoName", "database.connections[1]")?.severity, "warning");
});

test("containers.compose が文字列でないとき、型エラーを出すこと", () => {
  assert.ok(find(lintConfig({ containers: { compose: 1 } }), "mustBeString", "containers.compose"));
});

test("containers.project が文字列でないとき、型エラーを出すこと", () => {
  assert.ok(find(lintConfig({ containers: { project: [] } }), "mustBeString", "containers.project"));
});

test("database.migrations に dir が無いとき、migrationsDirRequired エラーを出すこと（database 配下に移動）", () => {
  const p = find(
    lintConfig({ database: { migrations: { tool: "dbmate" } } }),
    "migrationsDirRequired",
    "database.migrations.dir",
  );
  assert.equal(p?.severity, "error");
});

test("database.migrations が dir を持つとき、エラーを出さないこと", () => {
  const ps = lintConfig({ database: { migrations: { tool: "dbmate", dir: "db/migrations" } } });
  assert.equal(find(ps, "migrationsDirRequired"), undefined);
});

test("packages.roots に有効な相対パスを並べたとき、エラー・警告を出さないこと（明示アンカー）", () => {
  const ps = lintConfig({ packages: { roots: ["backend", "services/api"] } });
  assert.equal(ps.length, 0);
});

test("packages が未知キー扱いされないこと（roots 上書き用の正式セクション）", () => {
  assert.equal(find(lintConfig({ packages: { roots: ["backend"] } }), "unknownKey", "packages"), undefined);
});

test("packages.roots が配列でないとき、型エラーを出すこと", () => {
  assert.ok(find(lintConfig({ packages: { roots: "backend" } }), "mustBeArray", "packages.roots"));
});

test("packages.roots の要素が文字列でないとき、型エラーを出すこと", () => {
  assert.ok(find(lintConfig({ packages: { roots: ["ok", 3] } }), "mustBeString", "packages.roots[1]"));
});

test("packages.roots がプロジェクト外（絶対/..）を指すとき、packagesRootOutside 警告を出すこと（無視される）", () => {
  for (const bad of ["/etc", "../other"]) {
    const p = find(lintConfig({ packages: { roots: [bad] } }), "packagesRootOutside");
    assert.equal(p?.severity, "warning", `${bad} should warn`);
  }
});

test("packages が文字列のとき、型エラーを出すこと", () => {
  assert.ok(find(lintConfig({ packages: "backend" }), "mustBeObject", "packages"));
});

test("database.orm に既知の ORM を文字列/配列で指定したとき、エラー・警告を出さないこと", () => {
  assert.equal(find(lintConfig({ database: { orm: "activerecord" } }), "ormUnknown"), undefined);
  assert.equal(lintConfig({ database: { orm: ["drizzle", "prisma"] } }).length, 0);
});

test("database.orm が未知の ORM のとき、ormUnknown 警告を出すこと（無視される）", () => {
  const p = find(lintConfig({ database: { orm: "frobnicate" } }), "ormUnknown");
  assert.equal(p?.severity, "warning");
});

test("database.orm の要素が文字列でないとき、型エラーを出すこと", () => {
  assert.ok(find(lintConfig({ database: { orm: [3] } }), "mustBeString", "database.orm[0]"));
  assert.ok(find(lintConfig({ database: { orm: 3 } }), "mustBeString", "database.orm"));
});

test("packages.lockstep が boolean でないとき、mustBeBoolean エラーを出すこと", () => {
  const errs = lintConfig({ packages: { lockstep: "yes" } }).filter(
    (p) => p.messageKey === "config.lint.mustBeBoolean",
  );
  assert.equal(errs.length, 1);
  assert.equal(errs[0].path, "packages.lockstep");
});

test("packages.lockstep: true は警告・エラーを出さないこと", () => {
  assert.equal(lintConfig({ packages: { lockstep: true } }).length, 0);
});

// Spec: a connection that switches certificate verification off is flagged, a
// verifying one is silent, and a setting that cannot be understood is an error.

const conn = (extra: Record<string, unknown>) =>
  lintConfig({ database: { connections: [{ name: "prod", host: "db", ...extra }] } });

test("ssl: true のとき、警告・エラーを出さないこと（既定で検証する）", () => {
  assert.equal(conn({ ssl: true }).length, 0);
  assert.equal(conn({ ssl: "verify-full" }).length, 0);
});

test("ssl: require のとき、証明書を検証しない接続として sslNotVerified 警告を出すこと", () => {
  const p = find(conn({ ssl: "require" }), "sslNotVerified", "database.connections[0].ssl");
  assert.equal(p?.severity, "warning");
  assert.equal(p?.vars.name, "prod");
});

test("url に sslmode=no-verify があるとき、sslNotVerified 警告を出すこと", () => {
  const ps = lintConfig({ database: { connections: [{ name: "p", url: "postgres://h/db?sslmode=no-verify" }] } });
  assert.ok(find(ps, "sslNotVerified", "database.connections[0].url"));
});

test("url の sslmode が検証付き（require は pg で検証される）のとき、警告を出さないこと", () => {
  const ps = lintConfig({ database: { connections: [{ name: "p", url: "postgres://h/db?sslmode=require" }] } });
  assert.equal(find(ps, "sslNotVerified"), undefined);
});

test("ssl: false のとき、sslNotVerified は出さないこと（TLS 自体を使わない選択）", () => {
  assert.equal(find(conn({ ssl: false }), "sslNotVerified"), undefined);
});

test("ssl が未知の値のとき、sslInvalid エラーを出すこと（黙って TLS を切らない）", () => {
  const p = find(conn({ ssl: "yes" }), "sslInvalid", "database.connections[0].ssl");
  assert.equal(p?.severity, "error");
});

test("ssl: verify-ca で sslRootCert が無いとき、sslVerifyCaNeedsRoot エラーを出し、あれば出さないこと", () => {
  assert.equal(find(conn({ ssl: "verify-ca" }), "sslVerifyCaNeedsRoot")?.severity, "error");
  assert.equal(conn({ ssl: "verify-ca", sslRootCert: "certs/ca.pem" }).length, 0);
});

test("ssl と url の sslmode が両方あるとき、url が優先されると sslAndUrlMode 警告を出すこと", () => {
  const ps = lintConfig({
    database: { connections: [{ name: "p", url: "postgres://h/db?sslmode=verify-full", ssl: true }] },
  });
  assert.ok(find(ps, "sslAndUrlMode"));
});

test("sslRootCert が文字列でないとき、型エラーを出すこと", () => {
  assert.ok(find(conn({ ssl: true, sslRootCert: 3 }), "mustBeString", "database.connections[0].sslRootCert"));
});

test("ssh.hostKey が SHA256: 形式のフィンガープリントのとき、エラーを出さないこと", () => {
  const hostKey = "SHA256:PFzywKbn+g0KpxUuMJlHunnXsnFs9PZJTrXEPur6dYM";
  assert.equal(conn({ ssh: { host: "b", user: "u", hostKey } }).length, 0);
});

test("ssh.hostKey が公開鍵そのものや MD5 形式のとき、sshHostKeyFormat エラーを出すこと（一致しえない pin を防ぐ）", () => {
  for (const hostKey of ["ssh-ed25519 AAAAC3NzaC1lZDI1NTE5", "MD5:aa:bb", "SHA256:short"]) {
    const p = find(
      conn({ ssh: { host: "b", user: "u", hostKey } }),
      "sshHostKeyFormat",
      "database.connections[0].ssh.hostKey",
    );
    assert.equal(p?.severity, "error", hostKey);
  }
});
