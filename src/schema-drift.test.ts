import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canonType,
  diffSchema,
  drizzleSnapshotToSchema,
  prismaSchemaToSchema,
  isUnmanagedTrackingTable,
  type DriftSchema,
} from "./schema-drift.ts";

test("型エイリアスを正規化し、等価な型は同じ正準型になること", () => {
  assert.equal(canonType("serial"), "integer");
  assert.equal(canonType("int4"), "integer");
  assert.equal(canonType("varchar(255)"), "character varying");
  assert.equal(canonType("character varying"), "character varying");
  assert.equal(canonType("timestamptz"), "timestamp with time zone");
  assert.equal(canonType("timestamp with time zone"), "timestamp with time zone");
  assert.equal(canonType("numeric(10,2)"), "numeric");
});

test("認識できない型（enum・配列・独自型）は null を返すこと", () => {
  assert.equal(canonType("USER-DEFINED"), null);
  assert.equal(canonType("integer[]"), null);
  assert.equal(canonType("my_custom_domain"), null);
});

const decl: DriftSchema = [
  {
    name: "users",
    columns: [
      { name: "id", type: "serial", nullable: false },
      { name: "email", type: "varchar(255)", nullable: false },
      { name: "created_at", type: "timestamptz", nullable: false },
    ],
  },
  {
    name: "posts",
    columns: [
      { name: "id", type: "serial", nullable: false },
      { name: "title", type: "text", nullable: false },
    ],
  },
];

test("等価な型・null可否が一致する場合は差分なしになること（serial≡integer 等で偽陽性を出さない）", () => {
  const actual: DriftSchema = [
    {
      name: "users",
      columns: [
        { name: "id", type: "integer", nullable: false },
        { name: "email", type: "character varying", nullable: false },
        { name: "created_at", type: "timestamp with time zone", nullable: false },
      ],
    },
    {
      name: "posts",
      columns: [
        { name: "id", type: "integer", nullable: false },
        { name: "title", type: "text", nullable: false },
      ],
    },
  ];
  assert.deepEqual(diffSchema(decl, actual), []);
});

test("DBに無い宣言テーブルを missing-table、宣言に無いDBテーブルを extra-table とすること", () => {
  const actual: DriftSchema = [
    {
      name: "posts",
      columns: [
        { name: "id", type: "integer", nullable: false },
        { name: "title", type: "text", nullable: false },
      ],
    },
    { name: "legacy_sessions", columns: [{ name: "id", type: "integer", nullable: false }] },
  ];
  const drifts = diffSchema(decl, actual);
  assert.ok(drifts.some((d) => d.kind === "missing-table" && d.table === "users"));
  assert.ok(drifts.some((d) => d.kind === "extra-table" && d.table === "legacy_sessions"));
});

test("カラムの欠落・余分・型不一致・null可否不一致を検出すること", () => {
  const actual: DriftSchema = [
    {
      name: "users",
      columns: [
        { name: "id", type: "integer", nullable: false },
        // email missing → missing-column
        { name: "created_at", type: "date", nullable: false }, // type-mismatch (timestamptz vs date)
        { name: "extra_col", type: "text", nullable: false }, // extra-column
      ],
    },
    {
      name: "posts",
      columns: [
        { name: "id", type: "integer", nullable: false },
        { name: "title", type: "text", nullable: true }, // nullable-mismatch (declared NOT NULL)
      ],
    },
  ];
  const drifts = diffSchema(decl, actual);
  assert.ok(drifts.some((d) => d.kind === "missing-column" && d.table === "users" && d.column === "email"));
  assert.ok(drifts.some((d) => d.kind === "extra-column" && d.table === "users" && d.column === "extra_col"));
  assert.ok(
    drifts.some(
      (d) =>
        d.kind === "type-mismatch" && d.column === "created_at" && d.declared === "timestamptz" && d.actual === "date",
    ),
  );
  assert.ok(
    drifts.some(
      (d) => d.kind === "nullable-mismatch" && d.column === "title" && d.declared === "NOT NULL" && d.actual === "NULL",
    ),
  );
});

test("認識できない型同士は型不一致として報告しないこと（enum の偽陽性回避）", () => {
  const d: DriftSchema = [{ name: "t", columns: [{ name: "status", type: "user_status", nullable: false }] }];
  const a: DriftSchema = [{ name: "t", columns: [{ name: "status", type: "USER-DEFINED", nullable: false }] }];
  assert.deepEqual(diffSchema(d, a), []);
});

