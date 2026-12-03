import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkSettingValue, DEFAULT_TWO_FINGER_SCROLL, LANGUAGES, TWO_FINGER_SCROLL } from "./settings.ts";

// Spec: a settings update arrives in a webview message, so its value is checked on
// the host before it is written to the user's settings.

test("言語が許可された値のとき、そのまま通すこと", () => {
  for (const v of ["auto", "en", "ja"]) assert.equal(checkSettingValue("language", v), v);
});

test("言語が許可外・文字列以外のとき、拒否すること", () => {
  for (const v of ["fr", "", "ja ", "constructor", "__proto__", 1, null, undefined, {}])
    assert.throws(() => checkSettingValue("language", v), /language must be one of/);
});

test("許可する言語が、package.json の設定の enum と一致していること", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.deepEqual([...LANGUAGES], pkg.contributes.configuration.properties["backendStudio.language"].enum);
});

test("タイムゾーンが auto か IANA 名のとき、そのまま通すこと", () => {
  for (const v of ["auto", "Asia/Tokyo", "UTC", "America/New_York"]) assert.equal(checkSettingValue("timezone", v), v);
});

test("タイムゾーンが IANA 名でない・文字列以外のとき、拒否すること", () => {
  for (const v of ["", "Not/AZone", "<script>", "Asia/Tokyo; x", 5, null, {}])
    assert.throws(() => checkSettingValue("timezone", v), /timezone must be/);
});

test("onlineChecks が真偽値のとき通し、それ以外は拒否すること", () => {
  assert.equal(checkSettingValue("onlineChecks", true), true);
  assert.equal(checkSettingValue("onlineChecks", false), false);
  for (const v of ["true", 1, null]) assert.throws(() => checkSettingValue("onlineChecks", v), /true or false/);
});

test("2 本指のスクロールが pan か zoom のとき通し、それ以外は拒否すること", () => {
  for (const v of ["pan", "zoom"]) assert.equal(checkSettingValue("twoFingerScroll", v), v);
  for (const v of ["", "Pan", "scroll", "constructor", true, null, undefined])
    assert.throws(() => checkSettingValue("twoFingerScroll", v), /twoFingerScroll must be one of/);
});

test("許可する 2 本指のスクロールの値が、package.json の設定の enum と既定値に一致していること", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const prop = pkg.contributes.configuration.properties["backendStudio.twoFingerScroll"];
  assert.deepEqual([...TWO_FINGER_SCROLL], prop.enum);
  assert.equal(prop.default, DEFAULT_TWO_FINGER_SCROLL);
  assert.equal(prop.default, "zoom");
});

test("未知の設定のとき、拒否すること", () => {
  assert.throws(() => checkSettingValue("extra", "x"), /Unknown setting/);
});
