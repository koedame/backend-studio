import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OSV_ECOSYSTEM,
  buildBatchQuery,
  parseBatchResult,
  normalizeSeverity,
  parseAdvisory,
  advisorySource,
  worstSeverity,
  type Severity,
} from "./osv.ts";

// Spec: mapping resolved packages to OSV vulnerability queries and parsing the
// responses. Fixtures mirror the live OSV API shape (querybatch + /v1/vulns/{id}).

test("各エコシステムが OSV の識別子に対応していること（crates.io / PyPI 等の別名）", () => {
  assert.equal(OSV_ECOSYSTEM.npm, "npm");
  assert.equal(OSV_ECOSYSTEM.cargo, "crates.io");
  assert.equal(OSV_ECOSYSTEM.python, "PyPI");
  assert.equal(OSV_ECOSYSTEM.ruby, "RubyGems");
  assert.equal(OSV_ECOSYSTEM.composer, "Packagist");
  assert.equal(OSV_ECOSYSTEM.go, "Go");
});

test("解決済みパッケージから querybatch を組み立て、バージョン無しは除外して queried 名を並行返しすること", () => {
  const { body, queried } = buildBatchQuery([
    { name: "express", ecosystem: "npm", version: "4.19.2" },
    { name: "react", ecosystem: "npm", version: "" }, // unresolved → skipped
    { name: "tokio", ecosystem: "cargo", version: "1.0.0" },
  ]);
  assert.deepEqual(queried, ["express", "tokio"]);
  assert.deepEqual(body.queries, [
    { package: { ecosystem: "npm", name: "express" }, version: "4.19.2" },
    { package: { ecosystem: "crates.io", name: "tokio" }, version: "1.0.0" },
  ]);
});

test("Go のバージョンは v 接頭辞をそのまま渡すこと（OSV は両形式を受ける）", () => {
  const { body } = buildBatchQuery([{ name: "github.com/gin-gonic/gin", ecosystem: "go", version: "v1.6.0" }]);
  assert.equal(body.queries[0].version, "v1.6.0");
  assert.equal(body.queries[0].package.ecosystem, "Go");
});

test("querybatch 応答を index で名前に対応づけ、脆弱性のあるパッケージだけ残すこと", () => {
  const queried = ["express", "zod", "tokio"];
  const response = {
    results: [
      { vulns: [{ id: "GHSA-qw6h-vgh9-j6wx", modified: "x" }] }, // express
      {}, // zod: clean
      {
        vulns: [
          { id: "RUSTSEC-2021-0124", modified: "x" },
          { id: "GHSA-xxxx", modified: "x" },
        ],
      }, // tokio
    ],
  };
  assert.deepEqual(parseBatchResult(queried, response), {
    express: { ids: ["GHSA-qw6h-vgh9-j6wx"] },
    tokio: { ids: ["RUSTSEC-2021-0124", "GHSA-xxxx"] },
  });
});

test("querybatch 応答の重複 id は一意化すること", () => {
  const out = parseBatchResult(["lodash"], {
    results: [{ vulns: [{ id: "GHSA-a" }, { id: "GHSA-a" }, { id: "GHSA-b" }] }],
  });
  assert.deepEqual(out.lodash.ids, ["GHSA-a", "GHSA-b"]);
});

test("壊れた応答（results 無し / 非配列）でも例外を投げず空を返すこと", () => {
  assert.deepEqual(parseBatchResult(["x"], null), {});
  assert.deepEqual(parseBatchResult(["x"], { results: "nope" }), {});
});

test("GitHub の severity 文字列を bucket 化し、MEDIUM は moderate、未知は unknown にすること", () => {
  assert.equal(normalizeSeverity("CRITICAL"), "critical");
  assert.equal(normalizeSeverity("High"), "high");
  assert.equal(normalizeSeverity("MODERATE"), "moderate");
  assert.equal(normalizeSeverity("MEDIUM"), "moderate");
  assert.equal(normalizeSeverity("low"), "low");
  assert.equal(normalizeSeverity(undefined), "unknown");
  assert.equal(normalizeSeverity("weird"), "unknown");
});

