import { test } from "node:test";
import assert from "node:assert/strict";
import {
  columnDiagnostics,
  tableDiagnostics,
  indexDiagnostics,
  analyzeSchema,
  dialectRules,
  type Dialect,
} from "./schema-lint.ts";

const col = (name: string, type: string, extra: Partial<{ pk: boolean; fk: boolean; enumValues: string[] }> = {}) => ({
  name,
  type,
  pk: extra.pk ?? false,
  fk: extra.fk ?? false,
  nullable: false,
  comment: "",
  ...(extra.enumValues ? { enumValues: extra.enumValues } : {}),
});
const idx = (
  columns: string,
  opts: Partial<{ unique: boolean; primary: boolean; name: string; partial: boolean; scans: number }> = {},
) => ({
  name: opts.name ?? `ix_${columns.replace(/\W+/g, "_")}`,
  columns,
  unique: opts.unique ?? false,
  primary: opts.primary ?? false,
  partial: opts.partial ?? false,
  ...(opts.scans === undefined ? {} : { scans: opts.scans }),
});
const table = (
  name: string,
  columns: ReturnType<typeof col>[],
  indexes: ReturnType<typeof idx>[] = [],
  reads?: number,
) => ({
  name,
  columns,
  indexes,
  ...(reads === undefined ? {} : { reads }),
});
const codes = (ds: { code: string }[]) => ds.map((d) => d.code);

// posts.user_id (FK) → users.id, both integer by default.
const baseSchema = (opts: { postIndexes?: ReturnType<typeof idx>[]; fkType?: string; refType?: string } = {}) => ({
  tables: [
    table(
      "posts",
      [col("id", "integer", { pk: true }), col("user_id", opts.fkType ?? "integer", { fk: true })],
      opts.postIndexes ?? [],
    ),
    table("users", [col("id", opts.refType ?? "integer", { pk: true })], [idx("id", { primary: true })]),
  ],
  relations: [{ fromTable: "posts", fromColumn: "user_id", toTable: "users", toColumn: "id" }],
});
const posts = (s: ReturnType<typeof baseSchema>) => s.tables[0];
const userId = (s: ReturnType<typeof baseSchema>) => s.tables[0].columns[1];

// --- foreign-key index (DB-aware) ----------------------------------------------

test("Postgres で FK にインデックスが無いとき、fk-no-index 警告を出すこと", () => {
  const s = baseSchema();
  assert.ok(codes(columnDiagnostics(posts(s), userId(s), s, "postgres")).includes("fk-no-index"));
});

test("FK 列を先頭にしたインデックスがあるとき、fk-no-index を出さないこと", () => {
  const s = baseSchema({ postIndexes: [idx("user_id")] });
  assert.ok(!codes(columnDiagnostics(posts(s), userId(s), s, "postgres")).includes("fk-no-index"));
});

test("複合インデックスの2列目が FK のとき、カバーされず警告を出すこと（リグレッション: 先頭列のみ有効）", () => {
  const s = baseSchema({ postIndexes: [idx("created_at, user_id")] });
  assert.ok(codes(columnDiagnostics(posts(s), userId(s), s, "postgres")).includes("fk-no-index"));
});

test("MySQL のとき、未インデックス FK でも fk-no-index を出さないこと（InnoDB が自動でインデックスを張る）", () => {
  const s = baseSchema();
  assert.ok(!codes(columnDiagnostics(posts(s), userId(s), s, "mysql")).includes("fk-no-index"));
});

test("方言が既知のとき、fk-no-index は DB 名入りメッセージ（fkNoIndexDb + {db}）を使うこと", () => {
  const s = baseSchema();
  const d = columnDiagnostics(posts(s), userId(s), s, "postgres").find((x) => x.code === "fk-no-index");
  assert.equal(d?.messageKey, "erd.warn.fkNoIndexDb");
  assert.equal(d?.vars.db, "PostgreSQL");
});

test("方言が unknown のとき、fk-no-index は DB 名を断定しない汎用メッセージを使うこと", () => {
  const s = baseSchema();
  const d = columnDiagnostics(posts(s), userId(s), s, "unknown").find((x) => x.code === "fk-no-index");
  assert.equal(d?.messageKey, "erd.warn.fkNoIndex");
  assert.equal(d?.vars.db, undefined);
});

