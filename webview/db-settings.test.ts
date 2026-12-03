import { test } from "node:test";
import assert from "node:assert/strict";
import { filterSettings, groupSettings, filterExtensions, type DbSetting, type DbExtension } from "./db-settings.ts";

// Spec: the Settings tab filters the full list of server parameters by name or
// description and groups what remains by category.

const s = (name: string, category: string, description = ""): DbSetting => ({
  name,
  value: "",
  unit: "",
  category,
  description,
});

const SETTINGS: DbSetting[] = [
  s("max_connections", "Connections / Connection Settings", "Sets the maximum number of concurrent connections."),
  s("listen_addresses", "Connections / Connection Settings", "Sets the host name or IP address(es) to listen to."),
  s("shared_buffers", "Resource Usage / Memory", "Sets the number of shared memory buffers."),
  s("work_mem", "Resource Usage / Memory", "Sets the maximum memory for query workspaces."),
];

test("検索語が空のとき、全件をそのまま返すこと", () => {
  assert.deepEqual(filterSettings(SETTINGS, "   "), SETTINGS);
});

test("パラメータ名の一部で検索したとき、その名前を含む設定だけを返すこと", () => {
  assert.deepEqual(
    filterSettings(SETTINGS, "mem").map((x) => x.name),
    ["shared_buffers", "work_mem"],
  );
});

test("説明文に含まれる語で検索したとき、名前に無くても説明で一致する設定を返すこと", () => {
  // "connections" は work_mem の名前には無いが、max_connections の説明にある
  assert.deepEqual(
    filterSettings(SETTINGS, "connections").map((x) => x.name),
    ["max_connections"],
  );
});

test("大文字小文字を無視して検索すること", () => {
  assert.deepEqual(
    filterSettings(SETTINGS, "MEMORY").map((x) => x.name),
    ["shared_buffers", "work_mem"],
  );
});

test("カテゴリでグループ化したとき、各カテゴリが初出順に並び設定が振り分けられること", () => {
  const groups = groupSettings(SETTINGS, "Other");
  assert.deepEqual(
    groups.map((g) => g.category),
    ["Connections / Connection Settings", "Resource Usage / Memory"],
  );
  assert.deepEqual(
    groups[1].items.map((x) => x.name),
    ["shared_buffers", "work_mem"],
  );
});

test("カテゴリが空の設定があるとき、Other グループに振り分けて落とさないこと", () => {
  const groups = groupSettings([s("custom_param", "")], "Other");
  assert.deepEqual(
    groups.map((g) => g.category),
    ["Other"],
  );
  assert.deepEqual(
    groups[0].items.map((x) => x.name),
    ["custom_param"],
  );
});

const EXTENSIONS: DbExtension[] = [
  { name: "pg_trgm", version: "1.6", description: "text similarity measurement based on trigrams" },
  { name: "plpgsql", version: "1.0", description: "PL/pgSQL procedural language" },
];

test("拡張機能を名前または説明で検索でき、空の検索語では全件を返すこと", () => {
  assert.deepEqual(filterExtensions(EXTENSIONS, ""), EXTENSIONS);
  assert.deepEqual(
    filterExtensions(EXTENSIONS, "trgm").map((x) => x.name),
    ["pg_trgm"],
  );
  assert.deepEqual(
    filterExtensions(EXTENSIONS, "PROCEDURAL").map((x) => x.name),
    ["plpgsql"],
  );
  assert.equal(filterExtensions(EXTENSIONS, "zzz").length, 0);
});
