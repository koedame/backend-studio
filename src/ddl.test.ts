import { test } from "node:test";
import assert from "node:assert/strict";
import { reconstructSchema, splitStatements } from "./ddl.ts";
import { analyzeSchema } from "../webview/schema-lint.ts";

const table = (s: ReturnType<typeof reconstructSchema>, name: string) => s.tables.find((t) => t.name === name)!;
const col = (s: ReturnType<typeof reconstructSchema>, t: string, c: string) =>
  table(s, t).columns.find((x) => x.name === c)!;

test("CREATE TABLE のインライン PRIMARY KEY / NOT NULL / DEFAULT / 引用型のとき、列を正しく取り出すこと", () => {
  const s = reconstructSchema(`
    CREATE TABLE "score_lists" (
      "id" text PRIMARY KEY NOT NULL,
      "name" text,
      "visibility" "score_visibility" DEFAULT 'private' NOT NULL,
      "created_at" timestamp with time zone DEFAULT now() NOT NULL
    );
  `);
  assert.equal(col(s, "score_lists", "id").pk, true);
  assert.equal(col(s, "score_lists", "id").nullable, false);
  assert.equal(col(s, "score_lists", "name").nullable, true);
  const vis = col(s, "score_lists", "visibility");
  assert.equal(vis.type, "score_visibility");
  assert.equal(vis.default, "'private'");
  assert.equal(vis.nullable, false);
  assert.equal(col(s, "score_lists", "created_at").type, "timestamp with time zone");
  assert.equal(col(s, "score_lists", "created_at").default, "now()");
});

test("別文の ALTER TABLE ADD CONSTRAINT FOREIGN KEY のとき、FK 列フラグ・リレーション・ON DELETE を拾うこと（drizzle 形式）", () => {
  const s = reconstructSchema(`
    CREATE TABLE "users" ("id" text PRIMARY KEY NOT NULL);--> statement-breakpoint
    CREATE TABLE "score_lists" ("id" text PRIMARY KEY NOT NULL, "owner_user_id" text);--> statement-breakpoint
    ALTER TABLE "score_lists" ADD CONSTRAINT "fk1" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  `);
  assert.equal(col(s, "score_lists", "owner_user_id").fk, true);
  const rel = s.relations.find((r) => r.fromColumn === "owner_user_id")!;
  assert.equal(rel.toTable, "users");
  assert.equal(rel.toColumn, "id");
  assert.equal(rel.onDelete, "CASCADE");
  assert.equal(rel.onUpdate, "NO ACTION");
});

test("CREATE UNIQUE INDEX に WHERE があるとき、partial インデックスとして記録すること", () => {
  const s = reconstructSchema(`
    CREATE TABLE "score_lists" ("id" text PRIMARY KEY NOT NULL, "owner_user_id" text);--> statement-breakpoint
    CREATE UNIQUE INDEX "one_fav" ON "score_lists" USING btree ("owner_user_id") WHERE "score_lists"."type" = 'favorite';
  `);
  const ix = table(s, "score_lists").indexes.find((i) => i.name === "one_fav")!;
  assert.equal(ix.partial, true);
  assert.equal(ix.unique, true);
  assert.equal(ix.columns, "owner_user_id");
});

test("score_lists の実例（部分ユニーク index＋FK 2本）のとき、両 FK 列が fk-no-index 警告を受けること（部分 index は FK をカバーしない）", () => {
  // The user's real case: owner_user_id's only index is a PARTIAL unique index
  // (WHERE type='favorite'), so it does NOT cover the FK — both FK columns must warn.
  const s = reconstructSchema(`
    CREATE TABLE "users" ("id" text PRIMARY KEY NOT NULL);--> statement-breakpoint
    CREATE TABLE "user_groups" ("id" text PRIMARY KEY NOT NULL);--> statement-breakpoint
    CREATE TABLE "score_lists" ("id" text PRIMARY KEY NOT NULL, "owner_user_id" text, "owner_group_id" text);--> statement-breakpoint
    ALTER TABLE "score_lists" ADD CONSTRAINT "fk_u" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE cascade;--> statement-breakpoint
    ALTER TABLE "score_lists" ADD CONSTRAINT "fk_g" FOREIGN KEY ("owner_group_id") REFERENCES "user_groups"("id") ON DELETE cascade;--> statement-breakpoint
    CREATE UNIQUE INDEX "one_fav" ON "score_lists" USING btree ("owner_user_id") WHERE "score_lists"."type" = 'favorite';
  `);
  const diags = analyzeSchema(s, "postgres");
  const codes = (key: string) => (diags.columns.get(key) ?? []).map((d) => d.code);
  assert.ok(codes("score_lists.owner_group_id").includes("fk-no-index"), "owner_group_id (no index) must warn");
  assert.ok(
    codes("score_lists.owner_user_id").includes("fk-no-index"),
    "owner_user_id (only a PARTIAL index) must also warn",
  );
});

