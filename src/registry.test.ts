import { test } from "node:test";
import assert from "node:assert/strict";
import { REGISTRY, parseJsonLines, parseVersion, compareVersions, classifyBump, worstBump } from "./registry.ts";

// Spec: addressing each ecosystem's package registry, parsing the latest stable
// version out of its response shape, and ordering/classifying versions. Fixtures
// mirror the live registry responses (npm /latest, crates.io sparse index, PyPI, RubyGems,
// Packagist p2, Go proxy @latest).

test("npm は /latest エンドポイントを叩き、レスポンスの version を最新として読むこと", () => {
  assert.equal(REGISTRY.npm.url("express"), "https://registry.npmjs.org/express/latest");
  assert.equal(REGISTRY.npm.latest({ version: "4.21.2", name: "express" }), "4.21.2");
});

test("npm のスコープ付き名でもスラッシュを保って URL を組むこと", () => {
  assert.equal(REGISTRY.npm.url("@blog/db"), "https://registry.npmjs.org/@blog/db/latest");
});

test("crates.io は sparse index の名前ごとのパスを、小文字・文字数別の規則で組むこと", () => {
  assert.equal(REGISTRY.cargo.url("serde"), "https://index.crates.io/se/rd/serde");
  assert.equal(REGISTRY.cargo.url("Tokio"), "https://index.crates.io/to/ki/tokio");
  assert.equal(REGISTRY.cargo.url("syn"), "https://index.crates.io/3/s/syn");
  assert.equal(REGISTRY.cargo.url("cc"), "https://index.crates.io/2/cc");
  assert.equal(REGISTRY.cargo.url("a"), "https://index.crates.io/1/a");
});

test("crates.io は yanked と pre-release を除いた最大の版を最新とし、無ければ pre-release を使うこと", () => {
  const line = (vers: string, yanked = false) => ({ name: "x", vers, yanked });
  assert.equal(REGISTRY.cargo.format, "jsonl");
  assert.equal(
    REGISTRY.cargo.latest([line("1.9.0"), line("1.10.0"), line("2.0.0", true), line("2.1.0-rc.1")]),
    "1.10.0",
  );
  assert.equal(REGISTRY.cargo.latest([line("0.1.0-beta"), line("0.1.0-alpha")]), "0.1.0-beta");
  assert.equal(REGISTRY.cargo.latest([line("1.0.0", true)]), "");
  assert.equal(REGISTRY.cargo.latest([]), "");
});

test("crates.io は - と _ を入れ替えた名前を代わりの宛先にし、入れ替えが無い名前では出さないこと", () => {
  assert.equal(REGISTRY.cargo.fallbackUrl?.("serde_json"), "https://index.crates.io/se/rd/serde-json");
  assert.equal(REGISTRY.cargo.fallbackUrl?.("tokio-util"), "https://index.crates.io/to/ki/tokio_util");
  assert.equal(REGISTRY.cargo.fallbackUrl?.("serde"), null);
});

test("JSON Lines は空行と壊れた行を飛ばして、読めた行だけを返すこと", () => {
  assert.deepEqual(parseJsonLines('{"vers":"1.0.0"}\n\n{"vers":\n{"vers":"1.1.0"}\n'), [
    { vers: "1.0.0" },
    { vers: "1.1.0" },
  ]);
});

test("PyPI は info.version を最新として読むこと", () => {
  assert.equal(REGISTRY.python.url("fastapi"), "https://pypi.org/pypi/fastapi/json");
  assert.equal(REGISTRY.python.latest({ info: { version: "0.115.0" } }), "0.115.0");
});

test("RubyGems は latest.json の version を読み、unknown は空として扱うこと", () => {
  assert.equal(REGISTRY.ruby.url("rails"), "https://rubygems.org/api/v1/versions/rails/latest.json");
  assert.equal(REGISTRY.ruby.latest({ version: "7.1.5" }), "7.1.5");
  assert.equal(REGISTRY.ruby.latest({ version: "unknown" }), "");
});

