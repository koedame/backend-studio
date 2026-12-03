// Shared render harness: builds the page that loads the built webview bundle
// with a stubbed VS Code bridge returning canned data, plus the layout
// invariants to check once it has rendered. Two drivers use it:
//
//   scripts/render.mjs  screenshots screens for a human to look at
//   scripts/smoke.mjs   walks every screen and fails on errors / layout breakage
//
// The canned data is chosen to exercise the features under test (1:1 and 1:N
// relations, NULL and NOT NULL columns, warnings, empty states, …), so keep it
// in step with new screens.
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { jsonForScript } from "../src/html-escape.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(root, "dist/webview.css"), "utf8");
const js = readFileSync(join(root, "dist/webview.js"), "utf8");

// If a real schema dump exists (`node .verify-schema.ts`), render the ERD against
// the actual project schema so we verify EVERY relation, not a hand-made subset.
const realSchemaPath = join(root, ".real-schema.json");

// Optional canned .backend.yml problems for verifying the config banner.
const PROBLEMS = process.env.BS_PROBLEMS ? JSON.parse(process.env.BS_PROBLEMS) : [];

// Canned bridge responses per channel, exercising the features under test.
const DATA = {
  "db.schema": {
    dialect: "postgres",
    tables: [
      {
        name: "users",
        columns: [
          { name: "id", type: "integer", pk: true, fk: false, nullable: false, comment: "" },
          { name: "name", type: "text", pk: false, fk: false, nullable: false, comment: "" },
          { name: "email", type: "text", pk: false, fk: false, nullable: false, comment: "Unique login email" },
          // Two *different* named enums on the same column name ("status") across
          // tables: per-context vocabularies — must NOT trigger cross-type-mismatch.
          {
            name: "status",
            type: "user_status",
            pk: false,
            fk: false,
            nullable: true,
            comment: "",
            enumValues: ["active", "suspended", "deleted"],
          },
        ],
        indexes: [],
      },
      {
        name: "posts",
        columns: [
          { name: "id", type: "integer", pk: true, fk: false, nullable: false, comment: "" },
          { name: "user_id", type: "integer", pk: false, fk: true, nullable: false, comment: "Author of the post" },
          // Nullable FK → the referenced end reads "zero or one" (bar+circle), next
          // to the NOT NULL user_id's "exactly one" (bar+bar): demonstrates the 0/1 marker.
          {
            name: "editor_id",
            type: "integer",
            pk: false,
            fk: true,
            nullable: true,
            comment: "Assigned editor, if any",
          },
          { name: "title", type: "text", pk: false, fk: false, nullable: false, comment: "" },
          {
            name: "published",
            type: "boolean",
            pk: false,
            fk: false,
            nullable: false,
            comment: "Visible to readers when true",
          },
          {
            name: "status",
            type: "post_status",
            pk: false,
            fk: false,
            nullable: false,
            comment: "",
            enumValues: ["draft", "published", "archived"],
          },
        ],
        indexes: [
          { name: "posts_pkey", columns: "id", unique: true, primary: true, partial: false, scans: 4210 },
          // Never served a scan since stats reset → unused-index (write cost only).
          { name: "posts_title_idx", columns: "title", unique: false, primary: false, partial: false, scans: 0 },
        ],
        reads: 5000,
      },
      // A record table that froze nothing: shipping_address_id is an FK to the
      // mutable addresses master → snapshot-fk. customer_id (entity ref) is fine.
      {
        name: "orders",
        columns: [
          { name: "id", type: "integer", pk: true, fk: false, nullable: false, comment: "" },
          {
            name: "customer_id",
            type: "integer",
            pk: false,
            fk: true,
            nullable: false,
            comment: "Who placed the order",
          },
          {
            name: "shipping_address_id",
            type: "integer",
            pk: false,
            fk: true,
            nullable: false,
            comment: "Where it shipped",
          },
          { name: "total", type: "numeric", pk: false, fk: false, nullable: false, comment: "" },
        ],
        indexes: [
          { name: "orders_pkey", columns: "id", unique: true, primary: true, partial: false, scans: 980 },
          {
            name: "orders_customer_id_idx",
            columns: "customer_id",
            unique: false,
            primary: false,
            partial: false,
            scans: 770,
          },
          {
            name: "orders_shipping_address_id_idx",
            columns: "shipping_address_id",
            unique: false,
            primary: false,
            partial: false,
            scans: 12,
          },
        ],
      },
      {
        name: "addresses",
        columns: [
          { name: "id", type: "integer", pk: true, fk: false, nullable: false, comment: "" },
          { name: "line1", type: "text", pk: false, fk: false, nullable: false, comment: "" },
          { name: "city", type: "text", pk: false, fk: false, nullable: false, comment: "" },
        ],
        indexes: [{ name: "addresses_pkey", columns: "id", unique: true, primary: true, partial: false, scans: 33 }],
      },
      // A log table carrying many (used) secondary indexes → log-table-indexes:
      // each is maintained on every insert. Distinct from unused-index (these are
      // used; the warning is about write amplification on a high-write table).
      {
        name: "events",
        columns: [
          { name: "id", type: "integer", pk: true, fk: false, nullable: false, comment: "" },
          { name: "kind", type: "text", pk: false, fk: false, nullable: false, comment: "" },
          { name: "occurred_at", type: "timestamp with time zone", pk: false, fk: false, nullable: false, comment: "" },
          { name: "source", type: "text", pk: false, fk: false, nullable: true, comment: "" },
          { name: "payload", type: "jsonb", pk: false, fk: false, nullable: true, comment: "" },
        ],
        indexes: [
          { name: "events_pkey", columns: "id", unique: true, primary: true, partial: false, scans: 51000 },
          { name: "events_kind_idx", columns: "kind", unique: false, primary: false, partial: false, scans: 4 },
          {
            name: "events_occurred_at_idx",
            columns: "occurred_at",
            unique: false,
            primary: false,
            partial: false,
            scans: 9,
          },
          { name: "events_source_idx", columns: "source", unique: false, primary: false, partial: false, scans: 2 },
          { name: "events_payload_idx", columns: "payload", unique: false, primary: false, partial: false, scans: 1 },
        ],
      },
      {
        name: "user_profiles",
        columns: [
          { name: "id", type: "integer", pk: true, fk: false, nullable: false, comment: "" },
          {
            name: "user_id",
            type: "integer",
            pk: false,
            fk: true,
            nullable: false,
            comment: "One profile per user (1:1)",
          },
          { name: "bio", type: "text", pk: false, fk: false, nullable: true, comment: "" },
        ],
        indexes: [],
      },
    ],
    relations: [
      { fromTable: "posts", fromColumn: "user_id", toTable: "users", toColumn: "id", cardinality: "1:N" },
      { fromTable: "posts", fromColumn: "editor_id", toTable: "users", toColumn: "id", cardinality: "1:N" },
      { fromTable: "user_profiles", fromColumn: "user_id", toTable: "users", toColumn: "id", cardinality: "1:1" },
      { fromTable: "orders", fromColumn: "customer_id", toTable: "users", toColumn: "id", cardinality: "1:N" },
      {
        fromTable: "orders",
        fromColumn: "shipping_address_id",
        toTable: "addresses",
        toColumn: "id",
        cardinality: "1:N",
      },
    ],
  },
  "docker.overview": {
    containers: [
      {
        id: "a1",
        name: "blog-db",
        image: "postgres:16",
        ports: "5544->5432",
        state: "running",
        status: "Up 2 minutes",
        cpu: "0.50%",
        memory: "64MiB / 2GiB",
      },
      {
        id: "a2",
        name: "blog-adminer",
        image: "adminer:4",
        ports: "",
        state: "exited",
        status: "Exited (0)",
        cpu: "",
        memory: "",
      },
      { id: "", name: "migrate", image: "blog-app:dev", ports: "", state: "absent", status: "", profiles: ["tools"] },
    ],
    images: [
      { repository: "postgres", tag: "16", id: "sha256:abc1234", size: "642MB" },
      { repository: "adminer", tag: "4", id: "sha256:def5678", size: "170MB" },
    ],
    networks: [{ name: "blog_default", driver: "bridge", scope: "local" }],
    volumes: [
      { name: "blog_blog-pgdata", driver: "local", mountpoint: "/var/lib/docker/volumes/blog_blog-pgdata/_data" },
    ],
  },
  "docker.ps": {
    containers: [
      { id: "a1", name: "blog-db", state: "running" },
      { id: "a2", name: "blog-adminer", state: "exited" },
    ],
  },
  "docker.logs": {
    lines: [
      {
        ts: "2026-06-04T12:00:01.100Z",
        text: "PostgreSQL Database directory appears to contain a database; Skipping initialization",
        stream: "out",
      },
      { ts: "2026-06-04T12:00:01.250Z", text: "LOG:  starting PostgreSQL 16.2 on x86_64-pc-linux-gnu", stream: "out" },
      { ts: "2026-06-04T12:00:01.300Z", text: 'LOG:  listening on IPv4 address "0.0.0.0", port 5432', stream: "out" },
      {
        ts: "2026-06-04T12:00:01.480Z",
        text: 'WARNING:  could not open statistics file "pg_stat_tmp/global.stat"',
        stream: "err",
      },
      { ts: "2026-06-04T12:00:01.500Z", text: "LOG:  database system is ready to accept connections", stream: "out" },
    ],
  },
  "infra.graph": {
    services: [
      {
        name: "db",
        image: "postgres:16",
        ports: ["5544:5432"],
        dependsOn: [],
        networks: ["default"],
        volumes: ["blog-pgdata"],
        profiles: [],
        status: "unknown",
      },
      {
        name: "adminer",
        image: "adminer:4",
        ports: [],
        dependsOn: ["db"],
        networks: ["default"],
        volumes: [],
        profiles: ["tools"],
        status: "unknown",
      },
    ],
    networks: ["default"],
    volumes: [{ name: "blog-pgdata" }, { name: "redis-data" }],
  },
  "infra.runtime": {
    services: { db: "running", adminer: "absent" },
    volumes: { "blog-pgdata": "128MB" },
  },
  // Base-image update overlay (Docker Hub): postgres:16 has a newer major (17);
  // adminer:4 is current (absent → no badge). Keyed by service name (infra diagram).
  "infra.imageUpdates": {
    available: true,
    updates: { db: { tag: "17", bump: "major" } },
  },
  // Same updates keyed by image for the Docker resource list (container/image rows).
  "docker.imageUpdates": {
    available: true,
    updates: { "postgres:16": { tag: "17", bump: "major" } },
  },
  // Local-scanner vuln overlay (keyed by image): postgres:16 has CVEs (critical),
  // adminer:4 is absent → no badge. Used by both the resource list and infra diagram.
  "image.vulns": {
    available: true,
    scanner: "trivy",
    vulns: { "postgres:16": { critical: 1, high: 3, medium: 5, low: 2, unknown: 0, total: 11 } },
  },
  "migration.status": {
    configured: true,
    initialized: true,
    live: true,
    connection: "Local",
    tool: "dbmate",
    dir: "db/migrations",
    table: "schema_migrations",
    applied: 3,
    pending: 3,
    migrations: [
      { version: "0001", name: "create users", file: "0001_create_users.sql", state: "applied" },
      { version: "0002", name: "create posts", file: "0002_create_posts.sql", state: "applied" },
      {
        version: "0003",
        name: "create comments and profiles",
        file: "0003_create_comments_and_profiles.sql",
        state: "applied",
      },
      {
        version: "0004",
        name: "add posts published index",
        file: "0004_add_posts_published_index.sql",
        state: "pending",
      },
      {
        version: "0005",
        name: "add posts slug",
        file: "0005_add_posts_slug.sql",
        state: "pending",
        warnings: [
          { code: "notnull-no-default", messageKey: "migration.warn.notNullNoDefault", vars: { column: "slug" } },
        ],
      },
      {
        version: "0006",
        name: "drop legacy sessions",
        file: "0006_drop_legacy_sessions.sql",
        state: "pending",
        warnings: [
          { code: "destructive", messageKey: "migration.warn.destructive", vars: { what: "DROP TABLE" } },
          { code: "no-down", messageKey: "migration.warn.noDown", vars: {} },
        ],
      },
    ],
  },
  // Resulting schema reconstructed from the migration SQL (no live DB), fed to the
  // same analyzeSchema the ERD uses. Triggers: fk-no-index on owner_group_id (no
  // index) AND owner_user_id (only a PARTIAL unique index), reserved-word on a
  // column, and no-primary-key on a table.
  "migration.schema": {
    available: true,
    schema: {
      dialect: "postgres",
      orms: ["activerecord"],
      relations: [
        {
          fromTable: "score_lists",
          fromColumn: "owner_user_id",
          toTable: "users",
          toColumn: "id",
          onDelete: "CASCADE",
        },
        {
          fromTable: "score_lists",
          fromColumn: "owner_group_id",
          toTable: "user_groups",
          toColumn: "id",
          onDelete: "CASCADE",
        },
      ],
      tables: [
        {
          name: "users",
          columns: [{ name: "id", type: "text", pk: true, fk: false, nullable: false, comment: "", default: "" }],
          indexes: [{ name: "users_pkey", columns: "id", unique: true, primary: true, partial: false }],
        },
        {
          name: "user_groups",
          columns: [{ name: "id", type: "text", pk: true, fk: false, nullable: false, comment: "", default: "" }],
          indexes: [{ name: "user_groups_pkey", columns: "id", unique: true, primary: true, partial: false }],
        },
        {
          name: "score_lists",
          columns: [
            { name: "id", type: "text", pk: true, fk: false, nullable: false, comment: "", default: "" },
            { name: "owner_user_id", type: "text", pk: false, fk: true, nullable: true, comment: "", default: "" },
            { name: "owner_group_id", type: "text", pk: false, fk: true, nullable: true, comment: "", default: "" },
            { name: "order", type: "integer", pk: false, fk: false, nullable: true, comment: "", default: "" },
            { name: "type", type: "text", pk: false, fk: false, nullable: true, comment: "", default: "" },
          ],
          indexes: [
            { name: "score_lists_pkey", columns: "id", unique: true, primary: true, partial: false },
            {
              name: "score_lists_one_favorite_per_user",
              columns: "owner_user_id",
              unique: true,
              primary: false,
              partial: true,
            },
          ],
        },
        {
          name: "audit_log",
          columns: [{ name: "event", type: "text", pk: false, fk: false, nullable: true, comment: "", default: "" }],
          indexes: [],
        },
      ],
    },
  },
  // Per-file SQL for the migration detail panel (keyed by file in the stub below).
  __migFiles__: {
    "0002_create_posts.sql": {
      file: "0002_create_posts.sql",
      found: true,
      marked: true,
      up: "create table posts (\n  id serial primary key,\n  user_id integer not null references users(id),\n  title text not null,\n  published boolean not null default false\n);",
      down: "drop table posts;",
    },
    "0006_drop_legacy_sessions.sql": {
      file: "0006_drop_legacy_sessions.sql",
      found: true,
      marked: true,
      up: "drop table legacy_sessions;",
      down: "",
    },
  },
  "env.list": {
    files: [
      {
        path: ".env",
        vars: [
          { key: "PGPASSWORD", value: "devpassword", secret: true },
          // Client-exposure lint fixtures: a public prefix with a secret-looking
          // name, one with a secret-shaped value, and a benign public URL.
          { key: "NEXT_PUBLIC_API_SECRET", value: "sample-secret", secret: true },
          { key: "NEXT_PUBLIC_STRIPE_KEY", value: "sk_test_sample123", secret: true },
          { key: "NEXT_PUBLIC_API_URL", value: "https://api.example.com", secret: false },
        ],
      },
      {
        path: ".env.production",
        vars: [
          { key: "NODE_ENV", value: "production", secret: false },
          { key: "PORT", value: "8080", secret: false },
          { key: "LOG_LEVEL", value: "warn", secret: false },
          { key: "API_TOKEN", value: "prod-sample-token", secret: true },
        ],
      },
    ],
    clientPrefixes: [{ framework: "next", prefix: "NEXT_PUBLIC_" }],
  },
  "routes.list": {
    routers: [
      {
        router: "next-app",
        framework: "next",
        dir: "web/src/app",
        truncated: false,
        routes: [
          {
            path: "/",
            kind: "page",
            file: "web/src/app/page.tsx",
            methods: [],
            methodsKnown: false,
            render: { mode: "default", source: "" },
            warnings: [],
          },
          {
            path: "/about",
            kind: "page",
            file: "web/src/app/(marketing)/about/page.tsx",
            methods: [],
            methodsKnown: false,
            render: { mode: "static", source: 'dynamic = "force-static"' },
            warnings: [{ code: "duplicatePath", vars: { other: "web/src/app/(legal)/about/page.tsx" } }],
          },
          {
            path: "/about",
            kind: "page",
            file: "web/src/app/(legal)/about/page.tsx",
            methods: [],
            methodsKnown: false,
            render: { mode: "default", source: "" },
            warnings: [{ code: "duplicatePath", vars: { other: "web/src/app/(marketing)/about/page.tsx" } }],
          },
          {
            path: "/blog/:slug",
            kind: "page",
            file: "web/src/app/blog/[slug]/page.tsx",
            methods: [],
            methodsKnown: false,
            render: { mode: "isr", revalidate: 60, source: "revalidate = 60" },
            warnings: [],
          },
          {
            path: "/dashboard",
            kind: "page",
            file: "web/src/app/dashboard/page.tsx",
            methods: [],
            methodsKnown: false,
            render: { mode: "dynamic", source: 'dynamic = "force-dynamic"', client: true },
            warnings: [],
          },
          {
            path: "/docs/*parts?",
            kind: "page",
            file: "web/src/app/docs/[[...parts]]/page.tsx",
            methods: [],
            methodsKnown: false,
            render: { mode: "static", source: "generateStaticParams" },
            warnings: [],
          },
          {
            path: "/api/health",
            kind: "api",
            file: "web/src/app/api/health/route.ts",
            methods: [],
            methodsKnown: true,
            warnings: [{ code: "apiNoMethods", vars: { file: "web/src/app/api/health/route.ts" } }],
          },
          {
            path: "/api/users",
            kind: "api",
            file: "web/src/app/api/users/route.ts",
            methods: ["GET", "POST"],
            methodsKnown: true,
            render: { mode: "default", source: "", edge: true },
            warnings: [],
          },
          {
            path: "/api/users/:id",
            kind: "api",
            file: "web/src/app/api/users/[id]/route.ts",
            methods: ["GET", "PUT", "DELETE"],
            methodsKnown: true,
            warnings: [],
          },
        ],
      },
      {
        router: "sveltekit",
        framework: "sveltekit",
        dir: "site/src/routes",
        truncated: false,
        routes: [
          {
            path: "/",
            kind: "page",
            file: "site/src/routes/+page.svelte",
            methods: [],
            methodsKnown: false,
            render: { mode: "static", source: "+page.ts: prerender = true" },
            warnings: [],
          },
          {
            path: "/api/items",
            kind: "api",
            file: "site/src/routes/api/items/+server.ts",
            methods: ["GET"],
            methodsKnown: true,
            warnings: [],
          },
        ],
      },
      {
        router: "openapi",
        framework: "openapi",
        dir: "docs/openapi.yaml",
        truncated: false,
        routes: [
          {
            path: "/v1/pets",
            kind: "api",
            file: "docs/openapi.yaml",
            methods: ["GET", "POST"],
            methodsKnown: true,
            warnings: [],
          },
          {
            path: "/v1/pets/:petId",
            kind: "api",
            file: "docs/openapi.yaml",
            methods: ["GET", "DELETE"],
            methodsKnown: true,
            warnings: [],
          },
          {
            path: "/v1/health",
            kind: "api",
            file: "docs/openapi.yaml",
            methods: [],
            methodsKnown: true,
            warnings: [{ code: "apiNoMethods", vars: { file: "docs/openapi.yaml" } }],
          },
        ],
      },
      {
        router: "hono",
        framework: "hono",
        dir: "worker/workers",
        truncated: false,
        routes: [
          { path: "/*", kind: "api", file: "worker/workers/app.ts", methods: [], methodsKnown: false, warnings: [] },
          {
            path: "/api/auth/*",
            kind: "api",
            file: "worker/workers/app.ts",
            methods: ["GET", "POST"],
            methodsKnown: true,
            warnings: [],
          },
          {
            path: "/healthz",
            kind: "api",
            file: "worker/workers/app.ts",
            methods: ["GET"],
            methodsKnown: true,
            warnings: [],
          },
        ],
      },
    ],
  },
  "i18n.list": {
    truncated: false,
    catalogs: [
      {
        dir: "packages/i18n/src/locales",
        totalKeys: 128,
        locales: [
          { locale: "en", files: ["packages/i18n/src/locales/en.json"], keyCount: 128, missing: [] },
          {
            locale: "fr",
            files: ["packages/i18n/src/locales/fr.json"],
            keyCount: 0,
            missing: [],
            error: "packages/i18n/src/locales/fr.json: Unexpected token } in JSON at position 412",
          },
          {
            locale: "ja",
            files: ["packages/i18n/src/locales/ja.json"],
            keyCount: 125,
            missing: ["auth.error.expired", "settings.export.title", "settings.export.hint"],
          },
        ],
      },
      {
        dir: "apps/admin/locales",
        totalKeys: 42,
        locales: [
          {
            locale: "en",
            files: ["apps/admin/locales/en/common.json", "apps/admin/locales/en/auth.json"],
            keyCount: 42,
            missing: [],
          },
          {
            locale: "ja",
            files: ["apps/admin/locales/ja/common.json", "apps/admin/locales/ja/auth.json"],
            keyCount: 42,
            missing: [],
          },
        ],
      },
    ],
  },
  // Claude Code config (.claude/) — hooks + extensions. Exercises the lints:
  // a missing hook script, a typo'd event, a skill with no description, a
  // skill whose name ≠ its directory, a duplicate command name.
  "agent.config": {
    present: true,
    hooks: [
      {
        event: "PostToolUse",
        source: "project",
        matchers: [
          {
            matcher: "Edit|Write|MultiEdit",
            commands: [
              {
                type: "command",
                command: 'sh "$CLAUDE_PROJECT_DIR/.claude/hooks/format.sh"',
                script: ".claude/hooks/format.sh",
                missing: false,
              },
              {
                type: "command",
                command: 'sh "$CLAUDE_PROJECT_DIR/.claude/hooks/lint-stage.sh"',
                script: ".claude/hooks/lint-stage.sh",
                missing: true,
              },
            ],
          },
        ],
      },
      {
        event: "Stop",
        source: "local",
        matchers: [
          {
            matcher: "",
            commands: [
              {
                type: "command",
                command: 'sh "$CLAUDE_PROJECT_DIR/.claude/hooks/verify.sh"',
                script: ".claude/hooks/verify.sh",
                missing: false,
              },
            ],
          },
        ],
      },
      {
        event: "Stps",
        source: "project",
        matchers: [
          { matcher: "", commands: [{ type: "command", command: "echo done", script: null, missing: false }] },
        ],
      },
    ],
    extensions: [
      {
        type: "skill",
        name: "drawio",
        declaredName: "drawio",
        description: "Generate draw.io diagrams as native .drawio files.",
        path: ".claude/skills/drawio/SKILL.md",
        source: "project",
        tools: [],
        model: "",
        argumentHint: "",
      },
      {
        type: "skill",
        name: "review-helper",
        declaredName: "review-helper",
        description: "",
        path: ".claude/skills/review-helper/SKILL.md",
        source: "project",
        tools: [],
        model: "",
        argumentHint: "",
      },
      {
        type: "skill",
        name: "draw-io",
        declaredName: "draw-io",
        description: "Older diagram skill.",
        path: ".claude/skills/diagrams/SKILL.md",
        source: "project",
        tools: [],
        model: "",
        argumentHint: "",
      },
      {
        type: "command",
        name: "/deploy",
        declaredName: "",
        description: "Deploy the app to staging.",
        path: ".claude/commands/deploy.md",
        source: "project",
        tools: ["Bash"],
        model: "",
        argumentHint: "<env>",
      },
      {
        type: "command",
        name: "/deploy",
        declaredName: "",
        description: "Legacy deploy.",
        path: ".claude/commands/ops/deploy.md",
        source: "project",
        tools: [],
        model: "",
        argumentHint: "",
      },
      {
        type: "subagent",
        name: "code-reviewer",
        declaredName: "code-reviewer",
        description: "Reviews a diff for bugs and style.",
        path: ".claude/agents/code-reviewer.md",
        source: "project",
        tools: ["Read", "Grep", "Bash"],
        model: "sonnet",
        argumentHint: "",
      },
    ],
  },
  // BS_TLS=off|none|chain|full picks what the connection's TLS setting checks;
  // BS_SSH=pinned|known_hosts adds an SSH tunnel and how its host key is checked.
  "db.info": {
    descriptor: {
      kind: "PostgreSQL",
      host: "localhost",
      port: 5544,
      user: "postgres",
      database: "blog",
      ssl: (process.env.BS_TLS || "off") !== "off",
      sslMode: { off: "disable", none: "require", chain: "verify-ca", full: "verify-full" }[
        process.env.BS_TLS || "off"
      ],
      sslVerification: (process.env.BS_TLS || "off") === "off" ? "none" : process.env.BS_TLS,
      ssh: Boolean(process.env.BS_SSH),
      sshHostKey: process.env.BS_SSH || "",
      envFile: ".env.staging",
    },
    serverVersion: "16.2",
  },
  // BS_DOCKER_TARGET=remote|colima: where docker commands go (default: the local socket).
  "docker.target":
    process.env.BS_DOCKER_TARGET === "remote"
      ? { context: "prod", host: "ssh://deploy@prod.example.com", remote: true }
      : process.env.BS_DOCKER_TARGET === "colima"
        ? { context: "colima", host: "unix:///Users/me/.colima/default/docker.sock", remote: false }
        : { context: "default", host: "unix:///var/run/docker.sock", remote: false },
  "db.settings": {
    extensions: [
      { name: "btree_gin", version: "1.3", description: "support for indexing common datatypes in GIN" },
      {
        name: "pg_trgm",
        version: "1.6",
        description: "text similarity measurement and index searching based on trigrams",
      },
      { name: "plpgsql", version: "1.0", description: "PL/pgSQL procedural language" },
    ],
    settings: [
      {
        name: "listen_addresses",
        value: "*",
        unit: "",
        category: "Connections and Authentication / Connection Settings",
        description: "Sets the host name or IP address(es) to listen to.",
      },
      {
        name: "max_connections",
        value: "100",
        unit: "",
        category: "Connections and Authentication / Connection Settings",
        description: "Sets the maximum number of concurrent connections.",
      },
      {
        name: "port",
        value: "5432",
        unit: "",
        category: "Connections and Authentication / Connection Settings",
        description: "Sets the TCP port the server listens on.",
      },
      {
        name: "shared_buffers",
        value: "16384",
        unit: "8kB",
        category: "Resource Usage / Memory",
        description: "Sets the number of shared memory buffers used by the server.",
      },
      {
        name: "work_mem",
        value: "4096",
        unit: "kB",
        category: "Resource Usage / Memory",
        description: "Sets the maximum memory to be used for query workspaces before writing to temporary disk files.",
      },
      {
        name: "wal_level",
        value: "replica",
        unit: "",
        category: "Write-Ahead Log / Settings",
        description: "Sets the level of information written to the WAL.",
      },
      {
        name: "max_wal_size",
        value: "1024",
        unit: "MB",
        category: "Write-Ahead Log / Checkpoints",
        description: "Sets the WAL size that triggers a checkpoint.",
      },
      {
        name: "server_encoding",
        value: "UTF8",
        unit: "",
        category: "Client Connection Defaults / Locale and Formatting",
        description: "Sets the server (database) character set encoding.",
      },
      {
        name: "timezone",
        value: "Etc/UTC",
        unit: "",
        category: "Client Connection Defaults / Locale and Formatting",
        description: "Sets the time zone for displaying and interpreting time stamps.",
      },
      {
        name: "log_min_duration_statement",
        value: "-1",
        unit: "ms",
        category: "Reporting and Logging / When to Log",
        description: "Sets the minimum execution time above which all statements will be logged.",
      },
    ],
  },
  "db.users": {
    users: [
      {
        name: "postgres",
        superuser: true,
        canLogin: true,
        createDb: true,
        createRole: true,
        replication: true,
        connLimit: -1,
        validUntil: "",
        memberOf: [],
      },
      {
        name: "app",
        superuser: false,
        canLogin: true,
        createDb: false,
        createRole: false,
        replication: false,
        connLimit: -1,
        validUntil: "",
        memberOf: ["readwrite"],
      },
      {
        name: "reporting",
        superuser: false,
        canLogin: true,
        createDb: false,
        createRole: false,
        replication: false,
        connLimit: 5,
        validUntil: "2027-01-01",
        memberOf: ["readonly"],
      },
      {
        name: "readwrite",
        superuser: false,
        canLogin: false,
        createDb: false,
        createRole: false,
        replication: false,
        connLimit: -1,
        validUntil: "",
        memberOf: [],
      },
      {
        name: "readonly",
        superuser: false,
        canLogin: false,
        createDb: false,
        createRole: false,
        replication: false,
        connLimit: -1,
        validUntil: "",
        memberOf: [],
      },
    ],
  },
  "env.fileVars": {
    groups: [
      { file: ".env", names: ["DB_HOST", "DB_PORT", "DB_USER", "DB_PASSWORD", "DATABASE_URL"] },
      { file: ".env.staging", names: ["DB_USER", "DB_PASSWORD"] },
      { file: ".env.production", names: ["DATABASE_URL", "API_TOKEN"] },
    ],
  },
  "tool.detect": {
    database: [
      {
        name: "db",
        kind: "PostgreSQL",
        host: "localhost",
        port: 5432,
        user: "postgres",
        password: "${PGPASSWORD}",
        database: "blog",
      },
    ],
    compose: "docker-compose.yml",
    envFiles: [".env"],
  },
  "tool.add": { ok: true },
  "tool.remove": { ok: true },
  "migration.detect": { found: { tool: "dbmate", dir: "db/migrations", table: "schema_migrations" } },
  "db.tables": { tables: ["users", "posts", "comments", "user_profiles"] },
  // Estimated row counts: small, medium, very large (abbreviated), and empty.
  // user_profiles: -1 = never analyzed (no planner stats) → shown as "(?)", not omitted.
  "db.tableCounts": { counts: { users: 1280, posts: 45000, comments: 2340000, user_profiles: -1 } },
  // created_at is a pg timestamp → arrives as a Date and renders via formatTimestamp
  // (revived from ISO below, since JSON injection can't carry Date objects). Lets us
  // verify every timestamp cell carries its zone (e.g. "… JST").
  // hasMore:true → the paging footer renders with "next" enabled. The stub
  // below answers page>0 with __dbRowsPage2__ and any filtered request with
  // __dbRowsFiltered__, so `^dbnext` / `^dbfilter:…` show real state changes.
  "db.rows": {
    columns: ["id", "name", "email", "status", "created_at"],
    rows: [
      { id: 1, name: "Taro Tanaka", email: "tanaka@example.com", status: "active", created_at: "2026-01-02T03:04:05Z" },
      { id: 2, name: "Hanako Sato", email: "sato@example.com", status: "active", created_at: "2026-02-15T22:30:00Z" },
      {
        id: 3,
        name: "Ichiro Suzuki",
        email: "suzuki@example.com",
        status: "suspended",
        created_at: "2025-12-31T15:00:00Z",
      },
    ],
    hasMore: true,
  },
  __dbRowsPage2__: {
    columns: ["id", "name", "email", "status", "created_at"],
    rows: [
      {
        id: 101,
        name: "Misaki Yamada",
        email: "yamada@example.com",
        status: "active",
        created_at: "2026-03-01T01:00:00Z",
      },
      {
        id: 102,
        name: "Kenta Takahashi",
        email: "takahashi@example.com",
        status: "pending",
        created_at: "2026-03-02T08:15:00Z",
      },
    ],
    hasMore: false,
  },
  __dbRowsFiltered__: {
    columns: ["id", "name", "email", "status", "created_at"],
    rows: [
      { id: 1, name: "Taro Tanaka", email: "tanaka@example.com", status: "active", created_at: "2026-01-02T03:04:05Z" },
      { id: 2, name: "Hanako Sato", email: "sato@example.com", status: "active", created_at: "2026-02-15T22:30:00Z" },
    ],
    hasMore: false,
  },
  __dbRowsSorted__: {
    columns: ["id", "name", "email", "status", "created_at"],
    rows: [
      {
        id: 3,
        name: "Ichiro Suzuki",
        email: "suzuki@example.com",
        status: "suspended",
        created_at: "2025-12-31T15:00:00Z",
      },
      { id: 2, name: "Hanako Sato", email: "sato@example.com", status: "active", created_at: "2026-02-15T22:30:00Z" },
      { id: 1, name: "Taro Tanaka", email: "tanaka@example.com", status: "active", created_at: "2026-01-02T03:04:05Z" },
    ],
    hasMore: true,
  },
  // SQL Log tab: a filtered data query (with bind params), a long introspection
  // statement, and a failed statement — exercising params, full-SQL display and
  // the error state in one screen.
  "db.sqlLog": {
    entries: [
      {
        at: "2026-06-11T01:23:45Z",
        connection: "Local",
        sql: 'select * from "users" where "status" = $1 and "total" >= $2 limit $3 offset $4',
        params: ["active", "1000", "101", "0"],
        ms: 12,
        rows: 42,
      },
      {
        at: "2026-06-11T01:23:44Z",
        connection: "Local",
        sql: 'select * from "userz" limit $1 offset $2',
        params: ["101", "0"],
        ms: 3,
        rows: 0,
        error: 'relation "userz" does not exist',
      },
      {
        at: "2026-06-11T01:23:40Z",
        connection: "Local",
        sql: "select c.relname as name, c.reltuples::bigint as est\nfrom pg_class c join pg_namespace n on n.oid = c.relnamespace\nwhere n.nspname = 'public' and c.relkind in ('r', 'p')",
        params: [],
        ms: 8,
        rows: 4,
      },
    ],
  },
  // Packages: a polyglot monorepo — an npm workspace (root + apps/* + packages/*)
  // alongside Rust/Python/Go/Ruby services — so the manifest sidebar shows mixed
  // ecosystems (per-ecosystem icon + badge), the resolution-aware column header
  // ("Installed" for npm vs "Locked" for the rest), the build/indirect roles, and
  // per-ecosystem detail (Cargo.lock / Gemfile.lock sub-deps). Two "missing"
  // cases are intentional: npm `react` (peer) isn't in the installed map and
  // Python `ruff` isn't in the lock → both show "—". `@blog/db` is an internal
  // workspace dependency, to exercise the dependency map's "workspace" badge.
  "packages.list": {
    manifests: [
      {
        path: "package.json",
        ecosystem: "npm",
        name: "blog-api",
        version: "1.2.0",
        resolution: "locked",
        deps: [
          { name: "express", range: "^4.19.2", type: "prod" },
          { name: "pg", range: "^8.11.5", type: "prod" },
          { name: "@blog/db", range: "workspace:*", type: "prod" },
          { name: "zod", range: "^3.23.8", type: "prod" },
          { name: "typescript", range: "^5.4.5", type: "dev" },
          { name: "vitest", range: "^1.6.0", type: "dev" },
          { name: "react", range: "^18.0.0", type: "peer" },
          { name: "fsevents", range: "^2.3.3", type: "optional" },
        ],
      },
      {
        path: "apps/web/package.json",
        ecosystem: "npm",
        name: "@blog/web",
        version: "0.0.1",
        resolution: "locked",
        deps: [
          { name: "react", range: "^18.3.1", type: "prod" },
          { name: "@blog/db", range: "workspace:*", type: "prod" },
          { name: "@blog/ui", range: "workspace:*", type: "prod" },
        ],
      },
      {
        path: "packages/db/package.json",
        ecosystem: "npm",
        name: "@blog/db",
        version: "0.0.1",
        resolution: "locked",
        deps: [
          { name: "drizzle-orm", range: "^0.30.10", type: "prod" },
          { name: "pg", range: "^8.11.5", type: "prod" },
          { name: "drizzle-kit", range: "^0.21.4", type: "dev" },
        ],
      },
      {
        path: "packages/ui/package.json",
        ecosystem: "npm",
        name: "@blog/ui",
        version: "0.0.1",
        resolution: "locked",
        deps: [{ name: "react", range: "^18.3.1", type: "peer" }],
      },
      {
        path: "services/api/Cargo.toml",
        ecosystem: "cargo",
        name: "blog-api-rs",
        version: "0.3.0",
        resolution: "locked",
        deps: [
          { name: "serde", range: "1", type: "prod" },
          { name: "tokio", range: "1", type: "prod" },
          { name: "sqlx", range: "0.7", type: "prod" },
          { name: "blog-core", range: "0.2.0", type: "prod" },
          { name: "tonic-build", range: "0.11", type: "build" },
          { name: "mockito", range: "1", type: "dev" },
        ],
      },
      {
        path: "services/core/Cargo.toml",
        ecosystem: "cargo",
        name: "blog-core",
        version: "0.3.1",
        versionInherited: true,
        resolution: "locked",
        deps: [{ name: "serde", range: "1", type: "prod" }],
      },
      {
        path: "services/ml/pyproject.toml",
        ecosystem: "python",
        name: "blog-ml",
        version: "0.1.0",
        resolution: "locked",
        deps: [
          { name: "fastapi", range: ">=0.111", type: "prod" },
          { name: "pydantic", range: ">=2", type: "prod" },
          { name: "psycopg", range: ">=3", type: "optional" },
          { name: "pytest", range: ">=8", type: "dev" },
          { name: "ruff", range: "", type: "dev" },
        ],
      },
      {
        path: "services/gateway/go.mod",
        ecosystem: "go",
        name: "github.com/acme/gateway",
        version: "",
        resolution: "locked",
        deps: [
          { name: "github.com/gin-gonic/gin", range: "v1.10.0", type: "prod" },
          { name: "github.com/jackc/pgx/v5", range: "v5.6.0", type: "prod" },
          { name: "github.com/bytedance/sonic", range: "v1.11.6", type: "indirect" },
        ],
      },
      {
        path: "services/legacy/Gemfile",
        ecosystem: "ruby",
        name: "",
        version: "",
        resolution: "locked",
        deps: [
          { name: "rails", range: "~> 7.1", type: "prod" },
          { name: "puma", range: ">= 6", type: "prod" },
          { name: "rspec-rails", range: "", type: "dev" },
        ],
      },
    ],
  },
  // Default (active = root package.json) → npm installed metadata.
  "packages.installed": {
    installedDir: true,
    installed: {
      express: {
        version: "4.19.2",
        description: "Fast, unopinionated, minimalist web framework for Node.",
        license: "MIT",
        homepage: "http://expressjs.com/",
        repository: "https://github.com/expressjs/express",
        deps: [
          { name: "accepts", range: "~1.3.8" },
          { name: "body-parser", range: "1.20.2" },
          { name: "cookie", range: "0.6.0" },
          { name: "qs", range: "6.11.0" },
          { name: "send", range: "0.18.0" },
        ],
      },
      pg: {
        version: "8.11.5",
        description: "PostgreSQL client - pure javascript & libpq with the same API.",
        license: "MIT",
        homepage: "https://github.com/brianc/node-postgres",
        repository: "https://github.com/brianc/node-postgres",
        deps: [
          { name: "pg-protocol", range: "^1.6.1" },
          { name: "pg-pool", range: "^3.6.2" },
          { name: "pgpass", range: "1.x" },
        ],
      },
      "@blog/db": {
        version: "0.0.1",
        description: "Database layer (Drizzle schema + queries) for the blog.",
        license: "MIT",
        homepage: "",
        repository: "",
        deps: [
          { name: "drizzle-orm", range: "^0.30.10" },
          { name: "pg", range: "^8.11.5" },
          { name: "@blog/ui", range: "workspace:*" },
        ],
      },
      zod: {
        version: "3.23.8",
        description: "TypeScript-first schema declaration and validation library with static type inference.",
        license: "MIT",
        homepage: "https://zod.dev",
        repository: "https://github.com/colinhacks/zod",
        deps: [],
      },
      typescript: {
        version: "5.4.5",
        description: "TypeScript is a language for application scale JavaScript development.",
        license: "Apache-2.0",
        homepage: "https://www.typescriptlang.org/",
        repository: "https://github.com/microsoft/TypeScript",
        deps: [],
      },
      vitest: {
        version: "1.6.0",
        description: "Next generation testing framework powered by Vite.",
        license: "MIT",
        homepage: "https://vitest.dev",
        repository: "https://github.com/vitest-dev/vitest",
        deps: [
          { name: "@vitest/expect", range: "1.6.0" },
          { name: "vite", range: "^5.0.0" },
        ],
      },
      fsevents: {
        version: "2.3.3",
        description: "Native access to MacOS FSEvents in Node.js.",
        license: "MIT",
        homepage: "",
        repository: "https://github.com/fsevents/fsevents",
        deps: [],
      },
    },
  },
  // Per-manifest resolved maps for the non-npm ecosystems (keyed by manifest path;
  // the stub picks these by the `manifest` param). Lock files carry version +
  // sub-deps but no license/links (composer.lock would) → the detail panel hides
  // those rows. `ruff` is intentionally absent → "—" in the Locked column.
  __pkgInstalled__: {
    "services/api/Cargo.toml": {
      installedDir: true,
      installed: {
        serde: {
          version: "1.0.203",
          description: "",
          license: "",
          homepage: "",
          repository: "",
          deps: [{ name: "serde_derive", range: "1.0.203" }],
        },
        tokio: {
          version: "1.38.0",
          description: "",
          license: "",
          homepage: "",
          repository: "",
          deps: [
            { name: "mio", range: "" },
            { name: "bytes", range: "" },
            { name: "libc", range: "" },
          ],
        },
        sqlx: {
          version: "0.7.4",
          description: "",
          license: "",
          homepage: "",
          repository: "",
          deps: [
            { name: "sqlx-core", range: "" },
            { name: "sqlx-macros", range: "" },
          ],
        },
        "blog-core": { version: "0.3.0", description: "", license: "", homepage: "", repository: "", deps: [] },
        "tonic-build": {
          version: "0.11.0",
          description: "",
          license: "",
          homepage: "",
          repository: "",
          deps: [{ name: "prost-build", range: "" }],
        },
        mockito: { version: "1.4.0", description: "", license: "", homepage: "", repository: "", deps: [] },
      },
    },
    "services/ml/pyproject.toml": {
      installedDir: true,
      installed: {
        fastapi: {
          version: "0.111.0",
          description: "",
          license: "",
          homepage: "",
          repository: "",
          deps: [
            { name: "starlette", range: "" },
            { name: "pydantic", range: "" },
          ],
        },
        pydantic: {
          version: "2.7.1",
          description: "",
          license: "",
          homepage: "",
          repository: "",
          deps: [{ name: "pydantic-core", range: "" }],
        },
        psycopg: { version: "3.1.19", description: "", license: "", homepage: "", repository: "", deps: [] },
        pytest: { version: "8.2.1", description: "", license: "", homepage: "", repository: "", deps: [] },
      },
    },
    "services/gateway/go.mod": {
      installedDir: true,
      installed: {
        "github.com/gin-gonic/gin": {
          version: "v1.10.0",
          description: "",
          license: "",
          homepage: "",
          repository: "",
          deps: [],
        },
        "github.com/jackc/pgx/v5": {
          version: "v5.6.0",
          description: "",
          license: "",
          homepage: "",
          repository: "",
          deps: [],
        },
        "github.com/bytedance/sonic": {
          version: "v1.11.6",
          description: "",
          license: "",
          homepage: "",
          repository: "",
          deps: [],
        },
      },
    },
    "services/legacy/Gemfile": {
      installedDir: true,
      installed: {
        rails: {
          version: "7.1.3",
          description: "",
          license: "",
          homepage: "",
          repository: "",
          deps: [{ name: "railties", range: "= 7.1.3" }],
        },
        puma: {
          version: "6.4.2",
          description: "",
          license: "",
          homepage: "",
          repository: "",
          deps: [{ name: "nio4r", range: "~> 2.0" }],
        },
        "rspec-rails": { version: "6.1.2", description: "", license: "", homepage: "", repository: "", deps: [] },
      },
    },
  },
  // Vulnerability audit (OSV) for the root npm manifest: express has 1 advisory,
  // pg has 2 (one critical), the rest are clean → row badges on those two only.
  // The detail panel fetches advisory details lazily via packages.advisories.
  "packages.audit": {
    available: true,
    vulns: {
      express: { ids: ["GHSA-qw6h-vgh9-j6wx"] },
      pg: { ids: ["GHSA-pg-critical-0001", "GHSA-pg-moderate-0002"] },
    },
  },
  // Per-package advisory details (keyed by package name; the stub picks by the
  // `name` param), mirroring the OSV /v1/vulns/{id} fields we parse.
  __advisories__: {
    express: [
      {
        id: "GHSA-qw6h-vgh9-j6wx",
        summary: "express vulnerable to XSS via response.redirect()",
        severity: "low",
        aliases: ["CVE-2024-43796"],
        fixed: ["4.20.0", "5.0.0"],
        url: "https://github.com/expressjs/express/security/advisories/GHSA-qw6h-vgh9-j6wx",
        source: {
          name: "GitHub Advisory Database",
          url: "https://github.com/advisories",
          license: "CC BY 4.0",
          licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
        },
      },
    ],
    pg: [
      {
        id: "GHSA-pg-critical-0001",
        summary: "node-postgres SQL injection via crafted identifier",
        severity: "critical",
        aliases: ["CVE-2025-00001"],
        fixed: ["8.11.6"],
        url: "https://osv.dev/vulnerability/GHSA-pg-critical-0001",
        source: {
          name: "GitHub Advisory Database",
          url: "https://github.com/advisories",
          license: "CC BY 4.0",
          licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
        },
      },
      {
        id: "GHSA-pg-moderate-0002",
        summary: "node-postgres denial of service on malformed startup packet",
        severity: "moderate",
        aliases: [],
        fixed: [],
        url: "https://osv.dev/vulnerability/GHSA-pg-moderate-0002",
        source: {
          name: "GitHub Advisory Database",
          url: "https://github.com/advisories",
          license: "CC BY 4.0",
          licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
        },
      },
    ],
  },
  // Outdated overlay (each ecosystem's registry) for the root npm manifest: a
  // spread of bump sizes (express major, pg minor, vitest patch), some up to date
  // (bump "" → muted latest), and react (peer, unresolved → latest shown, no bump).
  // @blog/db is internal so it's absent (the host skips workspace packages).
  "packages.outdated": {
    available: true,
    latest: {
      express: { version: "5.1.0", bump: "major" },
      pg: { version: "8.13.1", bump: "minor" },
      vitest: { version: "1.6.1", bump: "patch" },
      zod: { version: "3.23.8", bump: "" },
      typescript: { version: "5.4.5", bump: "" },
      fsevents: { version: "2.3.3", bump: "" },
      react: { version: "18.3.1", bump: "" },
    },
  },
  // Per-manifest outdated maps for the non-npm ecosystems (keyed by manifest path;
  // the stub picks by the `manifest` param), so switching to Cargo shows registry
  // updates too (tokio minor, sqlx minor, serde patch).
  __pkgOutdated__: {
    "services/api/Cargo.toml": {
      available: true,
      latest: {
        serde: { version: "1.0.210", bump: "patch" },
        tokio: { version: "1.40.0", bump: "minor" },
        sqlx: { version: "0.8.2", bump: "minor" },
        "tonic-build": { version: "0.11.0", bump: "" },
        mockito: { version: "1.4.0", bump: "" },
      },
    },
  },
  // All-manifests roll-up for the sidebar (packages.overview): the root npm
  // manifest has 2 vulnerable + 3 updatable (worst: major); the Cargo crate has 3
  // updatable (worst: minor) and no vulns; the rest are clean → no badge. Lets the
  // polyglot sidebar flag which manifests need attention at a glance.
  "packages.overview": {
    manifests: {
      "package.json": { vulns: 2, vulnAvailable: true, outdated: 3, outdatedAvailable: true, worstBump: "major" },
      "services/api/Cargo.toml": {
        vulns: 0,
        vulnAvailable: true,
        outdated: 3,
        outdatedAvailable: true,
        worstBump: "minor",
      },
      "services/ml/pyproject.toml": {
        vulns: 1,
        vulnAvailable: true,
        outdated: 1,
        outdatedAvailable: true,
        worstBump: "patch",
      },
      "services/legacy/Gemfile": { vulns: 0, vulnAvailable: true, outdated: 0, outdatedAvailable: true, worstBump: "" },
      "services/gateway/go.mod": {
        vulns: 0,
        vulnAvailable: true,
        outdated: 2,
        outdatedAvailable: true,
        worstBump: "minor",
      },
    },
  },
  // Dependency graph for the express detail panel: express (root, vulnerable) →
  // body-parser → qs (vulnerable, deep) is the vuln path; the accepts / @blog/db
  // branches are clean (and dim). @blog/db is a workspace package. truncated:true
  // exercises the "subset" badge.
  "packages.tree": {
    root: "express",
    nodes: [
      { id: "express", version: "4.19.2", vulns: 1, internal: false },
      { id: "accepts", version: "1.3.8", vulns: 0, internal: false },
      { id: "body-parser", version: "1.20.2", vulns: 0, internal: false },
      { id: "qs", version: "6.11.0", vulns: 2, internal: false },
      { id: "mime-types", version: "2.1.35", vulns: 0, internal: false },
      { id: "@blog/db", version: "0.0.1", vulns: 0, internal: true },
    ],
    edges: [
      { from: "express", to: "accepts" },
      { from: "express", to: "body-parser" },
      { from: "express", to: "@blog/db" },
      { from: "accepts", to: "mime-types" },
      { from: "body-parser", to: "qs" },
    ],
    truncated: true,
  },
  // Scripts tab: the root package.json's scripts (name → command). `ci` is a
  // multi-line command (composer arrays / chained npm) to exercise pre-wrap.
  "packages.scripts": {
    scripts: [
      { name: "build", command: "tsc -p . && esbuild src/index.ts --bundle --outfile=dist/index.js" },
      { name: "dev", command: "tsx watch src/index.ts" },
      { name: "test", command: "node --test" },
      { name: "lint", command: "eslint . --max-warnings 0" },
      { name: "start", command: "node dist/index.js" },
      { name: "ci", command: "npm run lint\nnpm test\nnpm run build" },
    ],
  },
  // CI/CD: two workflows (so the workflow sidebar shows). ci.yml has a deploy job
  // that needs build, a setup-node step with `with:`, a multi-line run step, and a
  // step env; nightly.yml exercises the schedule (cron) + workflow_dispatch triggers.
  "cicd.list": {
    workflows: [
      // CI: hits the billing lints on purpose — build has no timeout-minutes, the
      // workflow has no concurrency and no permissions; deploy HAS a timeout (the
      // must-not-flag case) and a branch-pinned third-party action (@main).
      {
        path: ".github/workflows/ci.yml",
        name: "CI",
        provider: "github",
        triggers: [
          { event: "push", detail: "branches: main" },
          { event: "pull_request", detail: "" },
        ],
        concurrency: false,
        permissions: false,
        crons: [],
        jobs: [
          {
            id: "build",
            name: "Build & Test",
            runsOn: "ubuntu-latest",
            needs: [],
            timeout: "",
            permissions: false,
            steps: [
              { name: "actions/checkout@v4", uses: "actions/checkout@v4", run: "", shell: "", with: [], env: [] },
              {
                name: "Setup Node",
                uses: "actions/setup-node@v4",
                run: "",
                shell: "",
                with: [
                  ["node-version", "20"],
                  ["cache", "npm"],
                ],
                env: [],
              },
              { name: "Install", uses: "", run: "npm ci", shell: "", with: [], env: [] },
              {
                name: "Verify",
                uses: "",
                run: "npm run typecheck\nnpm test\nnpm run build",
                shell: "",
                with: [],
                env: [["CI", "true"]],
              },
            ],
          },
          {
            id: "deploy",
            name: "Deploy",
            runsOn: "ubuntu-latest",
            needs: ["build"],
            timeout: "15",
            permissions: false,
            steps: [
              { name: "actions/checkout@v4", uses: "actions/checkout@v4", run: "", shell: "", with: [], env: [] },
              { name: "Coverage", uses: "someorg/coverage-action@main", run: "", shell: "", with: [], env: [] },
              {
                name: "Publish",
                uses: "",
                run: "npm run release",
                shell: "bash",
                with: [],
                env: [["NPM_TOKEN", "${{ secrets.NPM_TOKEN }}"]],
              },
            ],
          },
        ],
      },
      // Nightly: a minute-level cron (billing) + pull_request_target checking out
      // the PR head (the pwn-request security lint).
      {
        path: ".github/workflows/nightly.yml",
        name: "Nightly",
        provider: "github",
        triggers: [
          { event: "schedule", detail: "*/5 * * * *" },
          { event: "pull_request_target", detail: "" },
          { event: "workflow_dispatch", detail: "" },
        ],
        concurrency: true,
        permissions: true,
        crons: ["*/5 * * * *"],
        jobs: [
          {
            id: "audit",
            name: "Audit",
            runsOn: "ubuntu-latest",
            needs: [],
            timeout: "30",
            permissions: false,
            steps: [
              {
                name: "actions/checkout@v4",
                uses: "actions/checkout@v4",
                run: "",
                shell: "",
                with: [["ref", "${{ github.event.pull_request.head.sha }}"]],
                env: [],
              },
              { name: "Audit", uses: "", run: "npm audit --production", shell: "", with: [], env: [] },
            ],
          },
        ],
      },
      // Release chain: tag push starts Release (creates a GitHub release) →
      // Docker (on: release, inferred dashed edge) → Verify (declared
      // workflow_run edge). Exercises the chain graph's three edge sources.
      {
        path: ".github/workflows/release.yml",
        name: "Release",
        provider: "github",
        triggers: [
          { event: "push", detail: "tags: v*" },
          { event: "workflow_dispatch", detail: "" },
        ],
        concurrency: true,
        permissions: true,
        crons: [],
        workflowRun: [],
        jobs: [
          {
            id: "publish",
            name: "Publish",
            runsOn: "ubuntu-latest",
            needs: [],
            timeout: "30",
            permissions: false,
            steps: [
              { name: "actions/checkout@v4", uses: "actions/checkout@v4", run: "", shell: "", with: [], env: [] },
              {
                name: "Create release",
                uses: "",
                run: "gh release create ${{ github.ref_name }} --generate-notes",
                shell: "",
                with: [],
                env: [],
              },
              {
                name: "Retry chocolatey",
                uses: "",
                run: "gh workflow run nightly.yml --ref main",
                shell: "",
                with: [],
                env: [],
              },
            ],
          },
        ],
      },
      {
        path: ".github/workflows/docker.yml",
        name: "Docker",
        provider: "github",
        triggers: [{ event: "release", detail: "types: published" }],
        concurrency: true,
        permissions: true,
        crons: [],
        workflowRun: [],
        jobs: [
          {
            id: "image",
            name: "Build image",
            runsOn: "ubuntu-latest",
            needs: [],
            timeout: "45",
            permissions: false,
            steps: [
              { name: "actions/checkout@v4", uses: "actions/checkout@v4", run: "", shell: "", with: [], env: [] },
              { name: "Push", uses: "", run: "docker buildx build --push .", shell: "", with: [], env: [] },
            ],
          },
        ],
      },
      {
        path: ".github/workflows/verify.yml",
        name: "Verify release",
        provider: "github",
        triggers: [{ event: "workflow_run", detail: "" }],
        concurrency: true,
        permissions: true,
        crons: [],
        workflowRun: ["Docker"],
        jobs: [
          {
            id: "check",
            name: "Check channels",
            runsOn: "ubuntu-latest",
            needs: [],
            timeout: "10",
            permissions: false,
            steps: [
              {
                name: "Smoke",
                uses: "",
                run: "curl -fsS https://registry.example/health",
                shell: "",
                with: [],
                env: [],
              },
            ],
          },
        ],
      },
      // Cloud Build config (a different provider): one "build" job, a step DAG via
      // waitFor (test→install, build-image→test…), container images as the step
      // "uses", env + masked secretEnv. No triggers (configured outside the file).
      {
        path: "cloudbuild.yaml",
        name: "cloudbuild",
        provider: "cloudbuild",
        triggers: [],
        concurrency: false,
        permissions: false,
        crons: [],
        workflowRun: [],
        jobs: [
          {
            id: "build",
            name: "build",
            runsOn: "",
            needs: [],
            timeout: "",
            permissions: false,
            steps: [
              { name: "install", uses: "node:20", run: "npm ci", shell: "", with: [], env: [], needs: [] },
              {
                name: "test",
                uses: "node:20",
                run: "npm test",
                shell: "",
                with: [],
                env: [["CI", "true"]],
                needs: ["install"],
              },
              {
                name: "build-image",
                uses: "gcr.io/cloud-builders/docker",
                run: "build -t gcr.io/$PROJECT_ID/node-api:$SHORT_SHA .",
                shell: "",
                with: [],
                env: [],
                needs: ["test"],
              },
              {
                name: "push",
                uses: "gcr.io/cloud-builders/docker",
                run: "push gcr.io/$PROJECT_ID/node-api:$SHORT_SHA",
                shell: "",
                with: [],
                env: [],
                needs: ["build-image"],
              },
              {
                name: "deploy",
                uses: "gcr.io/google.com/cloudsdktool/cloud-sdk",
                run: "gcloud run deploy node-api --image=gcr.io/$PROJECT_ID/node-api:$SHORT_SHA --region=$_REGION",
                shell: "",
                with: [],
                env: [["DEPLOY_TOKEN", "(secret)"]],
                needs: ["push"],
              },
            ],
          },
        ],
      },
    ],
  },
  // Action update overlay (GitHub tags), keyed by the full `uses` string: checkout
  // has a newer major (v5), setup-node is current (omitted → no badge). checkout
  // recurs across both workflows, so both sidebar items show 1 update.
  "cicd.actionUpdates": {
    available: true,
    updates: { "actions/checkout@v4": { latest: "v5.0.0", bump: "major" } },
  },
  // Scheduled jobs (cron) collected across sources, so the source groups show: a
  // crontab (local tz, comment labels, a business-hours expr with no pretty form,
  // and an invalid `0 25 * * *` → "invalid" chip), GitHub Actions + wrangler +
  // Vercel (all UTC), and a Kubernetes CronJob with an explicit IANA timezone.
  "schedule.list": {
    jobs: [
      {
        expr: "0 2 * * *",
        command: "/usr/local/bin/backup --incremental",
        name: "Nightly backup",
        source: "crontab",
        file: "ops/crontab",
        tz: "local",
      },
      {
        expr: "*/5 * * * *",
        command: "curl -fsS http://localhost:8080/health || systemctl restart api",
        name: "Health check",
        source: "crontab",
        file: "ops/crontab",
        tz: "local",
      },
      {
        expr: "15 9-17 * * 1-5",
        command: "php /var/www/app/cron/business-hours.php",
        name: "Business-hours sync",
        source: "crontab",
        file: "ops/crontab",
        tz: "local",
      },
      {
        expr: "0 25 * * *",
        command: "run-broken-job",
        name: "Broken job",
        source: "crontab",
        file: "ops/crontab",
        tz: "local",
      },
      {
        expr: "0 0 * * *",
        command: "",
        name: "Nightly",
        source: "github",
        file: ".github/workflows/nightly.yml",
        tz: "UTC",
      },
      {
        expr: "30 6 * * 1",
        command: "",
        name: "Weekly report",
        source: "github",
        file: ".github/workflows/report.yml",
        tz: "UTC",
      },
      {
        expr: "*/15 * * * *",
        command: "",
        name: "jobs",
        source: "wrangler",
        file: "apps/jobs/wrangler.toml",
        tz: "UTC",
      },
      { expr: "0 4 1 * *", command: "", name: "jobs", source: "wrangler", file: "apps/jobs/wrangler.toml", tz: "UTC" },
      {
        expr: "0 8 * * *",
        command: "/api/cron/digest",
        name: "/api/cron/digest",
        source: "vercel",
        file: "vercel.json",
        tz: "UTC",
      },
      {
        expr: "0 1 * * *",
        command: "/bin/report --full",
        name: "report-builder",
        source: "kubernetes",
        file: "k8s/cronjobs.yaml",
        tz: "America/New_York",
      },
    ],
  },
  // Schema drift: the declared (drizzle) schema vs the live DB. Exercises every
  // drift kind — a table only in code (needs migration), a table only in the DB
  // (orphan), a missing/extra column, a type mismatch and a nullability mismatch.
  "schema.drift": {
    supported: true,
    live: true,
    tool: "drizzle",
    connection: "Local",
    declaredTables: 6,
    drifts: [
      { kind: "missing-table", table: "audit_logs" },
      { kind: "extra-table", table: "legacy_sessions" },
      { kind: "missing-column", table: "users", column: "deleted_at" },
      { kind: "extra-column", table: "users", column: "legacy_flag" },
      { kind: "type-mismatch", table: "posts", column: "published_at", declared: "timestamptz", actual: "date" },
      { kind: "nullable-mismatch", table: "posts", column: "title", declared: "NOT NULL", actual: "NULL" },
    ],
  },
  // Platform / deploy config across three adapters: a Cloudflare wrangler.toml with
  // default + staging + production environments (Hyperdrive / R2 / queue producer +
  // consumer / service bindings, routes, crons, vars), a Vercel vercel.json (crons +
  // rewrite + region), and a Fly fly.toml (mount + port + env). The sidebar lists all
  // three; the bindings are grouped by kind with name → target.
  "platform.list": {
    configs: [
      {
        platform: "cloudflare",
        file: "apps/web/wrangler.toml",
        service: "web",
        runtime: "2025-01-01",
        environments: [
          {
            name: "default",
            bindings: [
              { kind: "hyperdrive", name: "DB", target: "00000000000000000000000000000000" },
              { kind: "bucket", name: "R2", target: "assets" },
              { kind: "queue", name: "JOBS", target: "jobs-queue" },
              { kind: "service", name: "JOBS_WORKER", target: "jobs" },
              { kind: "service", name: "AUTH", target: "auth-worker" },
            ],
            routes: [{ pattern: "example.com/*" }, { pattern: "www.example.com/*" }],
            crons: [],
            vars: [],
            secrets: [],
          },
          {
            name: "production",
            bindings: [
              { kind: "bucket", name: "R2", target: "assets-prod" },
              { kind: "queue", name: "JOBS", target: "jobs-queue-prod" },
            ],
            routes: [{ pattern: "example.com/*", detail: "custom domain" }],
            crons: [],
            vars: [],
            secrets: [],
          },
        ],
      },
      {
        platform: "cloudflare",
        file: "apps/jobs/wrangler.toml",
        service: "jobs",
        runtime: "2025-01-01",
        environments: [
          {
            name: "default",
            bindings: [
              { kind: "hyperdrive", name: "DB", target: "00000000000000000000000000000000" },
              { kind: "bucket", name: "R2", target: "assets" },
              { kind: "queue-consumer", name: "jobs-queue", target: "jobs-dlq" },
            ],
            routes: [],
            crons: ["0 3 * * *", "*/15 * * * *"],
            vars: [["LOG_LEVEL", "info"]],
            secrets: [
              { name: "API_TOKEN", value: "dev-abc123", inLocal: true, inTemplate: true },
              { name: "STRIPE_SECRET_KEY", value: "sk_test_51HxxxLOCAL", inLocal: true, inTemplate: true },
              { name: "SENTRY_DSN", value: "", inLocal: false, inTemplate: true },
              { name: "LEGACY_TOKEN", value: "local-only-xyz", inLocal: true, inTemplate: false },
            ],
          },
          {
            name: "staging",
            bindings: [{ kind: "bucket", name: "R2", target: "assets-staging" }],
            routes: [{ pattern: "staging.example.com", detail: "custom domain" }],
            crons: [],
            vars: [["AUTH_URL", "https://staging.example.com"]],
            secrets: [{ name: "API_TOKEN", value: "staging-token-xyz", inLocal: true, inTemplate: true }],
          },
          {
            name: "production",
            bindings: [{ kind: "bucket", name: "R2", target: "assets-prod" }],
            routes: [{ pattern: "example.com", detail: "custom domain" }],
            crons: [],
            vars: [],
            secrets: [
              { name: "API_TOKEN", value: "prod-local-dev", inLocal: true, inTemplate: true },
              { name: "DATABASE_URL", value: "", inLocal: false, inTemplate: true },
            ],
          },
        ],
      },
      {
        platform: "vercel",
        file: "vercel.json",
        service: "web",
        runtime: "hnd1, iad1",
        environments: [
          {
            name: "default",
            bindings: [],
            routes: [{ pattern: "/old", detail: "rewrite → /new" }],
            crons: ["0 8 * * *"],
            vars: [["NEXT_PUBLIC_API", "https://api.example.com"]],
          },
        ],
      },
      {
        platform: "fly",
        file: "fly.toml",
        service: "edge-proxy",
        runtime: "nrt",
        environments: [
          {
            name: "default",
            bindings: [{ kind: "mount", name: "data", target: "/var/lib/data" }],
            routes: [{ pattern: ":8080", detail: "http" }],
            crons: [],
            vars: [["PORT", "8080"]],
          },
        ],
      },
    ],
  },
  "iac.list": {
    stacks: [
      // Module-based Terraform (the common real-project shape): an env root
      // calling modules. The architecture view nests each call as a box filled
      // with its source stack's resources, wires module→module edges, and hides
      // the glue (IAM members / secret versions / random) behind the toggle.
      {
        tool: "terraform",
        name: "stg",
        file: "infra/envs/stg",
        variables: [{ name: "project_id" }, { name: "region", default: "asia-northeast1" }],
        outputs: [],
        providerConfigs: [{ provider: "google", attrs: { project: "var.project_id", region: "var.region" } }],
        tfvars: { project_id: "my-project-stg" },
        resources: [
          {
            id: "module.networking",
            type: "module",
            name: "networking",
            provider: "module",
            mode: "module",
            source: "../../modules/networking",
            dependsOn: [],
          },
          {
            id: "module.cloud_sql",
            type: "module",
            name: "cloud_sql",
            provider: "module",
            mode: "module",
            source: "../../modules/cloud-sql",
            dependsOn: ["module.networking"],
          },
          {
            id: "module.cloud_run",
            type: "module",
            name: "cloud_run",
            provider: "module",
            mode: "module",
            source: "../../modules/cloud-run",
            dependsOn: ["module.cloud_sql", "module.secrets", "google_service_account.runtime"],
          },
          {
            id: "module.lb",
            type: "module",
            name: "lb",
            provider: "module",
            mode: "module",
            source: "../../modules/lb",
            dependsOn: ["module.cloud_run"],
          },
          {
            id: "module.secrets",
            type: "module",
            name: "secrets",
            provider: "module",
            mode: "module",
            source: "../../modules/secrets",
            dependsOn: [],
          },
          {
            id: "google_service_account.runtime",
            type: "google_service_account",
            name: "runtime",
            provider: "google",
            mode: "managed",
            dependsOn: [],
          },
          {
            id: "google_project_iam_member.runtime_sql",
            type: "google_project_iam_member",
            name: "runtime_sql",
            provider: "google",
            mode: "managed",
            dependsOn: ["google_service_account.runtime"],
          },
        ],
      },
      {
        tool: "terraform",
        name: "networking",
        file: "infra/modules/networking",
        variables: [],
        outputs: [],
        resources: [
          {
            id: "google_compute_network.vpc",
            type: "google_compute_network",
            name: "vpc",
            provider: "google",
            mode: "managed",
            dependsOn: [],
          },
          {
            id: "google_compute_subnetwork.app",
            type: "google_compute_subnetwork",
            name: "app",
            provider: "google",
            mode: "managed",
            dependsOn: ["google_compute_network.vpc"],
          },
          {
            id: "google_compute_global_address.private_ip",
            type: "google_compute_global_address",
            name: "private_ip",
            provider: "google",
            mode: "managed",
            dependsOn: ["google_compute_network.vpc"],
          },
          {
            id: "google_service_networking_connection.psa",
            type: "google_service_networking_connection",
            name: "psa",
            provider: "google",
            mode: "managed",
            dependsOn: ["google_compute_global_address.private_ip"],
          },
        ],
      },
      {
        tool: "terraform",
        name: "cloud-sql",
        file: "infra/modules/cloud-sql",
        variables: [],
        outputs: [],
        resources: [
          {
            id: "google_sql_database_instance.main",
            type: "google_sql_database_instance",
            name: "main",
            provider: "google",
            mode: "managed",
            dependsOn: [],
          },
          {
            id: "google_sql_database.app",
            type: "google_sql_database",
            name: "app",
            provider: "google",
            mode: "managed",
            dependsOn: ["google_sql_database_instance.main"],
          },
          {
            id: "google_sql_user.app",
            type: "google_sql_user",
            name: "app",
            provider: "google",
            mode: "managed",
            dependsOn: ["google_sql_database_instance.main", "random_password.db"],
          },
          {
            id: "random_password.db",
            type: "random_password",
            name: "db",
            provider: "random",
            mode: "managed",
            dependsOn: [],
          },
          {
            id: "google_secret_manager_secret.db_password",
            type: "google_secret_manager_secret",
            name: "db_password",
            provider: "google",
            mode: "managed",
            dependsOn: [],
          },
          {
            id: "google_secret_manager_secret_version.db_password",
            type: "google_secret_manager_secret_version",
            name: "db_password",
            provider: "google",
            mode: "managed",
            dependsOn: ["google_secret_manager_secret.db_password", "random_password.db"],
          },
        ],
      },
      {
        tool: "terraform",
        name: "cloud-run",
        file: "infra/modules/cloud-run",
        variables: [],
        outputs: [],
        resources: [
          {
            id: "google_cloud_run_v2_service.app",
            type: "google_cloud_run_v2_service",
            name: "app",
            provider: "google",
            mode: "managed",
            dependsOn: [],
          },
          {
            id: "google_cloud_run_v2_job.db_migrate",
            type: "google_cloud_run_v2_job",
            name: "db_migrate",
            provider: "google",
            mode: "managed",
            dependsOn: [],
          },
          {
            id: "google_cloud_run_v2_service_iam_member.public",
            type: "google_cloud_run_v2_service_iam_member",
            name: "public",
            provider: "google",
            mode: "managed",
            dependsOn: ["google_cloud_run_v2_service.app"],
          },
        ],
      },
      {
        tool: "terraform",
        name: "lb",
        file: "infra/modules/lb",
        variables: [],
        outputs: [],
        resources: [
          {
            id: "google_compute_global_address.ip",
            type: "google_compute_global_address",
            name: "ip",
            provider: "google",
            mode: "managed",
            dependsOn: [],
          },
          {
            id: "google_compute_region_network_endpoint_group.neg",
            type: "google_compute_region_network_endpoint_group",
            name: "neg",
            provider: "google",
            mode: "managed",
            dependsOn: [],
          },
          {
            id: "google_compute_backend_service.backend",
            type: "google_compute_backend_service",
            name: "backend",
            provider: "google",
            mode: "managed",
            dependsOn: ["google_compute_region_network_endpoint_group.neg"],
          },
          {
            id: "google_compute_url_map.https",
            type: "google_compute_url_map",
            name: "https",
            provider: "google",
            mode: "managed",
            dependsOn: ["google_compute_backend_service.backend"],
          },
          {
            id: "google_compute_managed_ssl_certificate.cert",
            type: "google_compute_managed_ssl_certificate",
            name: "cert",
            provider: "google",
            mode: "managed",
            dependsOn: [],
          },
          {
            id: "google_compute_target_https_proxy.https",
            type: "google_compute_target_https_proxy",
            name: "https",
            provider: "google",
            mode: "managed",
            dependsOn: ["google_compute_url_map.https", "google_compute_managed_ssl_certificate.cert"],
          },
          {
            id: "google_compute_global_forwarding_rule.https",
            type: "google_compute_global_forwarding_rule",
            name: "https",
            provider: "google",
            mode: "managed",
            dependsOn: ["google_compute_target_https_proxy.https", "google_compute_global_address.ip"],
          },
        ],
      },
      {
        tool: "terraform",
        name: "secrets",
        file: "infra/modules/secrets",
        variables: [],
        outputs: [],
        resources: [
          {
            id: "google_secret_manager_secret.this",
            type: "google_secret_manager_secret",
            name: "this",
            provider: "google",
            mode: "managed",
            dependsOn: [],
          },
          {
            id: "google_secret_manager_secret_version.placeholder",
            type: "google_secret_manager_secret_version",
            name: "placeholder",
            provider: "google",
            mode: "managed",
            dependsOn: ["google_secret_manager_secret.this"],
          },
          {
            id: "google_secret_manager_secret_iam_member.accessor",
            type: "google_secret_manager_secret_iam_member",
            name: "accessor",
            provider: "google",
            mode: "managed",
            dependsOn: ["google_secret_manager_secret.this"],
          },
        ],
      },
      // Terraform module with a VPC → subnet → instance → db dependency chain,
      // a data source, a module, and inputs/outputs.
      {
        tool: "terraform",
        name: "infra",
        file: "infra",
        variables: [
          { name: "instance_type", type: "string", default: "t3.micro", description: "EC2 size for the web tier" },
          { name: "azs", type: "list(string)", default: '["us-east-1a", "us-east-1b"]' },
        ],
        outputs: [
          { name: "web_public_ip", value: "aws_instance.web.public_ip", description: "Public IP of the web server" },
        ],
        resources: [
          { id: "aws_vpc.main", type: "aws_vpc", name: "main", provider: "aws", mode: "managed", dependsOn: [] },
          {
            id: "aws_subnet.a",
            type: "aws_subnet",
            name: "a",
            provider: "aws",
            mode: "managed",
            dependsOn: ["aws_vpc.main"],
          },
          {
            id: "aws_subnet.b",
            type: "aws_subnet",
            name: "b",
            provider: "aws",
            mode: "managed",
            dependsOn: ["aws_vpc.main"],
          },
          { id: "data.aws_ami.ubuntu", type: "aws_ami", name: "ubuntu", provider: "aws", mode: "data", dependsOn: [] },
          {
            id: "aws_instance.web",
            type: "aws_instance",
            name: "web",
            provider: "aws",
            mode: "managed",
            dependsOn: ["aws_subnet.a", "data.aws_ami.ubuntu"],
          },
          {
            id: "aws_db_instance.db",
            type: "aws_db_instance",
            name: "db",
            provider: "aws",
            mode: "managed",
            dependsOn: ["aws_subnet.a", "aws_subnet.b"],
          },
          {
            id: "google_storage_bucket.backups",
            type: "google_storage_bucket",
            name: "backups",
            provider: "google",
            mode: "managed",
            dependsOn: [],
          },
          { id: "module.logging", type: "module", name: "logging", provider: "module", mode: "module", dependsOn: [] },
        ],
      },
      // CloudFormation/SAM stack: a Lambda depending on a bucket and a queue.
      {
        tool: "cloudformation",
        name: "app.template.yaml",
        file: "cloudformation/app.template.yaml",
        variables: [{ name: "Stage", type: "String", default: "prod", description: "Deployment stage" }],
        outputs: [{ name: "FuncArn", value: "!GetAtt Func.Arn" }],
        resources: [
          { id: "Bucket", type: "AWS::S3::Bucket", name: "Bucket", provider: "aws", mode: "managed", dependsOn: [] },
          { id: "Queue", type: "AWS::SQS::Queue", name: "Queue", provider: "aws", mode: "managed", dependsOn: [] },
          {
            id: "Func",
            type: "AWS::Serverless::Function",
            name: "Func",
            provider: "aws",
            mode: "managed",
            dependsOn: ["Bucket", "Queue"],
          },
        ],
      },
    ],
  },
};