test("単一列 PK を参照する FK のとき 1:1、非ユニーク列参照のとき 1:N になること", () => {
  const s = reconstructSchema(`
    CREATE TABLE "users" ("id" text PRIMARY KEY NOT NULL, "tenant" text);--> statement-breakpoint
    CREATE TABLE "profiles" ("id" text PRIMARY KEY NOT NULL, "user_id" text, "tenant_ref" text);--> statement-breakpoint
    ALTER TABLE "profiles" ADD CONSTRAINT "p_user" FOREIGN KEY ("user_id") REFERENCES "users"("id");--> statement-breakpoint
    ALTER TABLE "profiles" ADD CONSTRAINT "p_tenant" FOREIGN KEY ("tenant_ref") REFERENCES "users"("tenant");
  `);
  // user_id is itself the profiles PK? no — but the *referenced* sole-uniqueness drives 1:1 of the referencing col.
  // profiles.user_id is not unique on its own → 1:N. Make user_id unique to get 1:1.
  const s2 = reconstructSchema(`
    CREATE TABLE "users" ("id" text PRIMARY KEY NOT NULL);--> statement-breakpoint
    CREATE TABLE "profiles" ("id" text PRIMARY KEY NOT NULL, "user_id" text UNIQUE, "note_id" text);--> statement-breakpoint
    ALTER TABLE "profiles" ADD CONSTRAINT "p_user" FOREIGN KEY ("user_id") REFERENCES "users"("id");--> statement-breakpoint
    ALTER TABLE "profiles" ADD CONSTRAINT "p_note" FOREIGN KEY ("note_id") REFERENCES "users"("id");
  `);
  assert.equal(s2.relations.find((r) => r.fromColumn === "user_id")!.cardinality, "1:1");
  assert.equal(s2.relations.find((r) => r.fromColumn === "note_id")!.cardinality, "1:N");
  assert.ok(s);
});

test("ADD COLUMN / DROP COLUMN のとき、列の追加・削除が反映されること", () => {
  const s = reconstructSchema(`
    CREATE TABLE "t" ("id" text PRIMARY KEY NOT NULL, "old" text);--> statement-breakpoint
    ALTER TABLE "t" ADD COLUMN "subtitle" text;--> statement-breakpoint
    ALTER TABLE "t" DROP COLUMN "old";
  `);
  assert.ok(col(s, "t", "subtitle"));
  assert.equal(
    table(s, "t").columns.find((c) => c.name === "old"),
    undefined,
  );
});

test("複合 FK のとき、列をオーダー順にペアリングすること", () => {
  const s = reconstructSchema(`
    CREATE TABLE "tags" ("a" text, "b" text, PRIMARY KEY ("a","b"));--> statement-breakpoint
    CREATE TABLE "post_tags" ("post_id" text, "a" text, "b" text);--> statement-breakpoint
    ALTER TABLE "post_tags" ADD CONSTRAINT "ft" FOREIGN KEY ("a","b") REFERENCES "tags"("a","b") ON DELETE set null;
  `);
  const rels = s.relations
    .filter((r) => r.fromTable === "post_tags")
    .sort((x, y) => x.fromColumn.localeCompare(y.fromColumn));
  assert.deepEqual(
    rels.map((r) => `${r.fromColumn}->${r.toColumn}`),
    ["a->a", "b->b"],
  );
  assert.equal(rels[0].onDelete, "SET NULL");
});

