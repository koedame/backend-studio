import { test } from "node:test";
import assert from "node:assert/strict";
import { lintPublicEnv, type ClientPrefix } from "./env-lint.ts";

const NEXT: ClientPrefix[] = [{ framework: "next", prefix: "NEXT_PUBLIC_" }];

test("公開プレフィックス×シークレット様の名前のとき、reason=name で警告すること", () => {
  const w = lintPublicEnv([{ key: "NEXT_PUBLIC_API_SECRET", value: "x" }], NEXT);
  assert.equal(w.length, 1);
  assert.equal(w[0].reason, "name");
  assert.equal(w[0].framework, "next");
});

test("公開プレフィックス×プロバイダ発行のシークレット値のとき、reason=value で警告すること", () => {
  const cases = [
    "sk_live_abc123",
    "ghp_0123456789abcdefghij0123456789",
    "xoxb-1234-abcd",
    "AKIAIOSFODNN7EXAMPLE",
    "postgres://app:hunter2@db.example.com/app",
  ];
  for (const value of cases) {
    const w = lintPublicEnv([{ key: "NEXT_PUBLIC_THING", value }], NEXT);
    assert.equal(w.length, 1, value);
    assert.equal(w[0].reason, "value", value);
  }
});

test("GitHub の新形式 token（JWT 形: `.`・`-`・`_` を含む）のとき、reason=value で警告すること", () => {
  // Synthetic shapes only, assembled from pieces so no real-looking token sits in the source.
  const head = "eyJ" + "-_" + "hbGciOiJSUzI1NiJ9";
  const body = "eyJpc3MiOiJmYWtl" + "-" + "Zm9vYmFy" + "_" + "YmF6cXV4";
  const sig = "c2ln" + "-" + "bmF0dXJl" + "_" + "ZmFrZQ";
  const cases = [
    "ghs_" + head + "." + body + "." + sig,
    // the first 20 chars after the prefix are plain base64url; `-`/`_` only appear later
    "ghs_" + "eyJhbGciOiJSUzI1NiJ9" + "." + body + "." + sig,
    "ghu_" + head + "." + body + "." + sig,
  ];
  for (const value of cases) {
    const w = lintPublicEnv([{ key: "NEXT_PUBLIC_THING", value }], NEXT);
    assert.equal(w.length, 1, value);
    assert.equal(w[0].reason, "value", value);
  }
});

test("GitHub の旧形式 token と github_pat_ のとき、reason=value で警告すること", () => {
  const cases = [
    "ghs_" + "0123456789abcdefghij0123456789",
    "ghp_" + "0123456789abcdefghij0123456789",
    "github_pat_" + "11ABCDEFG0abcdefghij_0123456789",
  ];
  for (const value of cases) {
    const w = lintPublicEnv([{ key: "NEXT_PUBLIC_THING", value }], NEXT);
    assert.equal(w.length, 1, value);
    assert.equal(w[0].reason, "value", value);
  }
});

test("クライアント前提の値（pk_/AIza/anon JWT/パスワード無しURL）は警告しないこと", () => {
  const cases = [
    "pk_live_abc123", // Stripe publishable
    "AIzaSyA1234567890abcdefghijklmnopqrstu", // Google API key (client-restricted by design)
    "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.sig", // JWT (e.g. Supabase anon)
    "https://user@example.com/path",
    "https://api.example.com",
  ];
  for (const value of cases) {
    assert.equal(lintPublicEnv([{ key: "NEXT_PUBLIC_THING", value }], NEXT).length, 0, value);
  }
});

test("プレフィックスが無いシークレットは警告しないこと（サーバー専用は正しい置き場）", () => {
  assert.equal(lintPublicEnv([{ key: "API_SECRET", value: "sk_live_x" }], NEXT).length, 0);
});

test("フレームワーク未検出（prefixes 空）のとき、何も警告しないこと（推測しない）", () => {
  assert.equal(lintPublicEnv([{ key: "NEXT_PUBLIC_API_SECRET", value: "x" }], []).length, 0);
});

test("シークレット様でない公開変数（公開URL等）は警告しないこと", () => {
  const w = lintPublicEnv(
    [
      { key: "NEXT_PUBLIC_API_URL", value: "https://api.example.com" },
      { key: "NEXT_PUBLIC_GA_ID", value: "G-XXXX" },
    ],
    NEXT,
  );
  assert.equal(w.length, 0);
});

test("DSN / PUBLISHABLE / ANON を含む名前は警告しないこと（クライアント前提のキー）", () => {
  const w = lintPublicEnv(
    [
      { key: "NEXT_PUBLIC_SENTRY_DSN", value: "https://abc@o1.ingest.sentry.io/1" },
      { key: "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", value: "pk_live_x" },
      { key: "NEXT_PUBLIC_SUPABASE_ANON_KEY", value: "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.s" },
    ],
    NEXT,
  );
  assert.equal(w.length, 0);
});
