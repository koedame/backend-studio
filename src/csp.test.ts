import { test } from "node:test";
import assert from "node:assert/strict";
import { webviewCsp, makeNonce } from "./csp.ts";

// Spec: the shipped webview cannot talk to the network or run unlisted scripts, so
// a compromised data source (a project file, a DB row, a docker log) cannot turn
// into a request to somewhere else.

const directives = (csp: string) => new Map(csp.split("; ").map((d) => [d.split(" ")[0], d.split(" ").slice(1)]));

test("本番のとき、既定で何も許可せず、通信（connect-src）を許可する指令が無いこと", () => {
  const d = directives(webviewCsp("vscode-webview://x", "n0nce", false));
  assert.deepEqual(d.get("default-src"), ["'none'"]);
  assert.equal(d.has("connect-src"), false);
});

test("スクリプトは nonce の付いたものだけを許可し、unsafe-inline・unsafe-eval を含まないこと", () => {
  const csp = webviewCsp("vscode-webview://x", "n0nce", false);
  assert.deepEqual(directives(csp).get("script-src"), ["'nonce-n0nce'"]);
  assert.doesNotMatch(csp.replace("style-src vscode-webview://x 'unsafe-inline'", ""), /unsafe-/);
});

test("開発ビルドのときだけ、react-grab 用の通信（connect-src）を足すこと", () => {
  assert.ok(directives(webviewCsp("vscode-webview://x", "n", true)).has("connect-src"));
});

test("nonce が毎回異なり、CSP の nonce に使える文字だけで、128 bit 以上であること", () => {
  const seen = new Set(Array.from({ length: 200 }, () => makeNonce()));
  assert.equal(seen.size, 200);
  for (const n of seen) {
    assert.match(n, /^[A-Za-z0-9+/]+=*$/);
    assert.ok(Buffer.from(n, "base64").length >= 16);
  }
});