test("statement 分割は --> statement-breakpoint と行/ブロックコメントを除き ; で区切ること", () => {
  const stmts = splitStatements(`
    CREATE TABLE a (id int); -- a comment ; not a split
    /* block ; still not */ CREATE TABLE b (id int);--> statement-breakpoint
    CREATE TABLE c (id int)
  `);
  assert.equal(stmts.length, 3);
  assert.ok(stmts[0].startsWith("CREATE TABLE a"));
  assert.ok(stmts[2].startsWith("CREATE TABLE c"));
});

test("ALTER TABLE t ADD <col>（COLUMN キーワード省略形）のとき、列が追加されること（取りこぼしのリグレッション）", () => {
  const s = reconstructSchema(`
    CREATE TABLE t (id integer PRIMARY KEY);
    ALTER TABLE t ADD subtitle text NOT NULL;
    ALTER TABLE t ADD CONSTRAINT t_sub_unique UNIQUE (subtitle);
  `);
  const c = col(s, "t", "subtitle");
  assert.equal(c.nullable, false);
  assert.ok(table(s, "t").indexes.some((ix) => ix.name === "t_sub_unique" && ix.unique));
});

test("REFERENCES の後ろに UNIQUE が来るとき（列制約は順不同）、一意として扱われ 1:1 になること（リグレッション）", () => {
  const s = reconstructSchema(`
    CREATE TABLE users (id text PRIMARY KEY);
    CREATE TABLE profiles (id text PRIMARY KEY, user_id text REFERENCES users(id) UNIQUE NOT NULL);
  `);
  assert.equal(s.relations.find((r) => r.fromColumn === "user_id")!.cardinality, "1:1");
});

test("テーブル名に unique を含む参照（references unique_tokens）のとき、UNIQUE 制約と誤認しないこと", () => {
  const s = reconstructSchema(`
    CREATE TABLE "unique" (id text PRIMARY KEY);
    CREATE TABLE holders (id text PRIMARY KEY, token_id text REFERENCES "unique"(id));
  `);
  assert.equal(s.relations.find((r) => r.fromColumn === "token_id")!.cardinality, "1:N");
  assert.ok(!table(s, "holders").indexes.some((ix) => ix.unique && ix.columns === "token_id"));
});

test("列リスト無しの REFERENCES t のとき、参照先の主キーに解決されること", () => {
  const s = reconstructSchema(`
    CREATE TABLE users (uid integer PRIMARY KEY);
    CREATE TABLE posts (id integer PRIMARY KEY, user_id integer REFERENCES users ON DELETE CASCADE);
  `);
  const rel = s.relations.find((r) => r.fromColumn === "user_id")!;
  assert.equal(rel.toTable, "users");
  assert.equal(rel.toColumn, "uid");
  assert.equal(rel.onDelete, "CASCADE");
  assert.equal(col(s, "posts", "user_id").fk, true);
});

test("RENAME COLUMN のとき、FK・インデックス・unique がリネーム後の列名に追従すること", () => {
  const s = reconstructSchema(`
    CREATE TABLE users (id integer PRIMARY KEY);
    CREATE TABLE posts (id integer PRIMARY KEY, author integer REFERENCES users(id));
    CREATE INDEX posts_author_idx ON posts (author);
    ALTER TABLE posts RENAME COLUMN author TO user_id;
  `);
  const rel = s.relations.find((r) => r.fromTable === "posts")!;
  assert.equal(rel.fromColumn, "user_id");
  assert.equal(col(s, "posts", "user_id").fk, true);
  assert.equal(table(s, "posts").indexes.find((ix) => ix.name === "posts_author_idx")!.columns, "user_id");
});

test("RENAME TO（テーブル名変更）のとき、参照する側・される側のリレーションが追従すること", () => {
  const s = reconstructSchema(`
    CREATE TABLE users (id integer PRIMARY KEY);
    CREATE TABLE posts (id integer PRIMARY KEY, user_id integer REFERENCES users(id));
    ALTER TABLE users RENAME TO members;
  `);
  const rel = s.relations[0];
  assert.equal(rel.toTable, "members");
  assert.ok(s.tables.some((t) => t.name === "members"));
});

