// The .backend.yml files this repo ships — the dev host's own demo config at the
// root and every examples/ project — must stay valid against the current schema.
// They are read by developers as the worked examples of the format, and the root
// one is what F5 (Extension Development Host) loads, so a stale key here breaks
// the dev environment and teaches the wrong schema. Errors are rejected outright;
// deprecated/typo keys (unknownKey) are rejected too, since a shipped example is
// exactly where a removed key must not survive.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { lintConfig } from "./config-lint.ts";

const root = join(import.meta.dirname, "..");
const configs = [
  ".backend.yml",
  ...readdirSync(join(root, "examples"), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => join("examples", e.name, ".backend.yml"))
    .filter((p) => {
      try {
        readFileSync(join(root, p));
        return true;
      } catch {
        return false;
      }
    }),
];

const describeProblem = (p: ReturnType<typeof lintConfig>[number]) =>
  `[${p.severity}] ${p.path || "(root)"} ${p.messageKey} ${JSON.stringify(p.vars)}`;

test("リポジトリが同梱する .backend.yml を列挙できること", () => {
  assert.ok(configs.includes(".backend.yml"));
  assert.ok(configs.length > 1, "examples/ の .backend.yml が 1 つも見つからない");
});

for (const rel of configs) {
  test(`${rel} のとき、lint エラーと廃止キー警告が無いこと`, () => {
    const problems = lintConfig(YAML.parse(readFileSync(join(root, rel), "utf8")));
    const fatal = problems.filter((p) => p.severity === "error" || p.messageKey === "config.lint.unknownKey");
    assert.deepEqual(fatal.map(describeProblem), []);
  });
}