// BS_PLATFORM_NONE=1 simulates a project with no deploy config → the empty state.
if (process.env.BS_PLATFORM_NONE) DATA["platform.list"] = { configs: [] };
// BS_UNTRUSTED=1: like the host, Worker secrets cross with their names only.
if (process.env.BS_UNTRUSTED)
  for (const c of DATA["platform.list"].configs)
    for (const e of c.environments) for (const s of e.secrets ?? []) s.value = "";
// BS_ROUTES_NONE=1 → no file-convention router detected (Routes empty state).
// BS_ROUTES_TRUNC=1 → the first router hit the host's file cap (partial banner).
if (process.env.BS_ROUTES_NONE) DATA["routes.list"] = { routers: [] };
if (process.env.BS_ROUTES_TRUNC) DATA["routes.list"].routers[0].truncated = true;
// BS_I18N_NONE=1 → no locale catalogs (i18n empty state); BS_I18N_CLEAN=1 →
// the only catalog is fully in sync (clean state).
if (process.env.BS_I18N_NONE) DATA["i18n.list"] = { catalogs: [], truncated: false };

// BS_CLAUDE_NONE=1 → no .claude/ config (agent config empty states);
// BS_CLAUDE_CLEAN=1 → config with no lint findings (clean state).
if (process.env.BS_CLAUDE_NONE) DATA["agent.config"] = { present: false, hooks: [], extensions: [] };
if (process.env.BS_CLAUDE_CLEAN)
  DATA["agent.config"] = {
    present: true,
    hooks: [
      {
        event: "PostToolUse",
        source: "project",
        matchers: [
          {
            matcher: "Edit|Write",
            commands: [
              {
                type: "command",
                command: 'sh "$CLAUDE_PROJECT_DIR/.claude/hooks/format.sh"',
                script: ".claude/hooks/format.sh",
                missing: false,
              },
            ],
          },
        ],
      },
    ],
    extensions: [
      {
        type: "skill",
        name: "drawio",
        declaredName: "drawio",
        description: "Generate draw.io diagrams.",
        path: ".claude/skills/drawio/SKILL.md",
        source: "project",
        tools: [],
        model: "",
        argumentHint: "",
      },
    ],
  };