test("dialectRules は MySQL のみ FK 自動インデックスを true とすること", () => {
  assert.equal(dialectRules("mysql").autoIndexesForeignKeys, true);
  for (const d of ["postgres", "sqlite", "mssql", "oracle", "unknown"] as Dialect[]) {
    assert.equal(dialectRules(d).autoIndexesForeignKeys, false);
  }
});

// --- *_id without FK -----------------------------------------------------------

test("_id という名前なのに FK 制約が無いとき、id-no-fk 警告を出すこと", () => {
  const s = baseSchema();
  const c = col("stripe_customer_id", "text");
  assert.ok(codes(columnDiagnostics(s.tables[1], c, s, "postgres")).includes("id-no-fk"));
});

test("_id 名でも PK のとき、id-no-fk を出さないこと", () => {
  const s = baseSchema();
  assert.ok(
    !codes(columnDiagnostics(s.tables[1], col("legacy_id", "integer", { pk: true }), s, "postgres")).includes(
      "id-no-fk",
    ),
  );
});

test("末尾が _id でない列のとき、id-no-fk を出さないこと", () => {
  const s = baseSchema();
  for (const name of ["id", "paid", "uuid", "grid"]) {
    assert.ok(!codes(columnDiagnostics(s.tables[1], col(name, "text"), s, "postgres")).includes("id-no-fk"), name);
  }
});

// --- FK / referenced type mismatch ---------------------------------------------

test("FK と参照先カラムの型が違うとき、fk-type-mismatch を出すこと", () => {
  const s = baseSchema({ fkType: "integer", refType: "bigint" });
  const d = columnDiagnostics(posts(s), userId(s), s, "postgres").find((x) => x.code === "fk-type-mismatch");
  assert.ok(d);
  assert.equal(d.vars.type, "integer");
  assert.equal(d.vars.refType, "bigint");
  assert.equal(d.vars.ref, "users.id");
});

test("FK と参照先の型が同じとき、fk-type-mismatch を出さないこと", () => {
  const s = baseSchema({ fkType: "integer", refType: "integer" });
  assert.ok(!codes(columnDiagnostics(posts(s), userId(s), s, "postgres")).includes("fk-type-mismatch"));
});

test("FK の両端が別名の enum 型のとき、fk-type-mismatch を出すこと（FK 端点は同一型必須＝cross-type の enum 折り畳みを適用しない仕様）", () => {
  const s = baseSchema({ fkType: "member_role", refType: "artist_role" });
  posts(s).columns.find((c) => c.name === "user_id")!.enumValues = ["admin"];
  s.tables[0].columns.find((c) => c.name === "id")!.enumValues = ["vocals"];
  assert.ok(codes(columnDiagnostics(posts(s), userId(s), s, "postgres")).includes("fk-type-mismatch"));
});

test("型比較は大文字小文字と前後空白を無視すること", () => {
  const s = baseSchema({ fkType: " Integer ", refType: "INTEGER" });
  assert.ok(!codes(columnDiagnostics(posts(s), userId(s), s, "postgres")).includes("fk-type-mismatch"));
});

// --- money as float ------------------------------------------------------------

test("金額らしい列が浮動小数点型のとき、money-float を出すこと", () => {
  const s = baseSchema();
  assert.ok(
    codes(columnDiagnostics(s.tables[1], col("price", "double precision"), s, "postgres")).includes("money-float"),
  );
});

test("金額らしい列でも numeric のとき、money-float を出さないこと", () => {
  const s = baseSchema();
  assert.ok(!codes(columnDiagnostics(s.tables[1], col("price", "numeric"), s, "postgres")).includes("money-float"));
});

test("浮動小数点でも金額らしくない名前のとき、money-float を出さないこと", () => {
  const s = baseSchema();
  assert.ok(!codes(columnDiagnostics(s.tables[1], col("ratio", "real"), s, "postgres")).includes("money-float"));
});

// --- timestamp without time zone (Postgres only) -------------------------------

test("Postgres で timestamp without time zone のとき、timestamp-no-tz を出すこと", () => {
  const s = baseSchema();
  assert.ok(
    codes(columnDiagnostics(s.tables[1], col("created_at", "timestamp without time zone"), s, "postgres")).includes(
      "timestamp-no-tz",
    ),
  );
});

