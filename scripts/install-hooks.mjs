// Installs the hooks committed in .githooks into this clone's own hooks directory,
// so cloning and running `npm install` is all it takes to get the pre-push gate.
// Run by npm's `prepare` lifecycle; safe to run again at any time, and run it again
// after .githooks changes.
//
// The hooks are copied rather than pointed at with `core.hooksPath=.githooks`, so
// the hooks git runs are the ones installed here, whatever branch is checked out.
// A copy only changes when you install it again.
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const gitOrNull = (...args) => {
  try {
    return git(...args);
  } catch {
    return null;
  }
};

if (gitOrNull("rev-parse", "--is-inside-work-tree") !== "true") {
  // Installing from a tarball or inside a container without the repo: there is
  // no git config to point anywhere, and that is not an error.
  console.log("install-hooks: not a git work tree, skipping");
  process.exit(0);
}

// Clones set up by the previous version of this script point git at .githooks.
if (gitOrNull("config", "--local", "core.hooksPath") === ".githooks") {
  git("config", "--local", "--unset", "core.hooksPath");
}

// The common dir, so every worktree of the clone shares the installed hooks.
const hooksDir = resolve(root, git("rev-parse", "--git-common-dir"), "hooks");
mkdirSync(hooksDir, { recursive: true });
const source = join(root, ".githooks");
const names = readdirSync(source, { withFileTypes: true })
  .filter((e) => e.isFile())
  .map((e) => e.name);
for (const name of names) {
  const target = join(hooksDir, name);
  copyFileSync(join(source, name), target);
  chmodSync(target, 0o755);
}
console.log(`install-hooks: copied ${names.join(", ")} into ${hooksDir} (pre-push runs \`npm run ci\`)`);

const elsewhere = gitOrNull("config", "core.hooksPath");
if (elsewhere) {
  console.log(`install-hooks: git reads hooks from core.hooksPath (${elsewhere}), so the copies above are not used`);
}
