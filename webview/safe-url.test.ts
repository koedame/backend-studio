import { test } from "node:test";
import assert from "node:assert/strict";
import { httpUrl } from "./safe-url.ts";

// Spec: only http(s) URLs may become a link target, whatever the data source says.

test("http・https の絶対 URL のとき、そのまま返すこと", () => {
  assert.equal(httpUrl("https://osv.dev/vulnerability/GHSA-xxxx"), "https://osv.dev/vulnerability/GHSA-xxxx");
  assert.equal(httpUrl("http://example.com/a?b=1"), "http://example.com/a?b=1");
});

test("http・https 以外のスキームのとき、返さないこと", () => {
  for (const u of [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "  javascript:alert(1)",
    "data:text/html,x",
    "file:///etc/passwd",
    "vscode://x/y",
    "ftp://example.com",
  ])
    assert.equal(httpUrl(u), undefined, u);
});

test("相対 URL・空・解釈できない値のとき、返さないこと", () => {
  for (const u of ["", "/path", "//example.com", "example.com", "http://", undefined, null])
    assert.equal(httpUrl(u), undefined, String(u));
});