const expressVuln = {
  id: "GHSA-qw6h-vgh9-j6wx",
  summary: "express vulnerable to XSS via response.redirect()",
  aliases: ["CVE-2024-43796"],
  database_specific: { severity: "LOW" },
  references: [
    { type: "WEB", url: "https://example.com/web" },
    { type: "ADVISORY", url: "https://github.com/expressjs/express/security/advisories/GHSA-qw6h-vgh9-j6wx" },
  ],
  affected: [
    {
      package: { name: "express", ecosystem: "npm" },
      ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "4.20.0" }] }],
    },
  ],
};

test("OSV vuln 詳細を要約・severity・別名・修正版・ADVISORY リンクに整形すること", () => {
  const a = parseAdvisory("express", expressVuln);
  assert.equal(a?.id, "GHSA-qw6h-vgh9-j6wx");
  assert.equal(a?.summary, "express vulnerable to XSS via response.redirect()");
  assert.equal(a?.severity, "low");
  assert.deepEqual(a?.aliases, ["CVE-2024-43796"]);
  assert.deepEqual(a?.fixed, ["4.20.0"]);
  assert.equal(a?.url, "https://github.com/expressjs/express/security/advisories/GHSA-qw6h-vgh9-j6wx");
});

test("summary が無いとき details の先頭行を要約に使うこと", () => {
  const a = parseAdvisory("pkg", { id: "GO-1", details: "First line is the gist.\n\nMore below.", affected: [] });
  assert.equal(a?.summary, "First line is the gist.");
});

test("fixed は対象パッケージの affected だけ集めること（別パッケージの fixed を混ぜない）", () => {
  const vuln = {
    id: "X",
    affected: [
      { package: { name: "express", ecosystem: "npm" }, ranges: [{ events: [{ fixed: "4.20.0" }] }] },
      { package: { name: "other", ecosystem: "npm" }, ranges: [{ events: [{ fixed: "9.9.9" }] }] },
    ],
  };
  assert.deepEqual(parseAdvisory("express", vuln)?.fixed, ["4.20.0"]);
});

test("ADVISORY 参照が無いときは最初の web 参照、それも無ければ osv.dev ページを使うこと", () => {
  const web = parseAdvisory("p", { id: "ID1", references: [{ type: "WEB", url: "https://w" }], affected: [] });
  assert.equal(web?.url, "https://w");
  const none = parseAdvisory("p", { id: "ID2", affected: [] });
  assert.equal(none?.url, "https://osv.dev/vulnerability/ID2");
});

test("id を持たない不正な vuln は null にすること", () => {
  assert.equal(parseAdvisory("p", { summary: "no id" }), null);
  assert.equal(parseAdvisory("p", null), null);
});

test("worstSeverity は最も重い severity を返すこと（unknown は最弱）", () => {
  const mk = (severity: Severity) => ({
    id: "x",
    summary: "",
    severity,
    aliases: [],
    fixed: [],
    url: "",
    source: null,
  });
  assert.equal(worstSeverity([mk("low"), mk("critical"), mk("moderate")]), "critical");
  assert.equal(worstSeverity([mk("unknown"), mk("low")]), "low");
  assert.equal(worstSeverity([]), "unknown");
});

test("勧告の id の接頭辞のとき、元のデータベースの名前とライセンスを返し、知らない接頭辞は null にすること", () => {
  assert.deepEqual(advisorySource("GHSA-jfh8-c2jp-5v3q"), {
    name: "GitHub Advisory Database",
    url: "https://github.com/advisories",
    license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
  });
  assert.equal(advisorySource("PYSEC-2024-1")?.license, "CC BY 4.0");
  assert.equal(advisorySource("GO-2024-2687")?.name, "Go Vulnerability Database");
  assert.equal(advisorySource("RUSTSEC-2020-0071")?.license, "CC0 1.0");
  assert.equal(advisorySource("CVE-2024-1"), null);
});

test("勧告を読んだとき、id から元のデータベースの出典を付けること", () => {
  assert.equal(
    parseAdvisory("p", { id: "GHSA-aaaa-bbbb-cccc", affected: [] })?.source?.name,
    "GitHub Advisory Database",
  );
  assert.equal(parseAdvisory("p", { id: "ID1", affected: [] })?.source, null);
});
