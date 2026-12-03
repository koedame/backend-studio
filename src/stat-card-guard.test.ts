import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { ALLOWED_FILES, findStatCardUsages } from "./stat-card-guard.ts";

test("許可一覧に無いファイルで StatCard を使うとき、その行を違反として返すこと", () => {
  const hits = findStatCardUsages([
    { path: "webview/Database.tsx", text: 'import { StatCard } from "./ui";\n<StatCard value={1} />' },
  ]);
  assert.deepEqual(hits, ["webview/Database.tsx:1", "webview/Database.tsx:2"]);
});

test("許可一覧に無いファイルで stats-row・stat-card の class を使うとき、違反として返すこと", () => {
  const hits = findStatCardUsages([
    { path: "webview/Packages.tsx", text: '<div className="stats-row">\n<div className="stat-card" />' },
  ]);
  assert.deepEqual(hits, ["webview/Packages.tsx:1", "webview/Packages.tsx:2"]);
});

test("許可一覧のファイルで使うとき、違反にしないこと", () => {
  const text = '<div className="stats-row"><StatCard /></div>';
  assert.deepEqual(findStatCardUsages(ALLOWED_FILES.map((path) => ({ path, text }))), []);
});

test("名前の一部だけが一致する識別子は、違反にしないこと", () => {
  assert.deepEqual(
    findStatCardUsages([{ path: "webview/X.tsx", text: "const StatCardLike = 1; const mystat-cardx = 2;" }]),
    [],
  );
});

test("リポジトリの実ソースで、許可一覧に無いファイルが集計カード行を使っていないこと", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const files: { path: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(tsx?|css)$/.test(name) && !/\.test\.ts$/.test(name) && name !== "stat-card-guard.ts")
        files.push({ path: relative(root, full), text: readFileSync(full, "utf8") });
    }
  };
  walk(join(root, "src"));
  walk(join(root, "webview"));
  assert.deepEqual(
    findStatCardUsages(files),
    [],
    "A summary-card row (stats-row / StatCard) was added outside the allowed files. Only add one when explicitly requested, and then list the file in ALLOWED_FILES in src/stat-card-guard.ts.",
  );
});
