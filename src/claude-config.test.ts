import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseHooks,
  extractHookScript,
  splitFrontmatter,
  commandName,
  skillDirName,
  normalizeTools,
  buildExtension,
} from "./claude-config.ts";

test("settings.hooks をイベント単位のグループに展開し、matcher とコマンドを保つこと", () => {
  const groups = parseHooks(
    {
      hooks: {
        PostToolUse: [
          {
            matcher: "Edit|Write",
            hooks: [
              { type: "command", command: "sh a.sh" },
              { type: "command", command: "sh b.sh" },
            ],
          },
        ],
        Stop: [{ hooks: [{ type: "command", command: "sh c.sh" }] }],
      },
    },
    "project",
  );
  assert.deepEqual(
    groups.map((g) => g.event),
    ["PostToolUse", "Stop"],
  );
  assert.equal(groups[0].matchers[0].matcher, "Edit|Write");
  assert.equal(groups[0].matchers[0].commands.length, 2);
  assert.equal(groups[1].matchers[0].matcher, "");
  assert.equal(groups[0].source, "project");
});

test("hooks が無い／不正な settings のとき、空配列を返すこと", () => {
  assert.deepEqual(parseHooks({}, "project"), []);
  assert.deepEqual(parseHooks(null, "local"), []);
  assert.deepEqual(parseHooks({ hooks: "nope" }, "project"), []);
});

test("$CLAUDE_PROJECT_DIR 参照のスクリプトをプロジェクト相対パスとして抽出すること", () => {
  assert.equal(extractHookScript('sh "$CLAUDE_PROJECT_DIR/.claude/hooks/foo.sh"'), ".claude/hooks/foo.sh");
  assert.equal(extractHookScript("$CLAUDE_PROJECT_DIR/scripts/check.sh --flag"), "scripts/check.sh");
});

test("bare な .claude/ パスのスクリプトも抽出すること", () => {
  assert.equal(extractHookScript("bash .claude/hooks/x.sh"), ".claude/hooks/x.sh");
});

test("インラインシェル・外部ツールのコマンドは抽出対象スクリプトが無いので null を返すこと", () => {
  assert.equal(extractHookScript("echo done"), null);
  assert.equal(extractHookScript("npx prettier --write ."), null);
});

test("frontmatter を分割し、無いときは null を返すこと", () => {
  const r = splitFrontmatter("---\nname: x\ndescription: y\n---\nbody here");
  assert.equal(r?.frontmatter, "name: x\ndescription: y");
  assert.equal(r?.body, "body here");
  assert.equal(splitFrontmatter("# no frontmatter"), null);
});

test("コマンド名はネストを : で名前空間化して / を付けること", () => {
  assert.equal(commandName(".claude/commands/deploy.md"), "/deploy");
  assert.equal(commandName(".claude/commands/git/commit.md"), "/git:commit");
});

test("スキルのディレクトリ名を SKILL.md のパスから取ること", () => {
  assert.equal(skillDirName(".claude/skills/drawio/SKILL.md"), "drawio");
});

test("allowed-tools はリストでもカンマ区切り文字列でも正規化すること", () => {
  assert.deepEqual(normalizeTools(["Bash", "Read"]), ["Bash", "Read"]);
  assert.deepEqual(normalizeTools("Bash, Read , Write"), ["Bash", "Read", "Write"]);
  assert.deepEqual(normalizeTools(undefined), []);
});

test("スキルは frontmatter name を採用し、宣言名と派生名を両方保持すること", () => {
  const e = buildExtension("skill", { name: "drawio", description: "Make diagrams" }, ".claude/skills/drawio/SKILL.md");
  assert.equal(e.name, "drawio");
  assert.equal(e.declaredName, "drawio");
  assert.equal(e.description, "Make diagrams");
});

test("frontmatter name が無いスキルはディレクトリ名を採用し、宣言名は空にすること（name 不一致 lint 用）", () => {
  const e = buildExtension("skill", { description: "x" }, ".claude/skills/my-skill/SKILL.md");
  assert.equal(e.name, "my-skill");
  assert.equal(e.declaredName, "");
});

test("subagent は frontmatter の tools / model / name を取り込むこと", () => {
  const e = buildExtension(
    "subagent",
    { name: "reviewer", description: "Reviews code", tools: "Read, Grep", model: "sonnet" },
    ".claude/agents/reviewer.md",
  );
  assert.equal(e.name, "reviewer");
  assert.deepEqual(e.tools, ["Read", "Grep"]);
  assert.equal(e.model, "sonnet");
});

test("command は frontmatter が無くてもパスから名前を導き、argument-hint を取り込むこと", () => {
  const e = buildExtension("command", { "argument-hint": "<pr-number>" }, ".claude/commands/review.md");
  assert.equal(e.name, "/review");
  assert.equal(e.argumentHint, "<pr-number>");
  assert.equal(e.description, "");
});
