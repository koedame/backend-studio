import { test } from "node:test";
import assert from "node:assert/strict";
import { jsonForScript } from "./html-escape.ts";

// Spec: jsonForScript serializes a host value for an inline <script>, escaping
// "<" so untrusted content can't close the tag, and never throwing.

test("undefined のとき、JS リテラル undefined を返し例外を投げないこと（リグレッション: JSON.stringify(undefined) が undefined を返し .split で落ち sidebar view が読み込めなかった）", () => {
  assert.equal(jsonForScript(undefined), "undefined");
});

test("文字列に </script> を含むとき、< をエスケープして script タグを閉じさせないこと", () => {
  const out = jsonForScript("</script><img src=x>");
  assert.ok(!out.includes("<"), "出力に生の < が残ってはいけない");
});

test("エスケープした出力は有効な JSON で、元の < に戻ること", () => {
  assert.equal(JSON.parse(jsonForScript("a<b")), "a<b");
  assert.equal(JSON.parse(jsonForScript("</script>")), "</script>");
});

test("通常の値（文字列/真偽値/null/オブジェクト）のとき、< を含まなければそのまま JSON を返すこと", () => {
  assert.equal(jsonForScript("sidebar"), '"sidebar"');
  assert.equal(jsonForScript(true), "true");
  assert.equal(jsonForScript(null), "null");
  assert.equal(jsonForScript({ name: "Local", live: false }), '{"name":"Local","live":false}');
});