test("Packagist は vendor/pkg を要求し、dev-* と prerelease を除いた最大の安定版を選ぶこと", () => {
  assert.equal(REGISTRY.composer.url("monolog/monolog"), "https://repo.packagist.org/p2/monolog/monolog.json");
  // Vendorless name can't be addressed.
  assert.equal(REGISTRY.composer.url("monolog"), null);
  const json = {
    packages: {
      "monolog/monolog": [
        { version: "dev-main" },
        { version: "3.8.0" },
        { version: "3.9.0-RC1" },
        { version: "3.7.0" },
      ],
    },
  };
  assert.equal(REGISTRY.composer.latest(json), "3.8.0");
});

test("Go モジュールプロキシは大文字を !小文字 にエスケープして @latest を叩くこと", () => {
  assert.equal(
    REGISTRY.go.url("github.com/gin-gonic/gin"),
    "https://proxy.golang.org/github.com/gin-gonic/gin/@latest",
  );
  assert.equal(
    REGISTRY.go.url("github.com/BurntSushi/toml"),
    "https://proxy.golang.org/github.com/!burnt!sushi/toml/@latest",
  );
  assert.equal(REGISTRY.go.latest({ Version: "v1.10.1", Time: "2024-01-01T00:00:00Z" }), "v1.10.1");
});

test("不正な名前（パストラバーサル）は URL を組まず null を返すこと", () => {
  assert.equal(REGISTRY.npm.url("../etc/passwd"), null);
  assert.equal(REGISTRY.cargo.url("foo/../bar"), null);
  assert.equal(REGISTRY.cargo.url("../se/rd/serde"), null);
});

test("parseVersion は v 接頭辞と +build を許容し、非数値コアは null にすること", () => {
  assert.deepEqual(parseVersion("v1.2.3"), { release: [1, 2, 3], pre: null });
  assert.deepEqual(parseVersion("1.2.3+build.5"), { release: [1, 2, 3], pre: null });
  assert.deepEqual(parseVersion("1.2.0-rc.1"), { release: [1, 2, 0], pre: ["rc", 1] });
  assert.equal(parseVersion("abc123def"), null); // git hash → incomparable
  assert.equal(parseVersion(""), null);
});

test("compareVersions は数値セグメントを数値比較し、prerelease を最終版より下位に並べること", () => {
  assert.equal(compareVersions("1.2.3", "1.2.4"), -1);
  assert.equal(compareVersions("1.3.0", "1.2.9"), 1);
  assert.equal(compareVersions("2.0.0", "2.0.0"), 0);
  assert.equal(compareVersions("v1.2.0", "1.2.0"), 0); // v-prefix ignored
  assert.equal(compareVersions("1.2.0-rc.1", "1.2.0"), -1); // pre < final
  assert.equal(compareVersions("1.2.0-rc.2", "1.2.0-rc.10"), -1); // numeric id compare
  assert.equal(compareVersions("1.2", "1.2.0"), 0); // padded
});

test("compareVersions は比較不能な版（非数値）に null を返すこと（推測しない）", () => {
  assert.equal(compareVersions("main", "1.0.0"), null);
  assert.equal(compareVersions("1.0.0", "latest"), null);
});

test("classifyBump は差分の最上位桁で major/minor/patch を判定すること", () => {
  assert.equal(classifyBump("1.2.3", "2.0.0"), "major");
  assert.equal(classifyBump("1.2.3", "1.3.0"), "minor");
  assert.equal(classifyBump("1.2.3", "1.2.9"), "patch");
  assert.equal(classifyBump("1.2.0-rc.1", "1.2.0"), "patch"); // pre → final, same release
});

test("classifyBump は最新版が新しくない/比較不能なときは空を返すこと（誤って outdated にしない）", () => {
  assert.equal(classifyBump("2.0.0", "1.9.9"), ""); // resolved is newer
  assert.equal(classifyBump("1.2.3", "1.2.3"), ""); // up to date
  assert.equal(classifyBump("abcdef", "1.2.3"), ""); // incomparable
});

test("worstBump は major>minor>patch の最も重いものを返し、更新無しなら空を返すこと", () => {
  assert.equal(worstBump(["patch", "major", "minor"]), "major");
  assert.equal(worstBump(["patch", "minor"]), "minor");
  assert.equal(worstBump(["patch", "patch"]), "patch");
  assert.equal(worstBump([]), "");
  assert.equal(worstBump([""]), "");
});