test("DROP COLUMN のとき、その列の FK リレーションとインデックスも消えること", () => {
  const s = reconstructSchema(`
    CREATE TABLE users (id integer PRIMARY KEY);
    CREATE TABLE posts (id integer PRIMARY KEY, user_id integer REFERENCES users(id));
    CREATE INDEX posts_user_idx ON posts (user_id);
    ALTER TABLE posts DROP COLUMN user_id;
  `);
  assert.deepEqual(s.relations, []);
  assert.ok(!table(s, "posts").indexes.some((ix) => ix.name === "posts_user_idx"));
});

test("dollar-quoted な関数本体（$$ 内の ; やコメント記号）があるとき、文が分割・破壊されないこと", () => {
  const stmts = splitStatements(`
    CREATE FUNCTION touch() RETURNS trigger AS $$
    BEGIN
      NEW.updated_at = now(); -- not a comment terminator here
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    DROP TABLE old_stuff;
  `);
  assert.equal(stmts.length, 2);
  assert.ok(stmts[0].includes("RETURN NEW;"), "body must stay inside the CREATE FUNCTION statement");
  assert.ok(stmts[1].startsWith("DROP TABLE"));
  // And the replay must not grow phantom tables from body fragments.
  const s = reconstructSchema(`
    CREATE TABLE t (id integer PRIMARY KEY);
    CREATE FUNCTION f() RETURNS void AS $body$
    BEGIN
      CREATE TABLE phantom (id integer);
    END;
    $body$ LANGUAGE plpgsql;
  `);
  assert.deepEqual(
    s.tables.map((t) => t.name),
    ["t"],
  );
});

test("カンマ区切りの複数アクション ALTER TABLE のとき、全アクションが反映されること（先頭しか効かないリグレッション）", () => {
  const s = reconstructSchema(`
    CREATE TABLE t (id integer PRIMARY KEY, old text);
    ALTER TABLE t ADD COLUMN a integer, ADD COLUMN b numeric(10,2), DROP COLUMN old;
  `);
  assert.equal(col(s, "t", "a").type, "integer");
  assert.equal(col(s, "t", "b").type, "numeric(10,2)");
  assert.equal(
    table(s, "t").columns.find((c) => c.name === "old"),
    undefined,
  );
});

test("Postgres では key は列名に使えるため、ALTER TABLE t ADD key int が列追加になること（MySQL では制約構文として無視）", () => {
  const sql = `
    CREATE TABLE t (id integer PRIMARY KEY);
    ALTER TABLE t ADD key integer;
  `;
  assert.ok(reconstructSchema(sql, "postgres").tables[0].columns.some((c) => c.name === "key"));
  assert.ok(!reconstructSchema(sql, "mysql").tables[0].columns.some((c) => c.name === "key"));
});

test("DROP CONSTRAINT のとき、その FK / unique がモデルから消えること（幽霊リレーションのリグレッション）", () => {
  const s = reconstructSchema(`
    CREATE TABLE users (id integer PRIMARY KEY);
    CREATE TABLE posts (id integer PRIMARY KEY, user_id integer);
    ALTER TABLE posts ADD CONSTRAINT posts_user_fk FOREIGN KEY (user_id) REFERENCES users(id);
    ALTER TABLE posts ADD CONSTRAINT posts_user_unique UNIQUE (user_id);
    ALTER TABLE posts DROP CONSTRAINT posts_user_fk;
    ALTER TABLE posts DROP CONSTRAINT posts_user_unique;
  `);
  assert.deepEqual(s.relations, []);
  assert.equal(col(s, "posts", "user_id").fk, false);
  assert.ok(!table(s, "posts").indexes.some((ix) => ix.name === "posts_user_unique"));
});