test("MySQL では timestamp without time zone でも timestamp-no-tz を出さないこと（方言依存）", () => {
  const s = baseSchema();
  assert.ok(
    !codes(columnDiagnostics(s.tables[1], col("created_at", "timestamp without time zone"), s, "mysql")).includes(
      "timestamp-no-tz",
    ),
  );
});

test("timestamp with time zone のとき、timestamp-no-tz を出さないこと", () => {
  const s = baseSchema();
  assert.ok(
    !codes(columnDiagnostics(s.tables[1], col("created_at", "timestamp with time zone"), s, "postgres")).includes(
      "timestamp-no-tz",
    ),
  );
});

// --- discouraged types (per dialect) -------------------------------------------

test("Postgres で money/character 型のとき、discouraged-type を提案付きで出すこと", () => {
  const s = baseSchema();
  const money = columnDiagnostics(s.tables[1], col("balance", "money"), s, "postgres").find(
    (d) => d.code === "discouraged-type",
  );
  assert.ok(money);
  assert.equal(money.vars.suggest, "numeric");
  assert.ok(
    codes(columnDiagnostics(s.tables[1], col("code", "character"), s, "postgres")).includes("discouraged-type"),
  );
});

test("MySQL では money 型でも discouraged-type を出さないこと（方言で非推奨リストが違う）", () => {
  const s = baseSchema();
  assert.ok(!codes(columnDiagnostics(s.tables[1], col("balance", "money"), s, "mysql")).includes("discouraged-type"));
});

// --- reserved word identifiers (per dialect) -----------------------------------

test("列名が予約語のとき、reserved-word を出すこと", () => {
  const s = baseSchema();
  assert.ok(codes(columnDiagnostics(s.tables[1], col("order", "integer"), s, "postgres")).includes("reserved-word"));
});

test("通常の列名のとき、reserved-word を出さないこと", () => {
  const s = baseSchema();
  assert.ok(!codes(columnDiagnostics(s.tables[1], col("name", "text"), s, "postgres")).includes("reserved-word"));
});

test("テーブル名が予約語のとき、table 診断に reserved-word を出すこと", () => {
  assert.ok(
    codes(tableDiagnostics(table("user", [col("id", "integer", { pk: true })]), "postgres")).includes("reserved-word"),
  );
});

test("by は MySQL/SQL Server/Oracle で予約・Postgres/SQLite で非予約と、方言ごとに出し分けること（取りこぼしのリグレッション）", () => {
  const s = baseSchema();
  const has = (d: Parameters<typeof columnDiagnostics>[3]) =>
    codes(columnDiagnostics(s.tables[1], col("by", "integer"), s, d)).includes("reserved-word");
  assert.equal(has("mysql"), true);
  assert.equal(has("mssql"), true);
  assert.equal(has("oracle"), true);
  assert.equal(has("postgres"), false);
  assert.equal(has("sqlite"), false);
});

test("user / end / offset / array は Postgres でだけ予約で、MySQL では出さないこと（過剰検知のリグレッション）", () => {
  const s = baseSchema();
  for (const name of ["user", "end", "offset", "array"]) {
    assert.ok(
      codes(columnDiagnostics(s.tables[1], col(name, "integer"), s, "postgres")).includes("reserved-word"),
      `${name} must flag on postgres`,
    );
    assert.ok(
      !codes(columnDiagnostics(s.tables[1], col(name, "integer"), s, "mysql")).includes("reserved-word"),
      `${name} must not flag on mysql`,
    );
  }
});

test("comment は Oracle でだけ予約で、Postgres/MySQL では出さないこと", () => {
  const s = baseSchema();
  assert.ok(codes(columnDiagnostics(s.tables[1], col("comment", "text"), s, "oracle")).includes("reserved-word"));
  assert.ok(!codes(columnDiagnostics(s.tables[1], col("comment", "text"), s, "postgres")).includes("reserved-word"));
  assert.ok(!codes(columnDiagnostics(s.tables[1], col("comment", "text"), s, "mysql")).includes("reserved-word"));
});

