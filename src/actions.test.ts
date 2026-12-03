import { test } from "node:test";
import assert from "node:assert/strict";
import { parseActionRef, parseActionTags, actionUpdate } from "./actions.ts";

test("owner/repo@version のとき、repo と version ref を取り出すこと", () => {
  assert.deepEqual(parseActionRef("actions/checkout@v4"), { repo: "actions/checkout", ref: "v4" });
  assert.deepEqual(parseActionRef("actions/setup-node@v4.1.1"), { repo: "actions/setup-node", ref: "v4.1.1" });
});

test("owner/repo/subpath@version のとき、subpath を落として owner/repo を repo にすること", () => {
  assert.deepEqual(parseActionRef("github/codeql-action/init@v3"), { repo: "github/codeql-action", ref: "v3" });
});

test("ローカル参照・docker 参照のとき、比較対象外として repo を null にすること", () => {
  assert.equal(parseActionRef("./.github/actions/build").repo, null);
  assert.equal(parseActionRef("docker://alpine:3.20").repo, null);
});

test("コミット SHA 固定・ブランチ固定のとき、バージョンでないので repo を null にすること", () => {
  assert.equal(parseActionRef("actions/checkout@8f4b7f84864484a7bf31766abe9204da3cbe65b3").repo, null); // 40-hex SHA
  assert.equal(parseActionRef("actions/checkout@main").repo, null);
  assert.equal(parseActionRef("actions/checkout@release/v2").repo, null);
});

test("REST API のタグ一覧のとき、各要素の name をタグとして取り出し、name の無い要素は飛ばすこと", () => {
  const api = [{ name: "v4.2.2", commit: { sha: "a" } }, { name: " v4.2.1 " }, { commit: {} }, null, { name: 7 }];
  assert.deepEqual(parseActionTags(api), ["v4.2.2", "v4.2.1"]);
});

test("タグ一覧が配列でないとき（エラー応答など）、タグなしとして空を返すこと", () => {
  assert.deepEqual(parseActionTags({ message: "Not Found" }), []);
  assert.deepEqual(parseActionTags(null), []);
});

test("メジャーのみ固定（v4）のとき、新しいメジャー(v5)があれば major、無ければ更新なしにすること", () => {
  const ref = parseActionRef("actions/checkout@v4");
  assert.deepEqual(actionUpdate(ref, ["v5.0.0", "v4.2.2", "v3.6.0"]), { latest: "v5.0.0", bump: "major" });
  assert.equal(actionUpdate(ref, ["v4.2.2", "v4.2.1", "v3.6.0"]), null); // v4 already tracks v4.x
});

test("具体的なバージョン固定（v4.1.0）のとき、新しいパッチ/マイナーを更新として返すこと", () => {
  const ref = parseActionRef("actions/setup-node@v4.1.0");
  assert.deepEqual(actionUpdate(ref, ["v4.2.0", "v4.1.0"]), { latest: "v4.2.0", bump: "minor" });
});

test("prerelease タグは最新候補から除外すること", () => {
  const ref = parseActionRef("foo/bar@v1.0.0");
  assert.equal(actionUpdate(ref, ["v2.0.0-rc.1", "v1.0.0"]), null);
});