// Spec (prisma): the declared source is schema.prisma (the Prisma DSL). The
// adapter maps model→table, field→column, and prisma/native types to Postgres
// types so the same diff core works as for drizzle.

test("prisma の model を、@@map があればそのテーブル名・無ければモデル名で正規化すること", () => {
  const out = prismaSchemaToSchema(`
    model User {
      id Int @id
      @@map("users")
    }
    model Tag {
      id Int @id
    }
  `);
  assert.deepEqual(out.map((t) => t.name).sort(), ["Tag", "users"]);
});

test("prisma のフィールドを、@map があればそのカラム名・? は nullable・@db ネイティブ型を Postgres 型に写すこと", () => {
  const [t] = prismaSchemaToSchema(`
    model User {
      id        Int      @id
      email     String   @db.VarChar(255)
      name      String?
      createdAt DateTime @map("created_at") @db.Timestamptz(6)
      bio       String
    }
  `);
  assert.deepEqual(t.columns, [
    { name: "id", type: "integer", nullable: false },
    { name: "email", type: "varchar", nullable: false },
    { name: "name", type: "text", nullable: true },
    { name: "created_at", type: "timestamptz", nullable: false },
    { name: "bio", type: "text", nullable: false },
  ]);
});

test("prisma のスカラー型は @db 指定が無いとき Postgres 既定型に写り、canonType で実DBと一致すること", () => {
  const [t] = prismaSchemaToSchema(`
    model M {
      a Int
      b BigInt
      c Boolean
      d Float
      e Decimal
      f DateTime
      g Json
      h Bytes
    }
  `);
  // Declared → canonical must equal what introspection's data_type canonicalizes to.
  const want: Record<string, string> = {
    a: "integer",
    b: "bigint",
    c: "boolean",
    d: "double precision",
    e: "numeric",
    f: "timestamp without time zone",
    g: "jsonb",
    h: "bytea",
  };
  for (const c of t.columns) assert.equal(canonType(c.type), want[c.name], `${c.name}: ${c.type}`);
});

test("prisma のリレーションフィールド（モデル型・@relation）は列に含めず、スカラFK列だけ残すこと", () => {
  const out = prismaSchemaToSchema(`
    model User {
      id    Int    @id
      posts Post[]
    }
    model Post {
      id       Int  @id
      authorId Int
      author   User @relation(fields: [authorId], references: [id])
    }
  `);
  const post = out.find((t) => t.name === "Post")!;
  assert.deepEqual(
    post.columns.map((c) => c.name),
    ["id", "authorId"],
  );
  const user = out.find((t) => t.name === "User")!;
  assert.deepEqual(
    user.columns.map((c) => c.name),
    ["id"],
  );
});

test("prisma の enum 型カラム・配列カラムは列として残しつつ、型は比較対象外（canonType=null）になること", () => {
  const [t] = prismaSchemaToSchema(`
    enum Role { USER ADMIN }
    model M {
      role Role
      tags String[]
    }
  `);
  assert.deepEqual(
    t.columns.map((c) => [c.name, c.nullable]),
    [
      ["role", false],
      ["tags", false],
    ],
  );
  for (const c of t.columns) assert.equal(canonType(c.type), null, c.name);
});

test("prisma の // コメント・@@index 等のブロック属性・@ignore フィールドは列にしないこと", () => {
  const [t] = prismaSchemaToSchema(`
    model M {
      id   Int  @id
      // a comment line
      name String // trailing comment
      secret String @ignore
      @@index([name])
      @@unique([id, name])
    }
  `);
  assert.deepEqual(
    t.columns.map((c) => c.name),
    ["id", "name"],
  );
});

test("prisma で解析した宣言スキーマを実DBスキーマと突合すると、欠落・余分・null可否の差分が出ること", () => {
  const declared = prismaSchemaToSchema(`
    model User {
      id    Int     @id
      email String  @db.VarChar(255)
      bio   String?
      @@map("users")
    }
  `);
  const actual: DriftSchema = [
    {
      name: "users",
      columns: [
        { name: "id", type: "integer", nullable: false },
        // email missing → missing-column
        { name: "bio", type: "text", nullable: false }, // declared nullable, DB NOT NULL → nullable-mismatch
        { name: "legacy", type: "text", nullable: true }, // extra-column
      ],
    },
  ];
  const drifts = diffSchema(declared, actual);
  assert.ok(drifts.some((d) => d.kind === "missing-column" && d.column === "email"));
  assert.ok(drifts.some((d) => d.kind === "extra-column" && d.column === "legacy"));
  assert.ok(drifts.some((d) => d.kind === "nullable-mismatch" && d.column === "bio"));
  // email's varchar(255) must NOT read as a type drift against the DB's "character varying".
  assert.equal(
    diffSchema(
      [
        {
          name: "users",
          columns: [
            {
              name: "email",
              type: prismaSchemaToSchema(`model U { email String @db.VarChar(255) @@map("users") }`)[0].columns[0].type,
              nullable: false,
            },
          ],
        },
      ],
      [{ name: "users", columns: [{ name: "email", type: "character varying", nullable: false }] }],
    ).length,
    0,
  );
});

