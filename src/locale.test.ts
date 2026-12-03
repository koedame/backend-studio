import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveLocale } from "./locale.ts";

// Spec: UI language is a per-user preference, not a project setting. Precedence is
// the explicit backendStudio.language setting (≠ "auto") > the VS Code display
// language > "en". .backend.yml no longer carries a language.

test("明示的なグローバル設定(≠auto)があるとき、それを使うこと", () => {
  assert.equal(resolveLocale({ fromSetting: "ja", fromEditor: "fr" }), "ja");
});

test("グローバル設定が auto のとき、エディタ言語にフォールバックすること", () => {
  assert.equal(resolveLocale({ fromSetting: "auto", fromEditor: "ja" }), "ja");
});

test("グローバル設定が未指定のとき、エディタ言語を使うこと", () => {
  assert.equal(resolveLocale({ fromEditor: "ja" }), "ja");
});

test("いずれの設定も無いとき、英語(en)を既定にすること", () => {
  assert.equal(resolveLocale({}), "en");
});

test("空白だけの設定は未設定として扱うこと（リグレッション: 空文字でロケールがロックされない）", () => {
  assert.equal(resolveLocale({ fromSetting: "  ", fromEditor: "ja" }), "ja");
});
