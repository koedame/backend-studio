import test from "node:test";
import assert from "node:assert/strict";
import { honoRoutes, parseHonoFile } from "./hono.ts";
import type { RouteFile } from "./routes.ts";

const f = (path: string, content: string): RouteFile => ({ path, content });

test("リテラルなメソッド呼び出しから method と path を取ること（任意の変数名・generics 付き）", () => {
  const routes = honoRoutes(
    [
      f(
        "index.ts",
        `
    import { Hono } from "hono";
    const rpc = new Hono<{ Bindings: Env }>();
    rpc.get("/healthz", (c) => c.text("ok"));
    rpc.post("/run", async (c) => c.json({ ok: true }));
  `,
      ),
    ],
    "src",
  );
  assert.deepEqual(
    routes.map((r) => [r.path, r.methods, r.methodsKnown]),
    [
      ["/healthz", ["GET"], true],
      ["/run", ["POST"], true],
    ],
  );
  assert.equal(routes[0].file, "src/index.ts");
  assert.equal(routes[0].kind, "api");
});

test("on(['GET','POST'], path) は複数メソッド、all は methodsKnown=false になること", () => {
  const routes = honoRoutes(
    [
      f(
        "app.ts",
        `
    import { Hono } from "hono";
    const app = new Hono();
    app.on(["GET", "POST"], "/api/auth/*", (c) => auth(c));
    app.all("*", (c) => rr7(c));
  `,
      ),
    ],
    "workers",
  );
  const auth = routes.find((r) => r.path === "/api/auth/*")!;
  assert.deepEqual(auth.methods, ["GET", "POST"]);
  assert.equal(auth.methodsKnown, true);
  const catchall = routes.find((r) => r.path === "/*")!;
  assert.deepEqual(catchall.methods, []);
  assert.equal(catchall.methodsKnown, false);
});

test("basePath チェーンは全ルートの接頭辞になること", () => {
  const routes = honoRoutes(
    [
      f(
        "api.ts",
        `
    import { Hono } from "hono";
    const app = new Hono().basePath("/api");
    app.get("/users", h);
  `,
      ),
    ],
    "src",
  );
  assert.deepEqual(
    routes.map((r) => r.path),
    ["/api/users"],
  );
});

test("同じパスへの get と post は 1 ルートに統合されること（duplicatePath 誤検知防止）", () => {
  const routes = honoRoutes(
    [
      f(
        "a.ts",
        `
    import { Hono } from "hono";
    const app = new Hono();
    app.get("/items", h);
    app.post("/items", h);
  `,
      ),
    ],
    "src",
  );
  assert.equal(routes.length, 1);
  assert.deepEqual(routes[0].methods, ["GET", "POST"]);
});

test("route() の同一ファイル内マウントは接頭辞を付け、子は単独で列挙しないこと", () => {
  const routes = honoRoutes(
    [
      f(
        "index.ts",
        `
    import { Hono } from "hono";
    const api = new Hono();
    api.get("/users", h);
    const app = new Hono();
    app.get("/healthz", h);
    app.route("/api", api);
  `,
      ),
    ],
    "src",
  );
  assert.deepEqual(routes.map((r) => r.path).sort(), ["/api/users", "/healthz"]);
});

test("route() の別ファイルマウントは default import を解決して接頭辞を付けること", () => {
  const routes = honoRoutes(
    [
      f(
        "index.ts",
        `
      import { Hono } from "hono";
      import api from "./routes/api.ts";
      const app = new Hono();
      app.route("/api", api);
    `,
      ),
      f(
        "routes/api.ts",
        `
      import { Hono } from "hono";
      const api = new Hono();
      api.get("/users", h);
      export default api;
    `,
      ),
    ],
    "src",
  );
  assert.deepEqual(
    routes.map((r) => r.path),
    ["/api/users"],
  );
  assert.equal(routes[0].file, "src/routes/api.ts");
});

test("パスが変数のとき推測せずスキップすること（リテラルのみ）", () => {
  const routes = honoRoutes(
    [
      f(
        "a.ts",
        `
    import { Hono } from "hono";
    const app = new Hono();
    const p = "/dynamic";
    app.get(p, h);
    app.get("/literal", h);
  `,
      ),
    ],
    "src",
  );
  assert.deepEqual(
    routes.map((r) => r.path),
    ["/literal"],
  );
});

test("正規表現付きパラメータ :id{[0-9]+} は :id に正規化されること", () => {
  const routes = honoRoutes(
    [
      f(
        "a.ts",
        `
    import { Hono } from "hono";
    const app = new Hono();
    app.get("/posts/:id{[0-9]+}", h);
  `,
      ),
    ],
    "src",
  );
  assert.deepEqual(
    routes.map((r) => r.path),
    ["/posts/:id"],
  );
});

test("use() はミドルウェアでありルートとして数えないこと", () => {
  const routes = honoRoutes(
    [
      f(
        "a.ts",
        `
    import { Hono } from "hono";
    const app = new Hono();
    app.use("*", securityHeaders());
    app.get("/x", h);
  `,
      ),
    ],
    "src",
  );
  assert.deepEqual(
    routes.map((r) => r.path),
    ["/x"],
  );
});

test("テストファイル（*.test.ts / __tests__/）の使い捨てアプリはルートに数えないこと", () => {
  const app = `
    import { Hono } from "hono";
    const app = new Hono();
    app.get("/healthz", h);
  `;
  const routes = honoRoutes(
    [
      f("index.ts", app),
      f("middleware.test.ts", app), // 同じ /healthz を test 用アプリが登録
      f("__tests__/other.ts", app),
    ],
    "src",
  );
  assert.equal(routes.length, 1);
  assert.equal(routes[0].file, "src/index.ts");
});

test("hono を import しないファイルは何も寄与しないこと", () => {
  assert.equal(parseHonoFile(`const app = new Hono(); app.get("/x", h);`), null);
  const routes = honoRoutes([f("a.ts", `export const get = (x) => fetch.get("/nope");`)], "src");
  assert.deepEqual(routes, []);
});