if (process.env.BS_I18N_CLEAN) DATA["i18n.list"] = { catalogs: [DATA["i18n.list"].catalogs[1]], truncated: false };
// BS_DETECT_MULTI=1 makes detection return several DB connections so the Add-database
// form shows the "pick which to use" chooser instead of prefilling the first.
if (process.env.BS_DETECT_MULTI)
  DATA["tool.detect"] = {
    database: [
      {
        name: "app_db",
        kind: "PostgreSQL",
        host: "localhost",
        port: 5432,
        user: "app",
        password: "${APP_DB_PASSWORD}",
        database: "app",
      },
      {
        name: "analytics",
        kind: "PostgreSQL",
        host: "localhost",
        port: 5544,
        user: "analytics",
        password: "${ANALYTICS_DB_PASSWORD}",
        database: "events",
      },
      {
        name: "cache",
        kind: "MySQL",
        host: "127.0.0.1",
        port: 3306,
        user: "root",
        password: "${MYSQL_ROOT_PASSWORD}",
        database: "sessions",
      },
    ],
    compose: "docker-compose.yml",
    envFiles: [".env"],
  };

// BS_SCHED_NONE=1 simulates a project with no scheduled jobs → the empty state.
if (process.env.BS_SCHED_NONE) DATA["schedule.list"] = { jobs: [] };