test("SQLite はキーワードの大半を識別子に使えるため、asc / desc / user を flag しないこと（実測準拠）", () => {
  const s = baseSchema();
  for (const name of ["asc", "desc", "user"]) {
    assert.ok(
      !codes(columnDiagnostics(s.tables[1], col(name, "integer"), s, "sqlite")).includes("reserved-word"),
      `${name} must not flag on sqlite`,
    );
  }
});

test("方言不明のとき、全エンジン共通の中核語（order）だけ flag し、エンジン固有語（user）は flag しないこと", () => {
  const s = baseSchema();
  assert.ok(codes(columnDiagnostics(s.tables[1], col("order", "integer"), s, "unknown")).includes("reserved-word"));
  assert.ok(!codes(columnDiagnostics(s.tables[1], col("user", "integer"), s, "unknown")).includes("reserved-word"));
});

// --- no primary key ------------------------------------------------------------

test("テーブルに PK が無いとき、no-primary-key を出すこと", () => {
  assert.ok(codes(tableDiagnostics(table("logs", [col("message", "text")]), "postgres")).includes("no-primary-key"));
});

test("テーブルに PK があるとき、no-primary-key を出さないこと", () => {
  assert.ok(
    !codes(tableDiagnostics(table("users", [col("id", "integer", { pk: true })]), "postgres")).includes(
      "no-primary-key",
    ),
  );
});

// --- redundant index -----------------------------------------------------------

test("非ユニーク index の列が別 index の先頭部分集合のとき、redundant-index を出すこと", () => {
  const tb = table("t", [col("a", "int")], [idx("a", { name: "ix_a" }), idx("a, b", { name: "ix_ab" })]);
  const r = indexDiagnostics(tb);
  assert.ok(r.has("ix_a"));
  assert.ok(!r.has("ix_ab"));
});

test("ユニーク index は非ユニークな上位 index があっても redundant 扱いしないこと（制約を担うため）", () => {
  const tb = table("t", [col("a", "int")], [idx("a", { name: "uq_a", unique: true }), idx("a, b", { name: "ix_ab" })]);
  assert.ok(!indexDiagnostics(tb).has("uq_a"));
});

test("PK と同じ列の非 PK index があるとき、redundant-index を出すこと", () => {
  const tb = table(
    "t",
    [col("id", "int", { pk: true })],
    [idx("id", { name: "pk", primary: true }), idx("id", { name: "ix_dup_id" })],
  );
  assert.ok(indexDiagnostics(tb).has("ix_dup_id"));
});

// --- cross-table type mismatch (global) ----------------------------------------

test("同名カラムの型がテーブル間で食い違うとき、両方に cross-type-mismatch を出すこと", () => {
  const s = {
    tables: [
      table("posts", [col("id", "integer", { pk: true }), col("user_id", "integer", { fk: true })], [idx("user_id")]),
      table("events", [col("id", "integer", { pk: true }), col("user_id", "bigint")], [idx("user_id")]),
    ],
    relations: [],
  };
  const a = analyzeSchema(s, "postgres");
  assert.ok(codes(a.columns.get("posts.user_id") ?? []).includes("cross-type-mismatch"));
  assert.ok(codes(a.columns.get("events.user_id") ?? []).includes("cross-type-mismatch"));
});

test("同名カラムの型が一致するとき、cross-type-mismatch を出さないこと", () => {
  const s = {
    tables: [
      table("posts", [col("id", "integer", { pk: true }), col("user_id", "integer", { fk: true })], [idx("user_id")]),
      table("events", [col("id", "integer", { pk: true }), col("user_id", "integer")], [idx("user_id")]),
    ],
    relations: [],
  };
  const a = analyzeSchema(s, "postgres");
  assert.ok(!codes(a.columns.get("events.user_id") ?? []).includes("cross-type-mismatch"));
});

test("同名カラムが別々の named enum 型のとき、cross-type-mismatch を出さないこと（コンテキスト別 enum は意図的な語彙分離）", () => {
  const s = {
    tables: [
      table(
        "user_group_memberships",
        [col("id", "integer", { pk: true }), col("role", "member_role", { enumValues: ["admin", "member"] })],
        [],
      ),
      table(
        "song_artists",
        [col("id", "integer", { pk: true }), col("role", "artist_role", { enumValues: ["vocals", "guitar"] })],
        [],
      ),
    ],
    relations: [],
  };
  const a = analyzeSchema(s, "postgres");
  assert.ok(!codes(a.columns.get("user_group_memberships.role") ?? []).includes("cross-type-mismatch"));
  assert.ok(!codes(a.columns.get("song_artists.role") ?? []).includes("cross-type-mismatch"));
});