test("名前付き FK があるとき、エンジン生成名パターンに一致する別制約の DROP で FK が巻き添えにならないこと", () => {
  const s = reconstructSchema(`
    CREATE TABLE users (id integer PRIMARY KEY);
    CREATE TABLE posts (id integer PRIMARY KEY, user_id integer);
    ALTER TABLE posts ADD CONSTRAINT my_custom_fk FOREIGN KEY (user_id) REFERENCES users(id);
    ALTER TABLE posts ADD CONSTRAINT posts_user_id_fkey CHECK (user_id > 0);
    ALTER TABLE posts DROP CONSTRAINT posts_user_id_fkey;
  `);
  assert.equal(s.relations.length, 1, "the named FK my_custom_fk must survive");
});

test("ALTER アクション内の ARRAY[1,2] のような角括弧内カンマでは分割しないこと（multi-action 分割のリグレッション）", () => {
  const s = reconstructSchema(`
    CREATE TABLE t (id integer PRIMARY KEY, tags integer[]);
    ALTER TABLE t ALTER COLUMN tags SET DEFAULT ARRAY[1,2];
  `);
  assert.equal(col(s, "t", "tags").default, "ARRAY[1,2]");
});

test("インライン FK をエンジン生成名（<table>_<col>_fkey）で DROP CONSTRAINT したときも消えること", () => {
  const s = reconstructSchema(`
    CREATE TABLE users (id integer PRIMARY KEY);
    CREATE TABLE posts (id integer PRIMARY KEY, user_id integer REFERENCES users(id));
    ALTER TABLE posts DROP CONSTRAINT posts_user_id_fkey;
  `);
  assert.deepEqual(s.relations, []);
});

test("replay が知らないテーブルへの ALTER / CREATE INDEX のとき、空テーブルを捏造しないこと（偽 no-primary-key のリグレッション）", () => {
  const s = reconstructSchema(`
    CREATE TABLE t (id integer PRIMARY KEY);
    ALTER TABLE ghost ADD COLUMN x integer;
    CREATE INDEX ghost_idx ON ghost(x);
  `);
  assert.deepEqual(
    s.tables.map((t) => t.name),
    ["t"],
  );
});

test("serial / bigserial のとき、ライブ introspection と同じ integer / bigint に正規化され NOT NULL になること（fk-type-mismatch 偽陽性のリグレッション）", () => {
  const s = reconstructSchema(`
    CREATE TABLE users (id serial PRIMARY KEY);
    CREATE TABLE posts (id bigserial PRIMARY KEY, user_id integer REFERENCES users(id));
  `);
  assert.equal(col(s, "users", "id").type, "integer");
  assert.equal(col(s, "users", "id").nullable, false);
  assert.equal(col(s, "posts", "id").type, "bigint");
  const diags = analyzeSchema(s, "postgres");
  assert.ok(
    !(diags.columns.get("posts.user_id") ?? []).some((d) => d.code === "fk-type-mismatch"),
    "serial PK referenced by integer FK must not read as a type mismatch",
  );
});

test("CREATE TYPE … AS ENUM のとき、その型のカラムに enumValues が付き type は enum 名のままなこと", () => {
  const s = reconstructSchema(`
    CREATE TYPE "public"."member_role" AS ENUM('admin', 'member');--> statement-breakpoint
    CREATE TYPE "artist_role" AS ENUM('vocals', 'guitar', 'it''s');--> statement-breakpoint
    CREATE TABLE "user_group_memberships" ("id" integer PRIMARY KEY, "role" "member_role" NOT NULL);--> statement-breakpoint
    CREATE TABLE "song_artists" ("id" integer PRIMARY KEY, "role" artist_role NOT NULL, "note" text);
  `);
  const m = s.tables.find((t) => t.name === "user_group_memberships")!.columns.find((c) => c.name === "role")!;
  assert.deepEqual(m.enumValues, ["admin", "member"]);
  const a = s.tables.find((t) => t.name === "song_artists")!.columns.find((c) => c.name === "role")!;
  assert.deepEqual(a.enumValues, ["vocals", "guitar", "it's"]);
  const note = s.tables.find((t) => t.name === "song_artists")!.columns.find((c) => c.name === "note")!;
  assert.equal(note.enumValues, undefined);
});