// BS_IAC_NONE=1 → no IaC stacks (empty state). BS_IAC_ONE=1 → a single stack (no
// sidebar). BS_IAC_NODEPS=1 → resources with no dependencies (isolated nodes).
if (process.env.BS_IAC_NONE) DATA["iac.list"] = { stacks: [] };
if (process.env.BS_IAC_ONE) DATA["iac.list"] = { stacks: [DATA["iac.list"].stacks[0]] };
if (process.env.BS_IAC_NODEPS)
  DATA["iac.list"] = {
    stacks: [
      {
        ...DATA["iac.list"].stacks[0],
        resources: DATA["iac.list"].stacks[0].resources.map((r) => ({ ...r, dependsOn: [] })),
      },
    ],
  };

// Schema-drift state toggles: in-sync (no drift), unsupported (no declared schema),
// and not-live (connection can't be compared — no fake drift).
if (process.env.BS_DRIFT_INSYNC)
  DATA["schema.drift"] = {
    supported: true,
    live: true,
    tool: "drizzle",
    connection: "Local",
    declaredTables: 6,
    drifts: [],
  };
if (process.env.BS_DRIFT_UNSUPPORTED) DATA["schema.drift"] = { supported: false };
if (process.env.BS_DRIFT_NOTLIVE)
  DATA["schema.drift"] = { supported: true, live: false, tool: "drizzle", connection: "Staging", declaredTables: 6 };

