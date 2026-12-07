import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Spec: the extension declares how it behaves in an untrusted workspace, so VS Code
// lists it in Restricted Mode with our explanation.

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("信頼していないワークスペースの扱いを limited と宣言し、止まる機能を説明していること", () => {
  const cap = manifest.capabilities?.untrustedWorkspaces;
  assert.equal(cap?.supported, "limited");
  assert.match(cap.description, /databases/);
  assert.match(cap.description, /docker/);
});

test("オンラインの確認の設定は利用者の設定でだけ変えられ、ワークスペースの設定では変えられないこと", () => {
  // `application` settings are read from the user's settings only, so a project's
  // .vscode/settings.json cannot turn the online checks on for whoever opens it.
  const setting = manifest.contributes?.configuration?.properties?.["backendStudio.onlineChecks"];
  assert.equal(setting?.scope, "application");
  assert.equal(setting?.default, false);
});
