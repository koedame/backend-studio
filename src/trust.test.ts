import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { assertTrusted, setTrustCheck, UNTRUSTED_WORKSPACE_MESSAGE } from "./trust.ts";
import { withClient } from "./db.ts";
import { listNetworks, containerAction, dockerTarget } from "./docker.ts";

// Spec: in an untrusted workspace nothing may connect to a database or run docker.
// The check fails closed — until the host installs it, nothing is trusted.

afterEach(() => setTrustCheck(() => false));

test("信頼の確認を何も入れていないとき、信頼されていない扱いにすること（fail closed）", () => {
  setTrustCheck(() => false);
  assert.throws(() => assertTrusted(), { message: UNTRUSTED_WORKSPACE_MESSAGE });
});

test("信頼されたワークスペースのとき、通すこと", () => {
  setTrustCheck(() => true);
  assert.doesNotThrow(() => assertTrusted());
});

test("信頼されていないとき、DB に接続しようとせず信頼の説明で失敗すること", async () => {
  // 203.0.113.1 is a documentation address: a real attempt would hang, not fail fast.
  await assert.rejects(
    withClient({ host: "203.0.113.1", ssl: true }, async () => 1),
    {
      message: UNTRUSTED_WORKSPACE_MESSAGE,
    },
  );
});

test("信頼されていないとき、docker のコマンド（一覧・操作・向き先）をどれも実行せず失敗すること", async () => {
  await assert.rejects(listNetworks(), { message: UNTRUSTED_WORKSPACE_MESSAGE });
  await assert.rejects(containerAction("abc", "stop", "demo"), { message: UNTRUSTED_WORKSPACE_MESSAGE });
  await assert.rejects(dockerTarget(), { message: UNTRUSTED_WORKSPACE_MESSAGE });
});

test("信頼の説明に、何が止まるか・なぜ・どうすればよいかが含まれること", () => {
  assert.match(UNTRUSTED_WORKSPACE_MESSAGE, /databases/);
  assert.match(UNTRUSTED_WORKSPACE_MESSAGE, /project you did not write/);
  assert.match(UNTRUSTED_WORKSPACE_MESSAGE, /Manage Workspace Trust/);
});