if (existsSync(realSchemaPath)) DATA["db.schema"] = JSON.parse(readFileSync(realSchemaPath, "utf8"));

// BS_DB_WIDE=1 feeds the Data grid a table with many columns, long column names
// and a couple of very long values (a user-agent string, a JSON blob) — the case
// where the grid must scroll horizontally and cap a giant cell instead of being
// clipped by the panel. Exercises the data-grid scroll + ellipsis behaviour.
if (process.env.BS_DB_WIDE) {
  const seed = [
    {
      email_address: "tanaka.taro.with.a.rather.long.address@example-corporation.co.jp",
      full_display_name: "田中 太郎 (Taro Tanaka)",
      subscription_plan_identifier: "enterprise_annual_2026_spring_promo",
      last_login_user_agent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      billing_metadata:
        '{"plan":"enterprise","seats":250,"renewal":"2026-12-01","addons":["sso","audit-log","priority-support"]}',
    },
    {
      email_address: "h.sato@example.com",
      full_display_name: "佐藤 花子",
      subscription_plan_identifier: "team_monthly",
      last_login_user_agent: "Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/126.0",
      billing_metadata: null,
    },
    {
      email_address: "ichiro.suzuki@example.org",
      full_display_name: "鈴木 一郎",
      subscription_plan_identifier: "free",
      last_login_user_agent: "PostmanRuntime/7.39.0",
      billing_metadata: '{"plan":"free"}',
    },
  ];
  // ~40 rows so the grid fills the viewport and scrolls vertically (sticky header
  // test); the long columns force horizontal scroll (clip test).
  DATA["db.rows"] = {
    columns: [
      "id",
      "email_address",
      "full_display_name",
      "subscription_plan_identifier",
      "last_login_user_agent",
      "billing_metadata",
      "created_at",
    ],
    rows: Array.from({ length: 40 }, (_, i) => ({
      id: i + 1,
      ...seed[i % seed.length],
      created_at: "2026-01-02T03:04:05Z",
    })),
    hasMore: true,
  };
}

