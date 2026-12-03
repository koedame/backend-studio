import { test } from "node:test";
import assert from "node:assert/strict";
import { parseImageRef, splitTag, pickLatestImageTag, imageUpdate, parseHubTags, imageKey } from "./image-ref.ts";

test("digest 付き / 余白ありの ref のとき、digest を落とし trim して compose と docker ps を突合できる key を返すこと", () => {
  assert.equal(imageKey("postgres:16-alpine"), "postgres:16-alpine");
  assert.equal(imageKey("  postgres:16  "), "postgres:16");
  assert.equal(imageKey("postgres:16@sha256:abc123"), "postgres:16");
  assert.equal(imageKey("ghcr.io/owner/app:1.2"), "ghcr.io/owner/app:1.2");
});

test("バリアント無しのタグのとき、バージョンだけ取りバリアントは空になること", () => {
  assert.deepEqual(splitTag("16"), { version: "16", variant: "" });
  assert.deepEqual(splitTag("16.2"), { version: "16.2", variant: "" });
  assert.deepEqual(splitTag("v1.27.0"), { version: "1.27.0", variant: "" });
});

test("バリアント付きのタグのとき、最初のハイフンで version と variant に分けること", () => {
  assert.deepEqual(splitTag("16-alpine"), { version: "16", variant: "alpine" });
  assert.deepEqual(splitTag("16.2-alpine3.20"), { version: "16.2", variant: "alpine3.20" });
});

test("数字始まりでないタグのとき、比較不能としてバージョンを空にすること", () => {
  assert.deepEqual(splitTag("latest"), { version: "", variant: "" });
  assert.deepEqual(splitTag("bookworm"), { version: "", variant: "" });
});

test("公式イメージの素の名前のとき、library/ 名前空間を補って Hub リポジトリにすること", () => {
  const ref = parseImageRef("postgres:16");
  assert.equal(ref?.hubRepo, "library/postgres");
  assert.equal(ref?.tag, "16");
  assert.equal(ref?.version, "16");
});

test("namespace/name のとき、その namespace のまま Hub リポジトリにすること", () => {
  assert.equal(parseImageRef("bitnami/postgresql:15")?.hubRepo, "bitnami/postgresql");
});

test("別レジストリ（ホスト名に . を含む）のとき、Hub 対象外として hubRepo を null にすること", () => {
  assert.equal(parseImageRef("ghcr.io/acme/app:1.2.3")?.hubRepo, null);
  assert.equal(parseImageRef("registry.example.com/acme/web:v2")?.hubRepo, null);
  assert.equal(parseImageRef("localhost:5000/app:dev")?.hubRepo, null);
});

test("digest 付きの参照のとき、@sha256 を落としてタグを読むこと", () => {
  const ref = parseImageRef("redis:7-alpine@sha256:abc");
  assert.equal(ref?.tag, "7-alpine");
  assert.equal(ref?.version, "7");
  assert.equal(ref?.variant, "alpine");
});

test("タグ一覧から、同じバリアントで最大の安定版タグを選ぶこと", () => {
  const tags = ["16", "16.1", "17", "17.2", "18-beta", "latest", "16-alpine", "17-alpine"];
  assert.equal(pickLatestImageTag(tags, { version: "16", variant: "" }), "17.2");
  assert.equal(pickLatestImageTag(tags, { version: "16", variant: "alpine" }), "17-alpine");
});

test("prerelease タグは最新候補から除外すること", () => {
  assert.equal(pickLatestImageTag(["1.0.0", "2.0.0-rc.1"], { version: "1.0.0", variant: "" }), "1.0.0");
});

test("メジャーのみ固定（postgres:16）のとき、新しいメジャーがあれば major、無ければ更新なしにすること", () => {
  assert.deepEqual(imageUpdate(parseImageRef("postgres:16")!, ["16", "16.6", "17", "17.2"]), {
    tag: "17.2",
    bump: "major",
  });
  assert.equal(imageUpdate(parseImageRef("postgres:16")!, ["16", "16.6"]), null); // 16 tag already tracks 16.x
});

test("具体的なバージョン固定（nginx:1.27）のとき、新しいマイナーを minor 更新として返すこと", () => {
  assert.deepEqual(imageUpdate(parseImageRef("nginx:1.27")!, ["1.27", "1.28", "latest"]), {
    tag: "1.28",
    bump: "minor",
  });
});

test("Docker Hub タグ API レスポンスから results[].name を取り出すこと", () => {
  assert.deepEqual(parseHubTags({ results: [{ name: "16" }, { name: "17" }, { bad: 1 }] }), ["16", "17"]);
  assert.deepEqual(parseHubTags({}), []);
});