test("prisma の view ブロックは宣言テーブルにしないこと（ビューは列がすべて nullable と報告され drift 対象外・host も DB ビューを除外する）", () => {
  const out = prismaSchemaToSchema(`
    model User {
      id    Int    @id
      posts Post[]
    }
    view ActiveUser {
      id    Int
      email String
      @@map("active_users")
    }
  `);
  assert.deepEqual(
    out.map((t) => t.name),
    ["User"],
  );
  assert.equal(
    out.find((t) => t.name === "active_users" || t.name === "ActiveUser"),
    undefined,
  );
});

test("prisma で型が view 名のフィールドはリレーション扱いで列にせず、view 自体も宣言テーブルにしないこと", () => {
  const out = prismaSchemaToSchema(`
    view Summary {
      id Int
    }
    model Report {
      id        Int     @id
      summaryId Int
      summary   Summary @relation(fields: [summaryId], references: [id])
    }
  `);
  assert.deepEqual(
    out.map((t) => t.name),
    ["Report"],
  ); // view Summary not declared
  const report = out.find((t) => t.name === "Report")!;
  assert.deepEqual(
    report.columns.map((c) => c.name),
    ["id", "summaryId"],
  );
});

test("prisma の nullable 判定が、括弧つき型 Unsupported(...)? や @default を挟んでも正しいこと（list は非 null）", () => {
  const [t] = prismaSchemaToSchema(`
    model M {
      a String?  @default("x")
      b String   @default("y")
      c Unsupported("geometry(Point, 4326)")?
      d Int[]
      e String?
    }
  `);
  assert.deepEqual(
    t.columns.map((c) => [c.name, c.nullable]),
    [
      ["a", true],
      ["b", false],
      ["c", true],
      ["d", false],
      ["e", true],
    ],
  );
});

test("prisma の @@schema が public でないモデルは、introspection が public 限定なので宣言から除外すること（phantom missing-table 回避）", () => {
  const out = prismaSchemaToSchema(`
    model PublicThing {
      id Int @id
      @@schema("public")
    }
    model AuthThing {
      id Int @id
      @@schema("auth")
    }
  `);
  assert.deepEqual(
    out.map((t) => t.name),
    ["PublicThing"],
  );
});

test("isUnmanagedTrackingTable は、追跡テーブルと prisma の _ 接頭辞テーブル（_prisma_migrations・暗黙 m2m _AToB）だけを除外対象とすること", () => {
  // prisma: _prisma_migrations と暗黙 m2m 結合テーブルはモデルに無い＝除外。
  assert.equal(isUnmanagedTrackingTable("_prisma_migrations", "prisma", "_prisma_migrations"), true);
  assert.equal(isUnmanagedTrackingTable("_CategoryToPost", "prisma", "_prisma_migrations"), true);
  assert.equal(isUnmanagedTrackingTable("users", "prisma", "_prisma_migrations"), false);
  // 非 prisma では _ 接頭辞を勝手に除外しない（追跡テーブル名の一致のみ）。
  assert.equal(isUnmanagedTrackingTable("schema_migrations", "dbmate", "schema_migrations"), true);
  assert.equal(isUnmanagedTrackingTable("_audit", "dbmate", "schema_migrations"), false);
});

test("drizzle スナップショットを共通スキーマ形に正規化すること（public. 接頭辞除去・notNull→nullable 反転）", () => {
  const snap = {
    version: "7",
    dialect: "postgresql",
    tables: {
      "public.users": {
        name: "users",
        columns: {
          id: { name: "id", type: "serial", primaryKey: true, notNull: true },
          bio: { name: "bio", type: "text", primaryKey: false, notNull: false },
        },
      },
    },
  };
  assert.deepEqual(drizzleSnapshotToSchema(snap), [
    {
      name: "users",
      columns: [
        { name: "id", type: "serial", nullable: false },
        { name: "bio", type: "text", nullable: true },
      ],
    },
  ]);
});
