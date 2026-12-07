import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Spec: `npm install` (the `prepare` script) installs the committed git hooks as a
// copy in the clone's own hooks directory, so the hooks that run are the ones the
// developer installed, not the ones in whatever branch is checked out.

const script = new URL("../scripts/install-hooks.mjs", import.meta.url);
// Keep the developer's own git config out of the scratch repository, and drop the
// GIT_DIR / GIT_INDEX_FILE / ... a git hook (the pre-push gate) passes down, which
// would point these commands at the repository being pushed.
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

function scratchRepo(): { dir: string; git: (...args: string[]) => string } {
  const dir = mkdtempSync(join(tmpdir(), "bs-hooks-"));
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: dir,
      env,
      encoding: "utf8",
    }).trim();
  git("init", "-q", "-b", "main");
  assert.equal(
    realpathSync(git("rev-parse", "--show-toplevel")),
    realpathSync(dir),
    "git works in the scratch repository",
  );
  mkdirSync(join(dir, ".githooks"));
  writeFileSync(join(dir, ".githooks", "pre-push"), "#!/bin/sh\necho gate\n", { mode: 0o755 });
  mkdirSync(join(dir, "scripts"));
  copyFileSync(script, join(dir, "scripts", "install-hooks.mjs"));
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  return { dir, git };
}

const install = (dir: string) =>
  execFileSync(process.execPath, ["scripts/install-hooks.mjs"], { cwd: dir, env, encoding: "utf8" });

test("フックを入れると、.githooks の中身が実行できる形でクローンのフックの置き場に写されること", () => {
  const { dir, git } = scratchRepo();
  try {
    install(dir);
    const hook = join(dir, ".git", "hooks", "pre-push");
    assert.equal(readFileSync(hook, "utf8"), "#!/bin/sh\necho gate\n");
    assert.ok(statSync(hook).mode & 0o100, "the installed hook is executable");
    assert.throws(() => git("config", "core.hooksPath"), "core.hooksPath is not set");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("前の版が core.hooksPath を .githooks に向けたクローンで入れ直すと、その設定が外れること", () => {
  const { dir, git } = scratchRepo();
  try {
    git("config", "core.hooksPath", ".githooks");
    install(dir);
    assert.throws(() => git("config", "core.hooksPath"), "core.hooksPath is not set");
    assert.ok(existsSync(join(dir, ".git", "hooks", "pre-push")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("フックを入れたあとに .githooks の違うブランチを checkout しても、そのブランチのフックは走らないこと", () => {
  const { dir, git } = scratchRepo();
  try {
    install(dir);
    const marker = join(dir, "hook-ran");
    git("switch", "-q", "-c", "other");
    writeFileSync(join(dir, ".githooks", "post-checkout"), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    git("add", "-A");
    git("commit", "-q", "-m", "other hooks");
    git("switch", "-q", "main");
    git("switch", "-q", "other");
    assert.equal(existsSync(marker), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