// BS_MIG_SAMPLE=1 simulates switching to a non-live connection (Staging): applied
// status falls back to sample data, which the UI must flag rather than show as real.
if (process.env.BS_MIG_SAMPLE) Object.assign(DATA["migration.status"], { live: false, connection: "Staging" });

// BS_MIG_UNCONFIGURED=1 simulates no `migrations` section → the in-screen setup form.
if (process.env.BS_MIG_UNCONFIGURED) DATA["migration.status"] = { configured: false };

// BS_MIG_UNINIT=1 simulates a configured project whose tracking table doesn't exist
// yet (e.g. a fresh drizzle DB) → the generic "not initialized" notice.
if (process.env.BS_MIG_UNINIT)
  Object.assign(DATA["migration.status"], { initialized: false, table: "__drizzle_migrations", applied: 0 });

// BS_MIG_SCHEMA_CLEAN=1 reconstructs a schema with no issues → the "no schema
// warnings" clean state of the resulting-schema section.
if (process.env.BS_MIG_SCHEMA_CLEAN)
  DATA["migration.schema"] = {
    available: true,
    schema: {
      dialect: "postgres",
      relations: [{ fromTable: "posts", fromColumn: "user_id", toTable: "users", toColumn: "id", onDelete: "CASCADE" }],
      tables: [
        {
          name: "users",
          columns: [{ name: "id", type: "text", pk: true, fk: false, nullable: false, comment: "", default: "" }],
          indexes: [{ name: "users_pkey", columns: "id", unique: true, primary: true, partial: false }],
        },
        {
          name: "posts",
          columns: [
            { name: "id", type: "text", pk: true, fk: false, nullable: false, comment: "", default: "" },
            { name: "user_id", type: "text", pk: false, fk: true, nullable: false, comment: "", default: "" },
          ],
          indexes: [
            { name: "posts_pkey", columns: "id", unique: true, primary: true, partial: false },
            { name: "posts_user_id_idx", columns: "user_id", unique: false, primary: false, partial: false },
          ],
        },
      ],
    },
  };