test("同名カラムが enum と非 enum の混在のとき、cross-type-mismatch を出し、実際の型名を列挙すること", () => {
  const s = {
    tables: [
      table(
        "a",
        [col("id", "integer", { pk: true }), col("status", "ingest_run_status", { enumValues: ["running", "failed"] })],
        [],
      ),
      table("b", [col("id", "integer", { pk: true }), col("status", "text")], []),
    ],
    relations: [],
  };
  const a = analyzeSchema(s, "postgres");
  const d = (a.columns.get("a.status") ?? []).find((x) => x.code === "cross-type-mismatch");
  assert.ok(d);
  assert.ok(d!.vars.types.includes("ingest_run_status") && d!.vars.types.includes("text"));
});

test("同名・同名前の型が enum と非 enum で混在するとき、メッセージに (enum) 印が付き同名 1 個に潰れないこと", () => {
  const s = {
    tables: [
      table("a", [col("id", "integer", { pk: true }), col("status", "status_t", { enumValues: ["x"] })], []),
      table("b", [col("id", "integer", { pk: true }), col("status", "status_t")], []),
    ],
    relations: [],
  };
  const a = analyzeSchema(s, "postgres");
  const d = (a.columns.get("a.status") ?? []).find((x) => x.code === "cross-type-mismatch");
  assert.ok(d, "enum と非 enum の混在は flag される");
  const listed = d!.vars.types.split(", ").sort();
  assert.deepEqual(listed, ["status_t", "status_t (enum)"]);
});

test("全行 index と同列の部分 unique index があるとき、全行 index を redundant-index にしないこと（部分 index は他をカバーできない）", () => {
  const t = table(
    "score_lists",
    [col("id", "integer", { pk: true }), col("owner_user_id", "integer", { fk: true })],
    [
      idx("owner_user_id", { name: "score_lists_owner_user_id_idx" }),
      idx("owner_user_id", { name: "one_favorite_per_user", unique: true, partial: true }),
    ],
  );
  assert.ok(!indexDiagnostics(t).has("score_lists_owner_user_id_idx"));
});

test("部分インデックス自身は、より長い index に prefix で含まれても redundant-index にしないこと（制約・別述語）", () => {
  const t = table(
    "score_permissions",
    [col("id", "integer", { pk: true }), col("score_id", "integer", { fk: true })],
    [
      idx("score_id", { name: "one_owner_per_score", unique: true, partial: true }),
      idx("score_id, principal_id", { name: "score_permissions_full" }),
    ],
  );
  assert.ok(!indexDiagnostics(t).has("one_owner_per_score"));
});

test("analyzeSchema は columns / tables / indexes を分けて返すこと", () => {
  const s = {
    tables: [table("logs", [col("user_id", "integer")], [idx("user_id"), idx("user_id", { name: "ix_dup" })])],
    relations: [],
  };
  const a = analyzeSchema(s, "postgres");
  assert.ok(a.tables.has("logs")); // no PK
  assert.ok(codes(a.columns.get("logs.user_id") ?? []).includes("id-no-fk"));
  // exactly one of the two identical indexes is reported redundant (the other kept)
  assert.ok(a.indexes.has("logs::ix_user_id") !== a.indexes.has("logs::ix_dup"));
});

// --- partial index does not cover an FK -----------------------------------------

test("FK の唯一のインデックスが部分インデックスのとき、fk-no-index を出すこと（部分 index は FK をカバーしない）", () => {
  const s = baseSchema({
    postIndexes: [{ name: "ix_fav", columns: "user_id", unique: true, primary: false, partial: true }],
  });
  assert.ok(codes(columnDiagnostics(posts(s), userId(s), s, "postgres")).includes("fk-no-index"));
});

// --- ORM method collision (gated on detected/declared ORM) ----------------------

const ormSchema = (colName: string, orms: string[]) => ({
  tables: [
    table("posts", [col("id", "integer", { pk: true }), col(colName, "varchar")], [idx("id", { primary: true })]),
  ],
  relations: [],
  orms,
});
const ormCol = (s: ReturnType<typeof ormSchema>) => s.tables[0].columns[1];

