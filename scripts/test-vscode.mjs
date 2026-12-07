// Runs the extension-host tests (src/vscode-tests) in a real VS Code. The parts
// of the extension that talk to the `vscode` API — Workspace Trust, the panel's
// HTML — are invisible to the unit tests and to render.mjs, so this is the check
// that opens VS Code itself.
//
//   npm run test:vscode
//
// VS Code is downloaded once into .vscode-test/ (override the version with
// VSCODE_VERSION, e.g. 1.85.0 for the oldest engines.vscode the manifest allows).
// It needs a display: on Linux with none, this script re-runs itself under xvfb-run. A
// fresh user-data-dir has no trusted folders, so the first run opens the workspace
// untrusted, exactly like a project the user has just cloned; the second run is
// started with --disable-workspace-trust, the trusted counterpart. The third run
// starts untrusted and clicks Trust in the Workspace Trust editor over the Chrome
// DevTools protocol, to check the screens redraw when trust is granted.
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
import { downloadAndUnzipVSCode } from "@vscode/test-electron";

const root = resolve(fileURLToPath(import.meta.url), "../..");

if (process.platform === "linux" && !process.env.DISPLAY && !process.env.BS_UNDER_XVFB) {
  const r = spawnSync("xvfb-run", ["-a", process.execPath, ...process.argv.slice(1)], {
    stdio: "inherit",
    env: { ...process.env, BS_UNDER_XVFB: "1" },
  });
  if (r.error) {
    console.error(`no display and xvfb-run could not be started: ${r.error.message}`);
    process.exit(1);
  }
  process.exit(r.status ?? 1);
}

await build({
  entryPoints: ["src/vscode-tests/suite.ts"],
  outfile: ".vscode-test/suite/index.js",
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node18",
  external: ["vscode"],
  logLevel: "warning",
});

// A project whose database is a closed local port, so a connection attempt that
// is let through fails fast with a connection error — not with the trust message.
const workspace = mkdtempSync(join(tmpdir(), "bs-vscode-ws-"));
writeFileSync(
  join(workspace, ".backend.yml"),
  [
    "tools: [database, containers, env]",
    "database:",
    "  connections:",
    "    - name: fixture",
    "      kind: postgres",
    "      host: 127.0.0.1",
    "      port: 1",
    "      user: app",
    "      database: app",
    "      password: ${DB_PASSWORD}",
    "",
  ].join("\n"),
);
writeFileSync(join(workspace, ".env"), "DB_PASSWORD=fixture-secret\n");
// A Cloudflare Worker with a local dev secret, read by the Platform screen.
writeFileSync(join(workspace, "wrangler.toml"), 'name = "fixture-worker"\nmain = "src/index.ts"\n');
writeFileSync(join(workspace, ".dev.vars"), "API_TOKEN=fixture-dev-secret\n");
// The project's own VS Code settings turn the online checks on. Only the user can
// do that, so the extension must keep them off in every scenario.
mkdirSync(join(workspace, ".vscode"));
writeFileSync(join(workspace, ".vscode", "settings.json"), '{ "backendStudio.onlineChecks": true }\n');

const freePort = () =>
  new Promise((ok, ng) => {
    const srv = createServer().unref().on("error", ng);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => ok(port));
    });
  });

/** Click Trust in the Workspace Trust editor of the running VS Code until `done`
 *  settles. A fresh user-data-dir also shows a first-run onboarding dialog (sign
 *  in, then pick a theme) on top of the workbench, so its way-out buttons are
 *  clicked too. Not Escape: that would close the Workspace Trust editor as well. */
async function clickTrust(port, done) {
  let finished = false;
  done.finally(() => {
    finished = true;
  });
  let browser;
  while (!finished && !browser) {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null);
    if (!browser) await new Promise((r) => setTimeout(r, 500));
  }
  if (!browser) return;
  try {
    while (!finished) {
      for (const page of browser.contexts().flatMap((c) => c.pages())) {
        for (const name of ["Continue without Signing In", "Get Started", "Trust"]) {
          const button = page.getByRole("button", { name, exact: true });
          if (await button.isVisible().catch(() => false)) {
            await button.click({ timeout: 2000 }).catch(() => {});
          }
        }
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  } finally {
    await browser.close().catch(() => {});
  }
}

// @vscode/test-electron's runTests always adds --disable-workspace-trust, which
// would make every window trusted, so VS Code is started here with its own
// executable and the same flags minus that one (except where the scenario wants it).
const executable = await downloadAndUnzipVSCode({
  cachePath: join(root, ".vscode-test"),
  version: process.env.VSCODE_VERSION ?? "stable",
});

/** Start VS Code on the test suite and resolve with its exit code. */
const runVSCode = (args, env) =>
  new Promise((ok, ng) => {
    const child = spawn(executable, args, { env: { ...process.env, ...env }, stdio: "inherit" });
    child.on("error", ng);
    child.on("close", (code, signal) => ok(code ?? signal));
  });

const scenarios = ["untrusted", "trusted", "grant"];
const only = process.env.BS_SCENARIO;
let failed = false;
for (const scenario of scenarios.filter((s) => !only || s === only)) {
  const scratch = mkdtempSync(join(tmpdir(), "bs-vscode-"));
  const port = await freePort();
  console.log(`\n# VS Code, scenario: ${scenario}`);
  const run = runVSCode(
    [
      workspace,
      "--user-data-dir",
      join(scratch, "user"),
      "--extensions-dir",
      join(scratch, "ext"),
      "--disable-extensions",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--disable-updates",
      "--no-sandbox",
      "--skip-welcome",
      "--skip-release-notes",
      "--no-cached-data",
      `--extensionDevelopmentPath=${root}`,
      `--extensionTestsPath=${join(root, ".vscode-test/suite/index.js")}`,
      ...(scenario === "trusted" ? ["--disable-workspace-trust"] : []),
      ...(scenario === "grant" ? [`--remote-debugging-port=${port}`] : []),
    ],
    { BS_SCENARIO: scenario },
  );
  try {
    const [code] = await Promise.all([
      run,
      scenario === "grant"
        ? clickTrust(
            port,
            run.catch(() => {}),
          )
        : null,
    ]);
    if (code !== 0) throw new Error(`VS Code exited with ${code} in the "${scenario}" scenario`);
  } catch (e) {
    failed = true;
    console.error(e instanceof Error ? e.message : e);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
rmSync(workspace, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
