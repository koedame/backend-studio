// Points git at the hooks committed in .githooks, so cloning and running
// `npm install` is all it takes to get the pre-push gate. Run by npm's
// `prepare` lifecycle; safe to run again at any time.
import { execFileSync } from "node:child_process";

try {
  execFileSync("git", ["rev-parse", "--is-inside-work-tree"], { stdio: "ignore" });
} catch {
  // Installing from a tarball or inside a container without the repo: there is
  // no git config to point anywhere, and that is not an error.
  console.log("install-hooks: not a git work tree, skipping");
  process.exit(0);
}

execFileSync("git", ["config", "core.hooksPath", ".githooks"], { stdio: "inherit" });
console.log("install-hooks: git hooks -> .githooks (pre-push runs `npm run ci`)");
