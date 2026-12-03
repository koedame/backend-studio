import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRowsQuery,
  matchesFilters,
  sanitizeFilters,
  sanitizeSort,
  sortRows,
  escapeLike,
  type RowFilter,
} from "./row-filter.ts";

test("フィルタ無しのとき、WHERE の無いページング付き SELECT を組むこと", () => {
  const q = buildRowsQuery("users", [], 100, 200);
  assert.equal(q.text, 'select * from "users" limit $1 offset $2');
  assert.deepEqual(q.values, ["101", "200"]); // limit+1 で次ページ有無を検出する
});

test("複数フィルタは AND で結合し、値はすべてパラメータで渡すこと", () => {
  const q = buildRowsQuery(
    "orders",
    [
      { column: "status", op: "eq", value: "paid" },
      { column: "total", op: "gte", value: "1000" },
    ],
    50,
    0,
  );
  assert.equal(q.text, 'select * from "orders" where "status" = $1 and "total" >= $2 limit $3 offset $4');
  assert.deepEqual(q.values, ["paid", "1000", "51", "0"]);
});

test("テキスト一致系は列を ::text にキャストし、LIKE メタ文字をエスケープすること", () => {
  const q = buildRowsQuery("users", [{ column: "email", op: "contains", value: "50%_a" }], 10, 0);
  assert.equal(q.text, 'select * from "users" where "email"::text ILIKE $1 limit $2 offset $3');
  assert.deepEqual(q.values, ["%50\\%\\_a%", "11", "0"]);
  assert.equal(escapeLike("a\\b"), "a\\\\b");
});

test("begins / ends はワイルドカードを片側にだけ付けること", () => {
  const begins = buildRowsQuery("t", [{ column: "name", op: "begins", value: "Ta" }], 5, 0);
  assert.deepEqual(begins.values[0], "Ta%");
  const ends = buildRowsQuery("t", [{ column: "name", op: "ends", value: "ro" }], 5, 0);
  assert.deepEqual(ends.values[0], "%ro");
});

test("uuid 列へのテキスト一致系のとき、両側のハイフンを除去して照合すること", () => {
  const uuidCols = new Set(["id"]);
  const q = buildRowsQuery(
    "songs",
    [{ column: "id", op: "contains", value: "ab319942-79c6" }],
    10,
    0,
    undefined,
    uuidCols,
  );
  assert.equal(q.text, `select * from "songs" where replace("id"::text, '-', '') ILIKE $1 limit $2 offset $3`);
  assert.deepEqual(q.values[0], "%ab31994279c6%"); // 値側のハイフンも除去される
});

test("uuid 列でも eq などの型付き比較は素の列のまま比較すること", () => {
  const q = buildRowsQuery(
    "songs",
    [{ column: "id", op: "eq", value: "ab319942-79c6-4f10-9d6a-001122334455" }],
    10,
    0,
    undefined,
    new Set(["id"]),
  );
  assert.equal(q.text, 'select * from "songs" where "id" = $1 limit $2 offset $3');
  assert.deepEqual(q.values[0], "ab319942-79c6-4f10-9d6a-001122334455");
});

test("uuid 列でないとき、テキスト一致系は従来どおり ::text ILIKE のままなこと", () => {
  const q = buildRowsQuery(
    "songs",
    [{ column: "name", op: "contains", value: "ab-cd" }],
    10,
    0,
    undefined,
    new Set(["id"]),
  );
  assert.equal(q.text, 'select * from "songs" where "name"::text ILIKE $1 limit $2 offset $3');
  assert.deepEqual(q.values[0], "%ab-cd%"); // ハイフンは除去しない
});

test("matchesFilters は uuid 形の値への contains をハイフン非依存で照合すること（demo パス）", () => {
  const data = [{ id: "ab319942-79c6-4f10-9d6a-001122334455", name: "x" }];
  const hit: RowFilter[] = [{ column: "id", op: "contains", value: "94279c6" }]; // 境界跨ぎ
  assert.equal(data.filter((r) => matchesFilters(r, hit)).length, 1);
  const hyphenated: RowFilter[] = [{ column: "id", op: "contains", value: "ab319942-79c6" }];
  assert.equal(data.filter((r) => matchesFilters(r, hyphenated)).length, 1);
  // uuid 形でない値はハイフンを保持して照合する
  const plain: RowFilter[] = [{ column: "name", op: "contains", value: "x-y" }];
  assert.equal(data.filter((r) => matchesFilters(r, plain)).length, 0);
});