test("ActiveRecord で type 列があるとき、orm-method-collision を出すこと（STI 衝突。SQL 予約語ではない）", () => {
  const s = ormSchema("type", ["activerecord"]);
  assert.ok(codes(columnDiagnostics(s.tables[0], ormCol(s), s, "postgres")).includes("orm-method-collision"));
});

test("ORM 未検出（orms 空）のとき、衝突警告を出さないこと（推測しない）", () => {
  const s = ormSchema("type", []);
  assert.ok(!codes(columnDiagnostics(s.tables[0], ormCol(s), s, "postgres")).includes("orm-method-collision"));
});

test("id 列はどの ORM でも衝突警告を出さないこと（全 ORM が id を前提）", () => {
  const s = ormSchema("note", ["activerecord", "django", "sequelize"]); // dummy col; check id itself
  assert.ok(
    !codes(columnDiagnostics(s.tables[0], s.tables[0].columns[0], s, "postgres")).includes("orm-method-collision"),
  );
});

test("Django で objects 列は衝突、Drizzle では同じ列が衝突しないこと（ORM 別集合）", () => {
  const dj = ormSchema("objects", ["django"]);
  assert.ok(codes(columnDiagnostics(dj.tables[0], ormCol(dj), dj, "postgres")).includes("orm-method-collision"));
  const dz = ormSchema("objects", ["drizzle"]);
  assert.ok(!codes(columnDiagnostics(dz.tables[0], ormCol(dz), dz, "postgres")).includes("orm-method-collision"));
});

// --- unused-index (live-stats only) --------------------------------------------

// indexDiagnostics returns a Map<indexName, Diagnostic[]>; collect the codes for
// one index name.
const idxCodes = (m: Map<string, { code: string }[]>, name: string) => (m.get(name) ?? []).map((d) => d.code);

test("十分に読み取られたテーブルで idx_scan が 0 の二次インデックスのとき、unused-index を出すこと", () => {
  const tb = table(
    "posts",
    [col("id", "integer", { pk: true })],
    [idx("id", { primary: true, name: "posts_pkey", scans: 5 }), idx("author", { name: "posts_author_idx", scans: 0 })],
    5000,
  );
  assert.deepEqual(idxCodes(indexDiagnostics(tb), "posts_author_idx"), ["unused-index"]);
});

test("テーブルの読み取りが閾値未満（新規/運用前）のとき、idx_scan=0 でも unused-index を出さないこと（フレッシュなDBで誤発火しない）", () => {
  const tb = table(
    "posts",
    [col("id", "integer", { pk: true })],
    [idx("id", { primary: true, name: "posts_pkey", scans: 0 }), idx("author", { name: "posts_author_idx", scans: 0 })],
    3,
  ); // barely read → cannot conclude the index is unused
  assert.ok(!idxCodes(indexDiagnostics(tb), "posts_author_idx").includes("unused-index"));
});

test("reads が未定義（オフライン/再構成）のとき、unused-index を出さないこと", () => {
  const tb = table("posts", [col("id", "integer", { pk: true })], [idx("author", { name: "a_idx", scans: 0 })]);
  assert.ok(!idxCodes(indexDiagnostics(tb), "a_idx").includes("unused-index"));
});

test("scans が未定義（オフライン/再構成）のとき、unused-index を出さないこと（0=未使用と偽らない）", () => {
  const tb = table("posts", [col("id", "integer", { pk: true })], [idx("author", { name: "a_idx" })], 5000);
  assert.ok(!idxCodes(indexDiagnostics(tb), "a_idx").includes("unused-index"));
});

test("主キー・UNIQUE を支えるインデックスは idx_scan が 0 でも unused-index を出さないこと（正しさのため必要）", () => {
  const tb = table(
    "u",
    [col("id", "integer", { pk: true })],
    [
      idx("id", { primary: true, name: "u_pkey", scans: 0 }),
      idx("email", { unique: true, name: "u_email_key", scans: 0 }),
    ],
    5000,
  );
  assert.deepEqual(idxCodes(indexDiagnostics(tb), "u_pkey"), []);
  assert.deepEqual(idxCodes(indexDiagnostics(tb), "u_email_key"), []);
});