// BS_MIG_SCHEMA_UNAVAIL=1 = a tool whose migrations can't be reconstructed (non-SQL) → section hidden.
if (process.env.BS_MIG_SCHEMA_UNAVAIL) DATA["migration.schema"] = { available: false };

// BS_PKG_NOT_INSTALLED=1 simulates a project whose deps aren't installed (no
// node_modules): the Partial banner shows and every Installed cell is "—".
if (process.env.BS_PKG_NOT_INSTALLED) DATA["packages.installed"] = { installedDir: false, installed: {} };

// BS_PKG_VULN_UNAVAIL=1 simulates the OSV lookup failing (offline): the audit is
// unavailable, so the UI shows the "unknown" notice rather than implying clean.
if (process.env.BS_PKG_VULN_UNAVAIL) DATA["packages.audit"] = { available: false, vulns: {} };

// BS_PKG_VER_UNIFORM=1 aligns every manifest version (and the internal pin) —
// the Versions tab's clean state (green "versions are consistent").
if (process.env.BS_PKG_VER_UNIFORM) {
  for (const m of DATA["packages.list"].manifests) {
    if (m.version) m.version = "1.0.0";
    for (const d of m.deps) if (d.name === "blog-core") d.range = "1.0.0";
  }
}

// BS_PKG_LOCKSTEP=1 declares lockstep intent (`packages.lockstep: true`): the
// Versions tab upgrades mixed versions to a warning and marks outlier groups.
if (process.env.BS_PKG_LOCKSTEP) DATA["packages.list"].lockstep = true;

// BS_PKG_OUTDATED_UNAVAIL=1 simulates every registry probe failing (offline): the
// outdated check is unavailable → the "update status unknown" banner, no badges.
if (process.env.BS_PKG_OUTDATED_UNAVAIL) DATA["packages.outdated"] = { available: false, latest: {} };

// BS_PKG_NO_TREE=1 simulates an ecosystem/leaf with no transitive data (e.g. Go):
// the dependency graph falls back to the flat text list.
if (process.env.BS_PKG_NO_TREE)
  DATA["packages.tree"] = {
    root: "express",
    nodes: [{ id: "express", version: "4.19.2", vulns: 0, internal: false }],
    edges: [],
    truncated: false,
  };

// BS_SCRIPTS_NONE=1 simulates a manifest with no scripts (e.g. a Cargo crate).
if (process.env.BS_SCRIPTS_NONE) DATA["packages.scripts"] = { scripts: [] };

// BS_INFRA_BIG=1 simulates a larger compose (2 networks, depends_on chains) so the
// Layered placement (vs the old single left-to-right row) is visible.
if (process.env.BS_INFRA_BIG) {
  const svc = (name, image, deps, nets, vols = [], profiles = []) => ({
    name,
    image,
    ports: [],
    dependsOn: deps,
    networks: nets,
    volumes: vols,
    profiles,
    status: "unknown",
  });
  DATA["infra.graph"] = {
    services: [
      svc("nginx", "nginx:1.27", ["web"], ["frontend"]),
      svc("web", "registry.example.com/acme/blog-web-frontend:v2.10.4-rc1", ["api", "redis"], ["frontend", "backend"]),
      svc("api", "blog-api:dev", ["db", "redis", "queue"], ["backend"]),
      svc("worker", "blog-api:dev", ["db", "queue", "redis"], ["backend"]),
      svc("queue", "rabbitmq:3", [], ["backend"], ["prometheus-longterm-metrics-storage"]),
      svc("db", "postgres:16", [], ["backend"], ["pgdata"]),
      svc("redis", "redis:7", [], ["backend"], ["redis-data"]),
      svc("migrate", "blog-api:dev", ["db"], ["backend"], [], ["tools"]),
    ],
    networks: ["frontend", "backend"],
    volumes: [{ name: "pgdata" }, { name: "redis-data" }, { name: "prometheus-longterm-metrics-storage" }],
  };
  DATA["infra.runtime"] = {
    services: {
      nginx: "running",
      web: "running",
      api: "running",
      worker: "running",
      queue: "running",
      db: "running",
      redis: "running",
      migrate: "absent",
    },
    volumes: { pgdata: "512MB", "redis-data": "48MB", "prometheus-longterm-metrics-storage": "2.3GB" },
  };
  // Hub images get update markers (nginx minor, postgres/redis/rabbitmq major); the
  // private-registry (web) and locally-built (api/worker/migrate) images are skipped.
  DATA["infra.imageUpdates"] = {
    available: true,
    updates: {
      nginx: { tag: "1.28", bump: "minor" },
      db: { tag: "17", bump: "major" },
      redis: { tag: "8", bump: "major" },
      queue: { tag: "4", bump: "major" },
    },
  };
}

// BS_INFRA_IMG_UNAVAIL=1 simulates every Docker Hub probe failing (offline): the
// image-update check is unavailable → the "unknown" chip, no node markers.
if (process.env.BS_INFRA_IMG_UNAVAIL) DATA["infra.imageUpdates"] = { available: false, updates: {} };

// BS_IMG_NOSCAN=1 simulates no vulnerability scanner installed (Trivy/Grype absent):
// image.vulns is unavailable → the "Scan off" hint, no vuln badges (updates remain).
if (process.env.BS_IMG_NOSCAN) DATA["image.vulns"] = { available: false, vulns: {} };

// BS_CICD_NONE=1 empties the workflow list — the CI/CD area's empty state
// (both the list tab and the chain graph show the "no workflows" notice).
if (process.env.BS_CICD_NONE) DATA["cicd.list"] = { workflows: [] };

// BS_CICD_ACTION_UNAVAIL=1 simulates every GitHub tags probe failing (offline): the
// action-update check is unavailable → the "unknown" chip, no step/sidebar badges.
if (process.env.BS_CICD_ACTION_UNAVAIL) DATA["cicd.actionUpdates"] = { available: false, updates: {} };

// BS_ONLINE_OFF=1 simulates backendStudio.onlineChecks = false: the host makes no
// request, so every online lookup reports "not checked" (and the settings flag
// above is false, which makes the banners say why).
if (process.env.BS_ONLINE_OFF) {
  DATA["packages.audit"] = { available: false, vulns: {} };
  DATA["packages.outdated"] = { available: false, latest: {} };
  DATA["infra.imageUpdates"] = { available: false, updates: {} };
  DATA["docker.imageUpdates"] = { available: false, updates: {} };
  DATA["image.vulns"] = { available: false, vulns: {} };
  DATA["cicd.actionUpdates"] = { available: false, updates: {} };
  DATA["packages.overview"] = {
    manifests: Object.fromEntries(
      Object.keys(DATA["packages.overview"].manifests).map((m) => [
        m,
        { vulns: 0, vulnAvailable: false, outdated: 0, outdatedAvailable: false, worstBump: "" },
      ]),
    ),
  };
}

