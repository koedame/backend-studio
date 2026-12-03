import { test } from "node:test";
import assert from "node:assert/strict";
import type { Area } from "./screens";
import { enabledAreas, visibleAreas } from "./config.ts";

// Spec: which areas .backend.yml `tools` selects, in what order, and how legacy
// tab/screen ids resolve to their area; plus the always-on Variables (env) area.

const icon = (() => null) as unknown as Area["icon"];
const area = (id: string, tabIds: string[] = [id]): Area => ({
  id,
  icon,
  color: "blue",
  domain: "data",
  tabs: tabIds.map((t) => ({ id: t, icon, color: "blue" })),
});
const ALL = [area("database", ["database", "erd"]), area("containers", ["docker", "infra"]), area("env")];
const ids = (a: Area[]) => a.map((x) => x.id);

test("tools が未指定のとき、全エリアを定義順で返すこと", () => {
  assert.deepEqual(ids(enabledAreas(ALL, {})), ["database", "containers", "env"]);
});

test("tools が空配列のとき、何も返さないこと（最後のツール削除後に全表示へ戻さない）", () => {
  assert.deepEqual(ids(enabledAreas(ALL, { tools: [] })), []);
});

test("tools がエリアidで指定されたとき、その並び順で該当エリアだけを返すこと", () => {
  assert.deepEqual(ids(enabledAreas(ALL, { tools: ["env", "database"] })), ["env", "database"]);
});

test("tools が旧タブid(erd/docker)のとき、所属エリアに解決すること（後方互換）", () => {
  assert.deepEqual(ids(enabledAreas(ALL, { tools: ["erd", "docker"] })), ["database", "containers"]);
});

test("同一エリアのタブidが複数並んでも、エリアを重複させないこと", () => {
  assert.deepEqual(ids(enabledAreas(ALL, { tools: ["docker", "infra"] })), ["containers"]);
});

test("未知のidが含まれるとき、それを無視すること（リグレッション: 不正設定でクラッシュしない）", () => {
  assert.deepEqual(ids(enabledAreas(ALL, { tools: ["nope", "env"] })), ["env"]);
});

test("未設定（.backend.yml 無し）のとき、Variables だけを表示すること", () => {
  assert.deepEqual(ids(visibleAreas(ALL, {}, false)), ["env"]);
});

test("tools に env が無いとき、常時オンの Variables を末尾に補うこと", () => {
  assert.deepEqual(ids(visibleAreas(ALL, { tools: ["database"] }, true)), ["database", "env"]);
});

test("tools に env が既にあるとき、Variables を重複させないこと", () => {
  assert.deepEqual(ids(visibleAreas(ALL, { tools: ["env", "database"] }, true)), ["env", "database"]);
});

test("tools が空（全削除）でも、Variables は表示し続けること", () => {
  assert.deepEqual(ids(visibleAreas(ALL, { tools: [] }, true)), ["env"]);
});
