import { test } from "node:test";
import assert from "node:assert/strict";
import { lintHooks, lintExtensions, type HookGroup, type Extension } from "./claude-lint.ts";

const hg = (over: Partial<HookGroup>): HookGroup => ({
  event: "PostToolUse",
  source: "project",
  matchers: [],
  ...over,
});
const cmd = (over: Partial<{ command: string; script: string | null; missing: boolean }>) => ({
  type: "command",
  command: "sh x.sh",
  script: null,
  missing: false,
  ...over,
});
const ext = (over: Partial<Extension>): Extension => ({
  type: "skill",
  name: "x",
  declaredName: "x",
  description: "does x",
  path: ".claude/skills/x/SKILL.md",
  source: "project",
  tools: [],
  model: "",
  argumentHint: "",
  ...over,
});

test("参照スクリプトが存在しないコマンドのとき、hookMissingScript を出すこと", () => {
  const f = lintHooks([
    hg({ matchers: [{ matcher: "Edit", commands: [cmd({ script: ".claude/hooks/gone.sh", missing: true })] }] }),
  ]);
  assert.equal(f.length, 1);
  assert.equal(f[0].code, "hookMissingScript");
  assert.equal(f[0].vars.script, ".claude/hooks/gone.sh");
});

test("未知のイベント名（タイポ）のとき、hookUnknownEvent を出すこと", () => {
  const f = lintHooks([hg({ event: "Stops" })]);
  assert.equal(f.filter((x) => x.code === "hookUnknownEvent").length, 1);
});

test("既知イベント・スクリプト存在のとき、何も出さないこと", () => {
  const f = lintHooks([
    hg({
      event: "Stop",
      matchers: [{ matcher: "", commands: [cmd({ script: ".claude/hooks/ok.sh", missing: false })] }],
    }),
  ]);
  assert.deepEqual(f, []);
});

test("コマンドが空文字のとき、hookEmptyCommand を出すこと", () => {
  const f = lintHooks([hg({ matchers: [{ matcher: "", commands: [cmd({ command: "  ", script: null })] }] })]);
  assert.equal(f.filter((x) => x.code === "hookEmptyCommand").length, 1);
});

test("description が空の拡張のとき、extNoDescription を出すこと（Claude が起動判断できない）", () => {
  const f = lintExtensions([ext({ description: "" })]);
  assert.equal(f.filter((x) => x.code === "extNoDescription").length, 1);
});

test("description がある拡張のとき、extNoDescription を出さないこと", () => {
  const f = lintExtensions([ext({ description: "useful" })]);
  assert.equal(f.length, 0);
});

test("スキルの宣言名がディレクトリ名と食い違うとき、extSkillNameMismatch を出すこと", () => {
  const f = lintExtensions([ext({ declaredName: "draw-io", path: ".claude/skills/drawio/SKILL.md", name: "draw-io" })]);
  const m = f.find((x) => x.code === "extSkillNameMismatch");
  assert.ok(m);
  assert.equal(m?.vars.name, "draw-io");
  assert.equal(m?.vars.dir, "drawio");
});

test("宣言名がディレクトリ名と一致するスキルは、name 不一致を出さないこと", () => {
  const f = lintExtensions([ext({ declaredName: "drawio", path: ".claude/skills/drawio/SKILL.md", name: "drawio" })]);
  assert.equal(f.filter((x) => x.code === "extSkillNameMismatch").length, 0);
});

test("同じ種別で同名の拡張が複数あるとき、extDuplicateName を1度だけ出すこと（shadow）", () => {
  const f = lintExtensions([
    ext({ type: "command", name: "/deploy", description: "a", path: ".claude/commands/deploy.md" }),
    ext({ type: "command", name: "/deploy", description: "b", path: ".claude/commands/ops/deploy.md" }),
  ]);
  assert.equal(f.filter((x) => x.code === "extDuplicateName").length, 1);
});

test("種別が違えば同名でも重複扱いしないこと", () => {
  const f = lintExtensions([
    ext({ type: "skill", name: "review", path: ".claude/skills/review/SKILL.md" }),
    ext({ type: "command", name: "review", description: "c", path: ".claude/commands/review.md" }),
  ]);
  assert.equal(f.filter((x) => x.code === "extDuplicateName").length, 0);
});