// BS_ERD_CYCLE=1 builds a 2-table reference cycle (employees ↔ teams). With the
// layered engine one edge must become a back-edge, so a PK lands left of its FK
// and the relation has to wrap around the outside — the case the left gutter and
// wrap routing must keep on-canvas (the layered layout never produces the old "PK in the
// leftmost column" arrangement on its own, since it ranks PK tables to the right).
if (process.env.BS_ERD_CYCLE) {
  const col = (name, type, extra = {}) => ({
    name,
    type,
    pk: false,
    fk: false,
    nullable: false,
    comment: "",
    default: "",
    ...extra,
  });
  DATA["db.schema"] = {
    dialect: "postgres",
    tables: [
      {
        name: "employees",
        columns: [col("id", "integer", { pk: true }), col("team_id", "integer", { fk: true })],
        indexes: [
          { name: "employees_pkey", columns: "id", unique: true, primary: true },
          { name: "employees_team_id_idx", columns: "team_id", unique: false, primary: false },
        ],
      },
      {
        name: "teams",
        columns: [col("id", "integer", { pk: true }), col("lead_id", "integer", { fk: true })],
        indexes: [
          { name: "teams_pkey", columns: "id", unique: true, primary: true },
          { name: "teams_lead_id_idx", columns: "lead_id", unique: false, primary: false },
        ],
      },
    ],
    relations: [
      { fromTable: "employees", fromColumn: "team_id", toTable: "teams", toColumn: "id", cardinality: "1:N" },
      { fromTable: "teams", fromColumn: "lead_id", toTable: "employees", toColumn: "id", cardinality: "1:1" },
    ],
  };
}

// BS_ERD_STRESS=1 builds a hub→{a,b,c,d} schema: four leaf tables land in one
// rank and stack vertically, each tall (many columns + a long wrapping comment), so
// any height under-estimate makes the stacked cards overlap. Regression fixture for
// the card-height math (per-column border, card border, multi-line comment wrap).
if (process.env.BS_ERD_STRESS) {
  const col = (name, type, extra = {}) => ({
    name,
    type,
    pk: false,
    fk: false,
    nullable: true,
    comment: "",
    default: "",
    ...extra,
  });
  // Long comments that wrap to several lines — the height the single-line COMMENT_H
  // constant misses unless wrapping is estimated from the card width.
  const longComment =
    "Canonical identifier shared across every downstream service and external billing or integration system; immutable once written and never reused even after the owning record is deleted.";
  const longComment2 =
    "Denormalized snapshot kept in sync by the worker; do not write directly — it is overwritten on every reconciliation pass and exists only to avoid a join on the hot read path.";
  const leaf = (name) => ({
    name,
    columns: [
      col("id", "bigint", { pk: true, nullable: false }),
      col("hub_id", "bigint", { fk: true, nullable: false, comment: longComment }),
      col("label", "character varying(255)", { nullable: false, comment: longComment2 }),
      col("status", "text", { nullable: false, default: "'active'::text" }),
      col("payload", "jsonb"),
      col("created_at", "timestamp without time zone", { nullable: false, default: "now()" }),
      col("updated_at", "timestamp without time zone", { nullable: false, default: "now()" }),
    ],
    indexes: [{ name: `${name}_pkey`, columns: "id", unique: true, primary: true }],
  });
  DATA["db.schema"] = {
    dialect: "postgres",
    tables: [
      {
        name: "hub",
        columns: [
          col("id", "bigint", { pk: true, nullable: false }),
          col("a_id", "bigint", { fk: true }),
          col("b_id", "bigint", { fk: true }),
          col("c_id", "bigint", { fk: true }),
          col("d_id", "bigint", { fk: true }),
        ],
        indexes: [{ name: "hub_pkey", columns: "id", unique: true, primary: true }],
      },
      leaf("a"),
      leaf("b"),
      leaf("c"),
      leaf("d"),
    ],
    relations: ["a", "b", "c", "d"].map((t) => ({
      fromTable: "hub",
      fromColumn: `${t}_id`,
      toTable: t,
      toColumn: "id",
      cardinality: "1:N",
      onDelete: "CASCADE",
    })),
  };
}

// BS_CONN_SAMPLE flags a connection as non-live (its ${VAR} resolve to nothing),
// so the Database area shows the "sample data" pill on the switcher. "1" = the
// default active connection (Local); otherwise the named connection.
const SAMPLE_CONN = process.env.BS_CONN_SAMPLE;
const connLive = (name) => !(SAMPLE_CONN && (SAMPLE_CONN === "1" ? name === "Local" : name === SAMPLE_CONN));

// `crash` = a channel answered with null instead of its canned data, so the screen
// reading it throws while rendering (`state.data.x` on null). That is the fixture
// for the screen error boundary: smoke.mjs passes a channel to prove a crash stays
// inside its screen, and BS_CRASH=<channel> lets render.mjs shoot the Error state
// by hand (`BS_CRASH=routes.list node scripts/render.mjs '@routes'`).
function html(tools, stall = false, crash = process.env.BS_CRASH || "") {
  const config = {
    database: {
      connections: [
        { name: "Local", kind: "PostgreSQL", live: connLive("Local") },
        { name: "Staging", kind: "PostgreSQL", provider: "neon", live: connLive("Staging") },
        { name: "Production", kind: "PostgreSQL", provider: "aws", live: connLive("Production") },
      ],
      migrations: { tool: "dbmate", dir: "db/migrations", table: "schema_migrations" },
    },
    containers: { compose: "docker-compose.yml", project: "blog" },
  };
  if (tools) config.tools = tools;
  return `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"/>
<style>${css}</style>
<style>html,body{margin:0;height:100%}</style>
<script>
  const DATA = ${jsonForScript(DATA)};
  // pg timestamp columns reach the webview as Date objects (structured clone), so
  // the grid runs them through formatTimestamp. JSON injection above turns them into
  // strings, so revive the timestamp column here to mirror production.
  for (const key of ["db.rows", "__dbRowsPage2__", "__dbRowsFiltered__", "__dbRowsSorted__"]) {
    for (const r of (DATA[key] && DATA[key].rows) || []) {
      if (typeof r.created_at === "string") r.created_at = new Date(r.created_at);
    }
  }
  // STALL=true ("^loading") never resolves any request → screenshot skeletons.
  // STALL="<channel>" ("^stall:<channel>") withholds only that channel → e.g. show
  // the infra structure while its async runtime overlay is still pending.
  const STALL = ${jsonForScript(stall)};
  // CRASH = the one channel answered with null, so its screen throws while rendering.
  const CRASH = ${jsonForScript(crash)};
  // BS_UNTRUSTED=1: the host refuses what an untrusted workspace may not do.
  const UNTRUSTED = ${jsonForScript(Boolean(process.env.BS_UNTRUSTED))};
  const UNTRUSTED_MESSAGE = "This workspace is not trusted, so Backend Studio does not connect to databases, run docker or show environment values.";
  const NEEDS_TRUST = /^(db.(?!sqlLog)|docker.|migration.(status|schema)|schema.drift|infra.runtime|image.vulns|env.list)/;
  window.acquireVsCodeApi = () => ({
    postMessage: (m) => {
      if (m && m.type === "request" && UNTRUSTED && NEEDS_TRUST.test(m.channel)) {
        setTimeout(() => window.postMessage({ type: "response", id: m.id, ok: false, error: UNTRUSTED_MESSAGE }, "*"), 0);
        return;
      }
      if (m && m.type === "request" && STALL !== true && STALL !== m.channel) {
        const data = CRASH && m.channel === CRASH
          ? null
          : m.channel === "migration.file"
          ? (DATA.__migFiles__[m.params && m.params.file] || { file: m.params && m.params.file, found: false, marked: false, up: "", down: "" })
          : m.channel === "packages.installed"
          ? ((m.params && DATA.__pkgInstalled__[m.params.manifest]) || DATA["packages.installed"])
          : m.channel === "packages.outdated"
          ? ((m.params && DATA.__pkgOutdated__[m.params.manifest]) || DATA["packages.outdated"])
          : m.channel === "packages.advisories"
          ? { advisories: (m.params && DATA.__advisories__[m.params.name]) || [] }
          : m.channel === "db.rows"
          ? ((m.params && m.params.filters && m.params.filters.length) ? DATA.__dbRowsFiltered__
            : (m.params && m.params.sort) ? DATA.__dbRowsSorted__
            : (m.params && m.params.page > 0) ? DATA.__dbRowsPage2__
            : DATA["db.rows"])
          : (DATA[m.channel] || {});
        setTimeout(() => window.postMessage({ type: "response", id: m.id, ok: true, data }, "*"), 0);
      }
    },
    getState: () => undefined, setState: () => {},
  });
  window.__BACKEND_STUDIO_MODE__ = "panel";
  window.__BACKEND_STUDIO_LOCALE__ = "ja";
  // BS_NO_CONFIG=1 simulates a project with no .backend.yml (empty-start + Add flow).
  window.__BACKEND_STUDIO_HAS_CONFIG__ = ${!process.env.BS_NO_CONFIG};
  window.__BACKEND_STUDIO_CONFIG__ = ${jsonForScript(config)};
  // BS_TZ=<IANA> sets the display time-zone setting (date/time formatting); "auto" = system.
  // BS_ONLINE_OFF=1 simulates backendStudio.onlineChecks = false.
  // BS_TWO_FINGER_SCROLL=zoom simulates backendStudio.twoFingerScroll = "zoom" (default "zoom").
  window.__BACKEND_STUDIO_SETTINGS__ = { language: "auto", timezone: ${jsonForScript(process.env.BS_TZ || "auto")}, twoFingerScroll: ${jsonForScript(process.env.BS_TWO_FINGER_SCROLL || "zoom")}, onlineChecks: ${!process.env.BS_ONLINE_OFF} };
  window.__BACKEND_STUDIO_CONFIG_PROBLEMS__ = ${jsonForScript(PROBLEMS)};
  window.__BACKEND_STUDIO_TRUSTED__ = ${!process.env.BS_UNTRUSTED};
  // BS_ACTIVE_AREA=<id> mimics the host opening a just-added tool's area on reload.
  window.__BACKEND_STUDIO_ACTIVE_AREA__ = ${jsonForScript(process.env.BS_ACTIVE_AREA || null)};
</script></head>
<body><div id="root"></div><script>${js}</script></body></html>`;
}

// Target syntax:
//   "area"          → show only that area (tools=[area])
//   "area#tab"      → that area, click the tab
//   "@"             → ALL areas (full activity bar), default view
//   "@area" / "@area#tab" → all areas, click that area (and tab) — the real nav

// Layout invariants of the shared chrome, evaluated in the page: every child of
// the top bar / sticky toolbars / sticky footer must stay inside its bar's box
// (vertically), the main content must start below the top bar, and sticky
// toolbars/footers must hug their edges. Returns a list of human-readable
// issues — empty means the chrome is intact. `render` prints them,
// `smoke` fails the run on them.
export const chromeIssues = () => {
  const out = [];
  const within = (bar, label) => {
    const b = bar.getBoundingClientRect();
    for (const child of bar.querySelectorAll("*")) {
      const c = child.getBoundingClientRect();
      if (c.height === 0 || c.width === 0) continue;
      if (c.bottom > b.bottom + 1 || c.top < b.top - 1) {
        out.push(`${label} child escapes vertically: <${child.tagName.toLowerCase()} class="${child.className}">`);
      }
    }
  };
  const topbar = document.querySelector(".topbar");
  if (topbar) {
    within(topbar, "topbar");
    const main = document.querySelector(".main");
    if (main) {
      const t = topbar.getBoundingClientRect();
      const m = main.getBoundingClientRect();
      if (m.top < t.bottom - 1)
        out.push(`main overlaps topbar (main.top=${Math.round(m.top)} < topbar.bottom=${Math.round(t.bottom)})`);
    }
  }
  document.querySelectorAll(".list-toolbar, .list-footer, .filter-bar").forEach((bar) => {
    within(bar, bar.className);
  });
  // A list-toolbar that is the first thing in .main must sit flush under
  // the top bar (its -20px margin exists to cancel .main's padding).
  const mainBox = document.querySelector(".main");
  const firstToolbar = mainBox?.querySelector(".list-toolbar");
  if (mainBox && firstToolbar) {
    // "First content" = the toolbar sits on the first-descendant chain of
    // .main (screens like Packages legitimately place a header above it).
    let isFirst = false;
    for (let n = mainBox.firstElementChild; n; n = n.firstElementChild) {
      if (n === firstToolbar) {
        isFirst = true;
        break;
      }
    }
    const gap = firstToolbar.getBoundingClientRect().top - mainBox.getBoundingClientRect().top + mainBox.scrollTop * 0;
    if (isFirst && mainBox.scrollTop === 0 && Math.abs(gap) > 1) {
      out.push(`list-toolbar not flush under topbar (gap ${Math.round(gap)}px)`);
    }
    // While scrolled, a sticky toolbar must hug the top edge (no see-through strip).
    if (isFirst && mainBox.scrollHeight > mainBox.clientHeight + 60) {
      mainBox.scrollTop = 300;
      const stuck = firstToolbar.getBoundingClientRect().top - mainBox.getBoundingClientRect().top;
      mainBox.scrollTop = 0;
      if (Math.abs(stuck) > 1) out.push(`stuck list-toolbar floats ${Math.round(stuck)}px below the top edge`);
    }
  }
  const footer = document.querySelector(".list-footer");
  if (footer && mainBox) {
    const fGap = mainBox.getBoundingClientRect().bottom - footer.getBoundingClientRect().bottom;
    if (Math.abs(fGap) > 1) out.push(`list-footer not flush with the bottom edge (gap ${Math.round(fGap)}px)`);
  }
  const body = document.querySelector(".body");
  const mainEl = document.querySelector(".main");
  if (body && mainEl && mainEl.getBoundingClientRect().width < 120) {
    out.push(`main squeezed to ${Math.round(mainEl.getBoundingClientRect().width)}px`);
  }
  return [...new Set(out)];
};

export { root, html };
