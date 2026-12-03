import { test } from "node:test";
import assert from "node:assert/strict";
import { SIDEBAR_MAX, SIDEBAR_MIN, clampSidebarWidth, nextSidebarWidth } from "./sidebar-width.ts";

test("左右キーを押したとき、幅がその向きに一段動くこと", () => {
  assert.equal(nextSidebarWidth("ArrowRight", 240), 256);
  assert.equal(nextSidebarWidth("ArrowLeft", 240), 224);
});

test("Shift を押しながらのとき、一段が大きくなること", () => {
  assert.equal(nextSidebarWidth("ArrowRight", 320, true), 384);
  assert.equal(nextSidebarWidth("ArrowLeft", 320, true), 256);
});

test("Home / End を押したとき、幅が下限・上限そのものになること", () => {
  assert.equal(nextSidebarWidth("Home", 400), SIDEBAR_MIN);
  assert.equal(nextSidebarWidth("End", 200), SIDEBAR_MAX);
});

test("下限・上限にいるときにさらに外へ押しても、幅がそこから出ないこと", () => {
  assert.equal(nextSidebarWidth("ArrowLeft", SIDEBAR_MIN), SIDEBAR_MIN);
  assert.equal(nextSidebarWidth("ArrowRight", SIDEBAR_MAX), SIDEBAR_MAX);
  assert.equal(nextSidebarWidth("ArrowLeft", SIDEBAR_MIN + 4, true), SIDEBAR_MIN);
});

test("splitter が扱わないキーのとき、null を返して押下をそのまま通すこと", () => {
  assert.equal(nextSidebarWidth("ArrowUp", 240), null);
  assert.equal(nextSidebarWidth("Enter", 240), null);
  assert.equal(nextSidebarWidth(" ", 240), null);
});

test("範囲外の幅を渡したとき、下限と上限に丸められること", () => {
  assert.equal(clampSidebarWidth(0), SIDEBAR_MIN);
  assert.equal(clampSidebarWidth(9999), SIDEBAR_MAX);
  assert.equal(clampSidebarWidth(300), 300);
});