test("isnull / notnull は値パラメータを取らないこと", () => {
  const q = buildRowsQuery("users", [{ column: "deleted_at", op: "isnull", value: "" }], 100, 0);
  assert.equal(q.text, 'select * from "users" where "deleted_at" IS NULL limit $1 offset $2');
  assert.deepEqual(q.values, ["101", "0"]);
});

test("識別子に二重引用符が含まれても二重化でクォートされること（カタログ検証の後ろ盾）", () => {
  const q = buildRowsQuery('we"ird', [{ column: 'co"l', op: "eq", value: "x" }], 1, 0);
  assert.equal(q.text, 'select * from "we""ird" where "co""l" = $1 limit $2 offset $3');
});

const rows = [
  { id: 1, name: "Taro Tanaka", total: 4980, status: "paid", note: null },
  { id: 2, name: "Hanako Sato", total: 760, status: "pending", note: "rush" },
];

test("matchesFilters は数値として読める値を数値で比較すること（'760' < '1000'）", () => {
  const f: RowFilter[] = [{ column: "total", op: "lt", value: "1000" }];
  assert.deepEqual(
    rows.filter((r) => matchesFilters(r, f)).map((r) => r.id),
    [2],
  );
});

test("matchesFilters の contains は大文字小文字を無視すること", () => {
  const f: RowFilter[] = [{ column: "name", op: "contains", value: "taro" }];
  assert.deepEqual(
    rows.filter((r) => matchesFilters(r, f)).map((r) => r.id),
    [1],
  );
});

test("matchesFilters の比較は NULL の行に決して一致しないこと（SQL と同じ意味論）", () => {
  const f: RowFilter[] = [{ column: "note", op: "neq", value: "rush" }];
  assert.deepEqual(
    rows.filter((r) => matchesFilters(r, f)).map((r) => r.id),
    [],
  );
  const isnull: RowFilter[] = [{ column: "note", op: "isnull", value: "" }];
  assert.deepEqual(
    rows.filter((r) => matchesFilters(r, isnull)).map((r) => r.id),
    [1],
  );
});

test("ソート指定があるとき、WHERE と LIMIT の間に ORDER BY を挿むこと", () => {
  const q = buildRowsQuery("orders", [{ column: "status", op: "eq", value: "paid" }], 100, 0, {
    column: "total",
    dir: "desc",
  });
  assert.equal(q.text, 'select * from "orders" where "status" = $1 order by "total" desc limit $2 offset $3');
});

test("sortRows は数値を数値順に並べ、desc で NULL が先頭に来ること（pg の既定と同じ）", () => {
  const data = [
    { id: 1, total: 100 },
    { id: 2, total: 20 },
    { id: 3, total: null },
    { id: 4, total: 3 },
  ];
  assert.deepEqual(
    sortRows(data, { column: "total", dir: "asc" }).map((r) => r.id),
    [4, 2, 1, 3],
  );
  assert.deepEqual(
    sortRows(data, { column: "total", dir: "desc" }).map((r) => r.id),
    [3, 1, 2, 4],
  );
});

test("sanitizeSort は不正な形を捨て、dir は asc/desc に正規化すること", () => {
  assert.deepEqual(sanitizeSort({ column: "name", dir: "desc" }), { column: "name", dir: "desc" });
  assert.deepEqual(sanitizeSort({ column: "name", dir: "DROP TABLE" }), { column: "name", dir: "asc" });
  assert.equal(sanitizeSort({ column: "" }), undefined);
  assert.equal(sanitizeSort("junk"), undefined);
  assert.equal(sanitizeSort(null), undefined);
});

test("sanitizeFilters は不正な形・未知の演算子を落とし、上限件数で打ち切ること", () => {
  const dirty = [
    { column: "a", op: "eq", value: "1" },
    { column: "b", op: "drop table", value: "x" }, // 未知 op → 落ちる
    { column: "", op: "eq", value: "x" }, // 空カラム → 落ちる
    "garbage",
    { column: "c", op: "isnull" }, // value 無し → "" に補完
  ];
  assert.deepEqual(sanitizeFilters(dirty), [
    { column: "a", op: "eq", value: "1" },
    { column: "c", op: "isnull", value: "" },
  ]);
  assert.equal(sanitizeFilters("not an array").length, 0);
  const many = Array.from({ length: 20 }, (_, i) => ({ column: `c${i}`, op: "eq", value: "x" }));
  assert.equal(sanitizeFilters(many, 10).length, 10);
});
