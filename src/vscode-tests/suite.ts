// Runs inside a real VS Code extension host (see scripts/test-vscode.mjs), where
// `vscode.workspace.isTrusted` is VS Code's own answer rather than a stub. The
// unit tests pin the trust logic; this pins that the extension is wired to the
// host's answer, which nothing outside a real host can check.
//
// The launcher starts VS Code once per scenario (BS_SCENARIO):
//   untrusted — a folder VS Code has never seen, so it opens in Restricted Mode
//   trusted   — started with --disable-workspace-trust
//   grant     — starts untrusted; the launcher clicks Trust in the Workspace Trust
//               editor this suite opens
import assert from "node:assert/strict";
import * as vscode from "vscode";
import { UNTRUSTED_WORKSPACE_MESSAGE } from "../trust.ts";

interface TestApi {
  dispatch(channel: string, params?: Record<string, unknown>): Promise<unknown>;
  panelHtml(): string | undefined;
}

type Test = [name: string, fn: () => Promise<void>];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function activate(): Promise<TestApi> {
  const ext = vscode.extensions.getExtension<TestApi>("koedame.backend-studio");
  assert.ok(ext, "the extension under test is not installed in the host");
  return await ext.activate();
}

/** The message dispatch fails with, or null when it did not throw. */
async function failure(api: TestApi, channel: string): Promise<string | null> {
  try {
    await api.dispatch(channel);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Open the panel and wait until its webview HTML says `trusted`. The HTML is
 *  written asynchronously, so poll rather than read once. */
async function panelSaysTrusted(api: TestApi, trusted: boolean): Promise<void> {
  await vscode.commands.executeCommand("backendStudio.open");
  const want = `window.__BACKEND_STUDIO_TRUSTED__ = ${trusted};`;
  const deadline = Date.now() + 15_000;
  while (!api.panelHtml()?.includes(want)) {
    assert.ok(Date.now() < deadline, `the panel never rendered with ${want}\n${api.panelHtml()?.slice(0, 200)}`);
    await sleep(100);
  }
}

/** Open the panel and check the online checks it was given are off. The fixture's
 *  .vscode/settings.json turns them on, which only the user's own settings may do. */
async function panelHasOnlineChecksOff(api: TestApi): Promise<void> {
  await vscode.commands.executeCommand("backendStudio.open");
  const deadline = Date.now() + 15_000;
  while (!api.panelHtml()?.includes("__BACKEND_STUDIO_SETTINGS__")) {
    assert.ok(Date.now() < deadline, "the panel never rendered its settings");
    await sleep(100);
  }
  assert.match(api.panelHtml() ?? "", /__BACKEND_STUDIO_SETTINGS__ = \{[^\n]*"onlineChecks":false/);
}

/** Wait until the panel, redrawn after a settings change, carries `onlineChecks`. */
async function panelOnlineChecksBecome(api: TestApi, on: boolean): Promise<void> {
  const want = `"onlineChecks":${on}`;
  const deadline = Date.now() + 15_000;
  while (!api.panelHtml()?.includes(want)) {
    assert.ok(Date.now() < deadline, `the panel never rendered with ${want}`);
    await sleep(100);
  }
}

const connectsPastTrust = async (api: TestApi) => {
  // The fixture's database is a closed port: let through, the connection fails
  // with a connection error — anything but the trust message.
  const message = await failure(api, "db.tables");
  assert.ok(message, "the fixture points at a closed port, so the connection must fail");
  assert.notEqual(message, UNTRUSTED_WORKSPACE_MESSAGE);
};

/** The local values of the fixture Worker's secrets, as Platform returns them. */
async function workerSecretValues(api: TestApi): Promise<string[]> {
  const { configs } = (await api.dispatch("platform.list")) as {
    configs: { environments: { secrets: { name: string; value: string; inLocal: boolean }[] }[] }[];
  };
  const secrets = configs.flatMap((c) => c.environments.flatMap((e) => e.secrets));
  assert.ok(
    secrets.some((s) => s.name === "API_TOKEN" && s.inLocal),
    "the fixture's .dev.vars secret is listed",
  );
  return secrets.map((s) => s.value);
}

const untrustedTests: Test[] = [
  [
    "信頼していないワークスペースを開いたとき、VS Code が制限モードだと答えること",
    async () => {
      assert.equal(vscode.workspace.isTrusted, false);
    },
  ],
  [
    "信頼していないとき、Database の要求が DB に接続せず信頼の説明で拒否されること",
    async () => {
      assert.equal(await failure(await activate(), "db.tables"), UNTRUSTED_WORKSPACE_MESSAGE);
    },
  ],
  [
    "信頼していないとき、Containers の要求が docker を実行せず信頼の説明で拒否されること",
    async () => {
      assert.equal(await failure(await activate(), "docker.overview"), UNTRUSTED_WORKSPACE_MESSAGE);
    },
  ],
  [
    "信頼していないとき、環境変数の値を返さず信頼の説明で拒否されること",
    async () => {
      assert.equal(await failure(await activate(), "env.list"), UNTRUSTED_WORKSPACE_MESSAGE);
    },
  ],
  [
    "信頼していないとき、Platform が Worker のローカルのシークレットの名前だけを返し、値を返さないこと",
    async () => {
      assert.deepEqual(await workerSecretValues(await activate()), [""]);
    },
  ],
  [
    "信頼していないとき、パネルの webview に未信頼として渡ること",
    async () => {
      await panelSaysTrusted(await activate(), false);
    },
  ],
  [
    "信頼していないとき、ワークスペースの設定ではオンラインの確認がオンにならないこと",
    async () => {
      await panelHasOnlineChecksOff(await activate());
    },
  ],
];

const trustedTests: Test[] = [
  [
    "信頼しているワークスペースを開いたとき、VS Code が信頼済みだと答えること",
    async () => {
      assert.equal(vscode.workspace.isTrusted, true);
    },
  ],
  [
    "信頼しているとき、Database の要求が信頼を理由に拒否されず接続まで進むこと",
    async () => {
      await connectsPastTrust(await activate());
    },
  ],
  [
    "信頼しているとき、環境変数の要求が通ること",
    async () => {
      assert.equal(await failure(await activate(), "env.list"), null);
    },
  ],
  [
    "信頼しているとき、Platform が Worker のローカルのシークレットの値を返すこと",
    async () => {
      assert.deepEqual(await workerSecretValues(await activate()), ["fixture-dev-secret"]);
    },
  ],
  [
    "信頼しているとき、パネルの webview に信頼済みとして渡ること",
    async () => {
      await panelSaysTrusted(await activate(), true);
    },
  ],
  [
    "信頼しているときも、ワークスペースの設定ではオンラインの確認がオンにならないこと",
    async () => {
      await panelHasOnlineChecksOff(await activate());
    },
  ],
  [
    "利用者の設定でオンにすると、オンラインの確認がオンになること",
    async () => {
      const api = await activate();
      await panelHasOnlineChecksOff(api);
      const config = () => vscode.workspace.getConfiguration("backendStudio");
      await config().update("onlineChecks", true, vscode.ConfigurationTarget.Global);
      try {
        await panelOnlineChecksBecome(api, true);
      } finally {
        await config().update("onlineChecks", undefined, vscode.ConfigurationTarget.Global);
      }
    },
  ],
];

const grantTests: Test[] = [
  [
    "制限モードで開いたパネルが、信頼を与えると信頼済みの内容に描き直され、拒否されていた要求が通ること",
    async () => {
      const api = await activate();
      assert.equal(vscode.workspace.isTrusted, false);
      await panelSaysTrusted(api, false);
      assert.equal(await failure(api, "env.list"), UNTRUSTED_WORKSPACE_MESSAGE);

      const granted = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("trust was not granted within 90s")), 90_000);
        vscode.workspace.onDidGrantWorkspaceTrust(() => {
          clearTimeout(timer);
          resolve();
        });
      });
      // Opens the Workspace Trust editor; the launcher clicks its Trust button.
      await vscode.commands.executeCommand("workbench.trust.manage");
      await granted;

      assert.equal(vscode.workspace.isTrusted, true);
      await panelSaysTrusted(api, true);
      assert.equal(await failure(api, "env.list"), null);
      await connectsPastTrust(api);
    },
  ],
];

const scenarios: Record<string, Test[]> = { untrusted: untrustedTests, trusted: trustedTests, grant: grantTests };

export async function run(): Promise<void> {
  const scenario = process.env.BS_SCENARIO ?? "";
  const tests = scenarios[scenario];
  assert.ok(tests, `unknown BS_SCENARIO "${scenario}"`);
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`ok - ${name}`);
    } catch (e) {
      failed++;
      console.log(`not ok - ${name}\n${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    }
  }
  if (failed) throw new Error(`${failed} extension-host test(s) failed in the "${scenario}" scenario`);
}
