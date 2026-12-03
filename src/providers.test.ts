import { test } from "node:test";
import assert from "node:assert/strict";
import { detectProvider } from "./providers.ts";

// Spec: identifying the hosting provider from a connection's host/url.

test("代表的なマネージドホスト名から provider を判定すること", () => {
  assert.equal(detectProvider("ep-cool-darkness-123.us-east-2.aws.neon.tech"), "neon");
  assert.equal(detectProvider("aws.connect.psdb.cloud"), "planetscale");
  assert.equal(detectProvider("db.abcdefgh.supabase.co"), "supabase");
  assert.equal(detectProvider("mydb.123456.us-east-1.rds.amazonaws.com"), "aws");
  assert.equal(detectProvider("free-tier.gcp.cockroachlabs.cloud"), "cockroach");
  assert.equal(detectProvider("myserver.postgres.database.azure.com"), "azure");
});

test("url からも判定すること（host が無いケース）", () => {
  assert.equal(detectProvider(undefined, "postgres://u:p@ep-x.neon.tech/db"), "neon");
});

test("ローカル/Docker サービスなど該当しないホストは undefined にすること", () => {
  assert.equal(detectProvider("localhost"), undefined);
  assert.equal(detectProvider("db"), undefined); // compose service name
  assert.equal(detectProvider("127.0.0.1"), undefined);
  assert.equal(detectProvider(""), undefined);
  assert.equal(detectProvider(undefined, undefined), undefined);
});

test("${VAR:-default} のデフォルト値で判定し、デフォルト無し ${VAR} は判定しないこと", () => {
  assert.equal(detectProvider("${DB_HOST:-ep-x.neon.tech}"), "neon");
  assert.equal(detectProvider("${DB_HOST}"), undefined);
});