test("unused-index のメッセージにテーブルの読み取り回数を含めること", () => {
  const tb = table("posts", [col("id", "integer", { pk: true })], [idx("author", { name: "a_idx", scans: 0 })], 1234);
  const d = (indexDiagnostics(tb).get("a_idx") ?? []).find((x) => x.code === "unused-index");
  assert.equal(d?.vars.reads, "1234");
});

test("冗長かつ未使用なインデックスのとき、両方の警告を併記すること", () => {
  const tb = table(
    "posts",
    [col("id", "integer", { pk: true })],
    [
      idx("a, b", { name: "ab_idx", scans: 9 }),
      idx("a", { name: "a_idx", scans: 0 }), // prefix of ab_idx → redundant, and unused
    ],
    5000,
  );
  assert.deepEqual(idxCodes(indexDiagnostics(tb), "a_idx").sort(), ["redundant-index", "unused-index"]);
});

// --- snapshot-fk (history row → mutable master) --------------------------------

const recordSchema = (tableName: string, fkCol: string, toTable = "addresses") => ({
  tables: [
    table(tableName, [col("id", "integer", { pk: true }), col(fkCol, "integer", { fk: true })], [idx(fkCol)]),
    table(toTable, [col("id", "integer", { pk: true })], [idx("id", { primary: true })]),
  ],
  relations: [{ fromTable: tableName, fromColumn: fkCol, toTable, toColumn: "id" }],
});
const recCol = (s: ReturnType<typeof recordSchema>) => s.tables[0].columns[1];

test("注文表が shipping_address_id で住所マスタへ FK を張るとき、snapshot-fk を出すこと", () => {
  const s = recordSchema("orders", "shipping_address_id");
  assert.ok(codes(columnDiagnostics(s.tables[0], recCol(s), s, "postgres")).includes("snapshot-fk"));
});

test("注文明細が price_id で価格マスタへ FK を張るとき、snapshot-fk を出すこと", () => {
  const s = recordSchema("order_items", "price_id", "prices");
  assert.ok(codes(columnDiagnostics(s.tables[0], recCol(s), s, "postgres")).includes("snapshot-fk"));
});

test("履歴表（*_history 接尾辞）でも snapshot-fk を出すこと", () => {
  const s = recordSchema("subscription_history", "rate_id", "rates");
  assert.ok(codes(columnDiagnostics(s.tables[0], recCol(s), s, "postgres")).includes("snapshot-fk"));
});

test("注文表でも customer_id（エンティティ参照）には snapshot-fk を出さないこと（住所/価格だけが対象）", () => {
  const s = recordSchema("orders", "customer_id", "customers");
  assert.ok(!codes(columnDiagnostics(s.tables[0], recCol(s), s, "postgres")).includes("snapshot-fk"));
});

test("履歴/記録でない表（users.address_id）には snapshot-fk を出さないこと", () => {
  const s = recordSchema("users", "address_id");
  assert.ok(!codes(columnDiagnostics(s.tables[0], recCol(s), s, "postgres")).includes("snapshot-fk"));
});

// --- log-table-indexes (static counterpart to unused-index) --------------------

test("ログ表に削除可能な二次インデックスが閾値以上あるとき、log-table-indexes を出すこと", () => {
  const tb = table(
    "audit_log",
    [col("id", "integer", { pk: true })],
    [idx("id", { primary: true }), idx("actor"), idx("action"), idx("created_at")],
  );
  assert.ok(codes(tableDiagnostics(tb, "postgres")).includes("log-table-indexes"));
});

test("ログ的でない表は二次インデックスが多くても log-table-indexes を出さないこと", () => {
  const tb = table(
    "users",
    [col("id", "integer", { pk: true })],
    [idx("id", { primary: true }), idx("a"), idx("b"), idx("c")],
  );
  assert.ok(!codes(tableDiagnostics(tb, "postgres")).includes("log-table-indexes"));
});

test("ログ表でも主キー・UNIQUE は数えず、削除可能な二次が閾値未満なら出さないこと", () => {
  const tb = table(
    "events",
    [col("id", "integer", { pk: true })],
    [idx("id", { primary: true }), idx("token", { unique: true }), idx("kind")],
  );
  assert.ok(!codes(tableDiagnostics(tb, "postgres")).includes("log-table-indexes"));
});
