import { test } from "node:test";
import assert from "node:assert/strict";
import { parse as parseYaml } from "yaml";
import { isEnvFileName, sortEnvFiles, addEnvFiles } from "./envfiles.ts";

// The slice of .backend.yml addEnvFiles touches.
type Written = { containers?: { project?: string }; env?: { files?: string[] } };
const written = (yaml: string) => parseYaml(yaml) as Written;

test(".env と .env.* は env ファイルとして認識し、.envrc や他は認識しないこと", () => {
  assert.equal(isEnvFileName(".env"), true);
  assert.equal(isEnvFileName(".env.production"), true);
  assert.equal(isEnvFileName(".env.local"), true);
  assert.equal(isEnvFileName(".envrc"), false);
  assert.equal(isEnvFileName("env"), false);
  assert.equal(isEnvFileName("config.env"), false);
});

test("並び替えで .env を先頭にし、残りはアルファベット順にすること", () => {
  assert.deepEqual(sortEnvFiles([".env.production", ".env", ".env.local", ".env.development"]), [
    ".env",
    ".env.development",
    ".env.local",
    ".env.production",
  ]);
});

test("空の .backend.yml に env ファイルを追加するとき、env.files を作って書き込むこと", () => {
  const out = addEnvFiles("", [".env", ".env.production"]);
  assert.deepEqual(written(out).env?.files, [".env", ".env.production"]);
});

test("既存の env.files に追加するとき、重複を除いて末尾に足すこと", () => {
  const src = "env:\n  files:\n    - .env\n";
  const out = addEnvFiles(src, [".env", ".env.staging"]);
  assert.deepEqual(written(out).env?.files, [".env", ".env.staging"]);
});

test("他の設定とコメントがあるとき、それらを保ったまま env.files を足すこと", () => {
  const src = "# config\ncontainers:\n  project: blog\n";
  const out = addEnvFiles(src, [".env.production"]);
  assert.match(out, /# config/);
  assert.equal(written(out).containers?.project, "blog");
  assert.deepEqual(written(out).env?.files, [".env.production"]);
});
