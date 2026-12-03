import { test } from "node:test";
import assert from "node:assert/strict";
import { parse as parseYaml } from "yaml";
import { pickComposeFile, deriveComposeProject, setComposePath, normalizeProject } from "./compose.ts";

// The slice of .backend.yml these writers touch.
type Written = { tools?: string[]; containers?: { compose?: string; project?: string } };
const written = (yaml: string) => parseYaml(yaml) as Written;

test("複数の compose 候補があるとき、最も浅い階層のものを選ぶこと", () => {
  assert.equal(pickComposeFile(["infra/docker-compose.yml", "docker-compose.yml"]), "docker-compose.yml");
});

test("同じ階層に複数あるとき、Docker の慣習順 (docker-compose.yml が compose.yaml より優先) で選ぶこと", () => {
  assert.equal(pickComposeFile(["compose.yaml", "docker-compose.yml"]), "docker-compose.yml");
});

test("候補が空のとき、undefined を返すこと", () => {
  assert.equal(pickComposeFile([]), undefined);
});

test("containers.project が明示されているとき、それを正規化して使うこと（compose の name より優先）", () => {
  assert.equal(deriveComposeProject({ explicit: "My App", composeName: "ignored", rootName: "root" }), "myapp");
});

test("compose に name があるとき、フォルダ名でなく name を使うこと", () => {
  assert.equal(
    deriveComposeProject({ composeName: "shop", composeRelPath: "docker-compose.yml", rootName: "blog" }),
    "shop",
  );
});

test("ルート直下の compose で name も project も無いとき、プロジェクトフォルダ名を使うこと", () => {
  assert.equal(deriveComposeProject({ composeRelPath: "docker-compose.yml", rootName: "blog" }), "blog");
});

test("サブディレクトリの compose のとき、その親ディレクトリ名をプロジェクト名にすること（Docker のデフォルトと一致）", () => {
  assert.equal(deriveComposeProject({ composeRelPath: "infra/docker-compose.yml", rootName: "myrepo" }), "infra");
});

test("大文字・空白・記号を含む名前のとき、[a-z0-9_-] だけに正規化すること", () => {
  assert.equal(normalizeProject("Blog API v2!"), "blogapiv2");
});

test("空の .backend.yml に compose を登録するとき、containers.compose を作って書き込むこと", () => {
  const out = setComposePath("", "infra/docker-compose.yml");
  assert.equal(written(out).containers?.compose, "infra/docker-compose.yml");
});

test("既存の .backend.yml にコメントがあるとき、コメントを保ったまま containers.compose を足すこと", () => {
  const src = "# project config\ntools:\n  - containers\n";
  const out = setComposePath(src, "docker-compose.yml");
  assert.match(out, /# project config/);
  assert.deepEqual(written(out).tools, ["containers"]);
  assert.equal(written(out).containers?.compose, "docker-compose.yml");
});

test("既存の containers ブロックがあるとき、project を消さずに compose を更新すること", () => {
  const src = "containers:\n  project: blog\n  compose: old.yml\n";
  const out = setComposePath(src, "new.yml");
  const parsed = written(out);
  assert.equal(parsed.containers?.project, "blog");
  assert.equal(parsed.containers?.compose, "new.yml");
});
