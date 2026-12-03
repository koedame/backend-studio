import { test } from "node:test";
import assert from "node:assert/strict";
import { buildVersionSurface, caretSatisfies, parseSemver, type SurfaceManifest } from "./version-surface.ts";

const mf = (over: Partial<SurfaceManifest>): SurfaceManifest => ({
  path: "package.json",
  ecosystem: "npm",
  name: "",
  version: "",
  deps: [],
  ...over,
});

test("バージョンが同じマニフェストは1グループにまとまり、uniform になること", () => {
  const s = buildVersionSurface([
    mf({ path: "a/package.json", name: "a", version: "1.0.0" }),
    mf({ path: "b/package.json", name: "b", version: "1.0.0" }),
  ]);
  assert.equal(s.groups.length, 1);
  assert.equal(s.groups[0].version, "1.0.0");
  assert.equal(s.groups[0].entries.length, 2);
  assert.equal(s.uniform, true);
});

test("バージョンが混在するとき、グループは件数の多い順に並び uniform でないこと", () => {
  const s = buildVersionSurface([
    mf({ path: "a", version: "0.5.0" }),
    mf({ path: "b", version: "0.5.0" }),
    mf({ path: "c", version: "0.3.0" }),
  ]);
  assert.deepEqual(
    s.groups.map((g) => g.version),
    ["0.5.0", "0.3.0"],
  );
  assert.equal(s.uniform, false);
});

test("件数が同じグループ同士は、より新しい semver が先に並ぶこと", () => {
  const s = buildVersionSurface([mf({ path: "a", version: "0.3.0" }), mf({ path: "b", version: "0.10.0" })]);
  assert.deepEqual(
    s.groups.map((g) => g.version),
    ["0.10.0", "0.3.0"],
  );
});

test("バージョン宣言の無いマニフェスト（go.mod 等）はグループに入らず unversioned に分類されること", () => {
  const s = buildVersionSurface([
    mf({ path: "go.mod", ecosystem: "go", name: "example.com/m", version: "" }),
    mf({ path: "package.json", version: "1.0.0" }),
  ]);
  assert.equal(s.groups.length, 1);
  assert.equal(s.unversioned.length, 1);
  assert.equal(s.unversioned[0].path, "go.mod");
  assert.equal(s.uniform, true);
});

test("workspace 継承のバージョンは inherited フラグ付きでグループに入ること", () => {
  const s = buildVersionSurface([
    mf({ path: "crates/a/Cargo.toml", ecosystem: "cargo", version: "2.0.0", versionInherited: true }),
  ]);
  assert.equal(s.groups[0].entries[0].inherited, true);
});

test("cargo の内部依存ピンは caret 互換なら不整合にしないこと（0.5.0 ピン × 実体 0.5.1）", () => {
  const s = buildVersionSurface([
    mf({
      path: "crates/cli/Cargo.toml",
      ecosystem: "cargo",
      name: "cli",
      version: "0.5.1",
      deps: [{ name: "core", range: "0.5.0" }],
    }),
    mf({ path: "crates/core/Cargo.toml", ecosystem: "cargo", name: "core", version: "0.5.1" }),
  ]);
  assert.equal(s.mismatches.length, 0);
});

test("cargo の内部依存ピンが caret 非互換なとき、不整合として報告されること（0.4.0 ピン × 実体 0.5.0）", () => {
  const s = buildVersionSurface([
    mf({
      path: "crates/cli/Cargo.toml",
      ecosystem: "cargo",
      name: "cli",
      version: "0.5.0",
      deps: [{ name: "core", range: "0.4.0" }],
    }),
    mf({ path: "crates/core/Cargo.toml", ecosystem: "cargo", name: "core", version: "0.5.0" }),
  ]);
  assert.equal(s.mismatches.length, 1);
  assert.deepEqual(s.mismatches[0], {
    from: "crates/cli/Cargo.toml",
    dep: "core",
    pinned: "0.4.0",
    actual: "0.5.0",
    sibling: "crates/core/Cargo.toml",
  });
});

test("npm の内部依存は完全一致ピンのみ判定し、不一致を報告すること（0.4.0 ピン × 実体 0.5.0）", () => {
  const s = buildVersionSurface([
    mf({ path: "ext/package.json", name: "ext", version: "1.0.0", deps: [{ name: "lib", range: "0.4.0" }] }),
    mf({ path: "lib/package.json", name: "lib", version: "0.5.0" }),
  ]);
  assert.equal(s.mismatches.length, 1);
  assert.equal(s.mismatches[0].pinned, "0.4.0");
});

test("range 形式（^ / workspace:）の内部依存は意味論を推測せず不整合にしないこと", () => {
  const s = buildVersionSurface([
    mf({
      path: "ext/package.json",
      name: "ext",
      version: "1.0.0",
      deps: [
        { name: "lib", range: "^0.4.0" },
        { name: "lib2", range: "workspace:*" },
      ],
    }),
    mf({ path: "lib/package.json", name: "lib", version: "0.5.0" }),
    mf({ path: "lib2/package.json", name: "lib2", version: "0.5.0" }),
  ]);
  assert.equal(s.mismatches.length, 0);
});

test("同名マニフェストが複数あるとき、曖昧なので内部依存判定の対象にしないこと", () => {
  const s = buildVersionSurface([
    mf({ path: "a/package.json", name: "dup", version: "1.0.0" }),
    mf({ path: "b/package.json", name: "dup", version: "2.0.0" }),
    mf({ path: "c/package.json", name: "c", version: "1.0.0", deps: [{ name: "dup", range: "9.9.9" }] }),
  ]);
  assert.equal(s.mismatches.length, 0);
});

test("caretSatisfies は 0.x 系で minor を破壊的境界として扱うこと", () => {
  assert.equal(caretSatisfies("0.5.0", "0.5.9"), true);
  assert.equal(caretSatisfies("0.5.0", "0.6.0"), false);
  assert.equal(caretSatisfies("1.2.0", "1.9.0"), true);
  assert.equal(caretSatisfies("1.2.0", "2.0.0"), false);
  assert.equal(caretSatisfies("1.2.0", "1.1.0"), false);
});

test("parseSemver は range 演算子・プレリリースを literal として受け付けないこと", () => {
  assert.deepEqual(parseSemver("1.2.3"), [1, 2, 3]);
  assert.equal(parseSemver("^1.2.3"), null);
  assert.equal(parseSemver("1.2"), null);
  assert.equal(parseSemver("1.2.3-beta.1"), null);
});
