import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildRoutes,
  assembleRouter,
  extractHttpMethods,
  conventionsFor,
  parseRouteConfig,
  nextAppRender,
  nextPagesRender,
  sveltekitRender,
  astroRender,
} from "./routes.ts";
import { detectFrameworks, clientPrefixes } from "./frameworks.ts";

test("依存に next があるとき、next-app と next-pages の規約が返ること", () => {
  const ids = conventionsFor(["react", "next"]).map((c) => c.id);
  assert.deepEqual(ids, ["next-app", "next-pages"]);
});

test("依存に @react-router/dev があるとき、react-router 規約（routes.ts 設定パース）が返ること", () => {
  const convs = conventionsFor(["@react-router/dev"]);
  assert.equal(convs.length, 1);
  assert.equal(convs[0].id, "react-router");
});

test("detectFrameworks は宣言された依存だけからフレームワークを返すこと", () => {
  assert.deepEqual(detectFrameworks(["next", "vite", "lodash"]), ["next", "vite"]);
  assert.deepEqual(detectFrameworks(["express"]), []);
});

test("clientPrefixes は同じプレフィックスを重複させないこと（sveltekit と astro の PUBLIC_）", () => {
  const ps = clientPrefixes(["sveltekit", "astro", "vite"]);
  assert.deepEqual(
    ps.map((p) => p.prefix),
    ["PUBLIC_", "VITE_"],
  );
});

test("extractHttpMethods が function / const / 再エクスポートの3形を拾うこと", () => {
  const src = `
export async function GET(req) {}
export const POST = handler;
export { handler as DELETE, PUT };
function PATCH() {} // not exported
`;
  assert.deepEqual(extractHttpMethods(src), ["GET", "POST", "PUT", "DELETE"]);
});

test("next-app: グループ・動的・catch-all セグメントが正規化されること", () => {
  const routes = buildRoutes("next-app", "app", [
    { path: "page.tsx", content: "" },
    { path: "(marketing)/about/page.tsx", content: "" },
    { path: "blog/[slug]/page.tsx", content: "export function generateStaticParams() {}" },
    { path: "docs/[...parts]/page.tsx", content: "" },
    { path: "shop/[[...filters]]/page.tsx", content: "" },
    { path: "api/users/[id]/route.ts", content: "export async function GET() {}\nexport const DELETE = h;" },
  ]);
  const byFile = Object.fromEntries(routes.map((r) => [r.file, r]));
  assert.equal(byFile["app/page.tsx"].path, "/");
  assert.equal(byFile["app/(marketing)/about/page.tsx"].path, "/about");
  assert.equal(byFile["app/blog/[slug]/page.tsx"].path, "/blog/:slug");
  assert.equal(byFile["app/docs/[...parts]/page.tsx"].path, "/docs/*parts");
  assert.equal(byFile["app/shop/[[...filters]]/page.tsx"].path, "/shop/*filters?");
  const api = byFile["app/api/users/[id]/route.ts"];
  assert.equal(api.kind, "api");
  assert.deepEqual(api.methods, ["GET", "DELETE"]);
  assert.equal(api.methodsKnown, true);
});

test("next-app: 並列スロット(@)とインターセプト((.))のファイルはルート表に出さないこと（偽 duplicate 防止）", () => {
  const routes = buildRoutes("next-app", "app", [
    { path: "photos/page.tsx", content: "" },
    { path: "@modal/photos/page.tsx", content: "" },
    { path: "feed/(.)photos/page.tsx", content: "" },
  ]);
  assert.equal(routes.length, 1);
  assert.equal(routes[0].path, "/photos");
});

test("next-app render: dynamic / revalidate / use client / edge の宣言を抽出すること", () => {
  assert.equal(nextAppRender(`export const dynamic = "force-dynamic"`).mode, "dynamic");
  const isr = nextAppRender(`export const revalidate = 60`);
  assert.equal(isr.mode, "isr");
  assert.equal(isr.revalidate, 60);
  assert.equal(nextAppRender(`export const revalidate = 0`).mode, "dynamic");
  assert.equal(nextAppRender(`export function generateStaticParams() {}`).mode, "static");
  const c = nextAppRender(`"use client"\nexport default function P() {}`);
  assert.equal(c.client, true);
  assert.equal(c.mode, "default");
  assert.equal(nextAppRender(`export const runtime = "edge"`).edge, true);
  // The directive must sit in the prologue — a string later in the file is not one.
  assert.equal(nextAppRender(`import x from "y";\nconst s = "use client";`).client, undefined);
});

test("next-pages: api 配下は methodsKnown=false（実行時分岐のため未知）になること", () => {
  const routes = buildRoutes("next-pages", "pages", [
    { path: "index.tsx", content: "" },
    { path: "api/users.ts", content: "export default function handler(req, res) {}" },
    { path: "_app.tsx", content: "" },
  ]);
  assert.equal(routes.length, 2);
  const api = routes.find((r) => r.kind === "api")!;
  assert.equal(api.path, "/api/users");
  assert.equal(api.methodsKnown, false);
});

test("next-pages render: getServerSideProps→dynamic / getStaticProps+revalidate→isr になること", () => {
  assert.equal(nextPagesRender(`export async function getServerSideProps() {}`).mode, "dynamic");
  assert.equal(nextPagesRender(`export const getStaticProps = async () => ({ props: {} })`).mode, "static");
  const isr = nextPagesRender(`export async function getStaticProps() { return { props: {}, revalidate: 30 } }`);
  assert.equal(isr.mode, "isr");
  assert.equal(isr.revalidate, 30);
  assert.equal(nextPagesRender(`export default function P() {}`).mode, "default");
});

test("sveltekit: +page.svelte と +server.ts が同じディレクトリから別ルートになること", () => {
  const routes = buildRoutes("sveltekit", "src/routes", [
    { path: "+page.svelte", content: "" },
    { path: "blog/[slug]/+page.svelte", content: "" },
    { path: "blog/[slug]/+page.server.ts", content: "export const prerender = true;" },
    { path: "api/items/+server.ts", content: "export async function GET() {}" },
    { path: "(app)/dash/+page.svelte", content: "" },
  ]);
  const paths = routes.map((r) => `${r.kind} ${r.path}`).sort();
  assert.deepEqual(paths, ["api /api/items", "page /", "page /blog/:slug", "page /dash"]);
  const blog = routes.find((r) => r.path === "/blog/:slug")!;
  assert.equal(blog.render?.mode, "static");
});

test("sveltekit render: prerender=false→dynamic / ssr=false→client / server load→dynamic", () => {
  assert.equal(sveltekitRender([{ path: "x/+page.ts", content: "export const prerender = false" }])?.mode, "dynamic");
  assert.equal(sveltekitRender([{ path: "x/+page.ts", content: "export const ssr = false" }])?.client, true);
  assert.equal(
    sveltekitRender([
      { path: "x/+page.svelte", content: "" },
      { path: "x/+page.server.ts", content: "export const load = () => ({})" },
    ])?.mode,
    "dynamic",
  );
});

test("nuxt: pages の .vue と server/api のメソッドサフィックスが解釈されること", () => {
  const pages = buildRoutes("nuxt", "pages", [
    { path: "index.vue" },
    { path: "users/[id].vue" },
    { path: "docs/[...slug].vue" },
  ]);
  assert.deepEqual(pages.map((r) => r.path).sort(), ["/", "/docs/*slug", "/users/:id"]);
  const api = buildRoutes(
    "nuxt",
    "server/api",
    [
      { path: "users.get.ts", content: "" },
      { path: "users.post.ts", content: "" },
      { path: "health.ts", content: "" },
      { path: "index.ts", content: "" },
    ],
    "/api",
  );
  const byFile = Object.fromEntries(api.map((r) => [r.file, r]));
  assert.deepEqual(byFile["server/api/users.get.ts"].methods, ["GET"]);
  assert.equal(byFile["server/api/users.get.ts"].path, "/api/users");
  assert.equal(byFile["server/api/health.ts"].methodsKnown, false);
  assert.equal(byFile["server/api/index.ts"].path, "/api");
});

test("astro: .astro はページ・.ts はエンドポイントになり、prerender 宣言を抽出すること", () => {
  const routes = buildRoutes("astro", "src/pages", [
    { path: "index.astro", content: "---\nexport const prerender = false\n---" },
    { path: "blog/[...slug].astro", content: "" },
    { path: "api/feed.ts", content: "export const GET = () => new Response()" },
    { path: "_partial.astro", content: "" },
  ]);
  assert.equal(routes.length, 3);
  const idx = routes.find((r) => r.path === "/")!;
  assert.equal(idx.render?.mode, "dynamic");
  const feed = routes.find((r) => r.kind === "api")!;
  assert.deepEqual(feed.methods, ["GET"]);
  assert.equal(astroRender("export const prerender = true").mode, "static");
});

test("remix: フラットルートのドット区切り・$param・_index・($lang) が解釈されること", () => {
  const routes = buildRoutes("remix", "app/routes", [
    { path: "_index.tsx", content: "export default function I() {}" },
    { path: "users.$id.tsx", content: "export function loader() {}\nexport default function U() {}" },
    { path: "($lang).docs.tsx", content: "export default function D() {}" },
    { path: "_auth.login.tsx", content: "export default function L() {}" },
    { path: "feed[.]rss.tsx", content: "export function loader() {}" },
    { path: "users.$id/route.tsx", content: "export default function U2() {}" },
  ]);
  const byFile = Object.fromEntries(routes.map((r) => [r.file, r]));
  assert.equal(byFile["app/routes/_index.tsx"].path, "/");
  assert.equal(byFile["app/routes/users.$id.tsx"].path, "/users/:id");
  assert.equal(byFile["app/routes/users.$id.tsx"].render?.mode, "dynamic");
  assert.equal(byFile["app/routes/($lang).docs.tsx"].path, "/:lang?/docs");
  assert.equal(byFile["app/routes/_auth.login.tsx"].path, "/login");
  // No default export = resource route (API-ish), loader → GET.
  const rss = byFile["app/routes/feed[.]rss.tsx"];
  assert.equal(rss.kind, "api");
  assert.deepEqual(rss.methods, ["GET"]);
  assert.equal(byFile["app/routes/users.$id/route.tsx"].path, "/users/:id");
});

test("react-router: routes.ts の literal 設定（index/route/layout/prefix/spread）をパースすること", () => {
  const src = `
import { type RouteConfig, index, route, layout, prefix } from "@react-router/dev/routes";

export default [
  index("./routes/home.tsx"),
  route("about", "./routes/about.tsx"),
  layout("./layouts/auth.tsx", [
    route("login", "./routes/login.tsx"),
  ]),
  ...prefix("api", [
    index("./routes/api/index.ts"),
    route("users/:id", "./routes/api/user.ts"),
  ]),
  route("docs", "./routes/docs.tsx", [
    route(":slug", "./routes/doc.tsx"),
  ]),
] satisfies RouteConfig;
`;
  const entries = parseRouteConfig(src);
  assert.deepEqual(entries, [
    { path: "/", file: "./routes/home.tsx" },
    { path: "/about", file: "./routes/about.tsx" },
    { path: "/login", file: "./routes/login.tsx" },
    { path: "/api", file: "./routes/api/index.ts" },
    { path: "/api/users/:id", file: "./routes/api/user.ts" },
    { path: "/docs", file: "./routes/docs.tsx" },
    { path: "/docs/:slug", file: "./routes/doc.tsx" },
  ]);
});

test("react-router: 非リテラル設定はパースせず、flatRoutes() のときだけ flat 規約にフォールバックすること", () => {
  // Non-literal (a variable) — honest empty, never a guess.
  assert.deepEqual(parseRouteConfig(`const r = [route("x", "./x.tsx")];\nexport default r;`), []);
  const flat = buildRoutes("react-router", "app", [
    {
      path: "routes.ts",
      content: `import { flatRoutes } from "@react-router/fs-routes";\nexport default [...(await flatRoutes())];`,
    },
    { path: "routes/users.$id.tsx", content: "export default function U() {}" },
  ]);
  assert.equal(flat.length, 1);
  assert.equal(flat[0].path, "/users/:id");
  assert.equal(flat[0].file, "app/routes/users.$id.tsx");
});

test("react-router: 設定が参照するモジュールから loader→dynamic / 非 default export→resource を判定すること", () => {
  const routes = buildRoutes("react-router", "app", [
    {
      path: "routes.ts",
      content: `export default [index("./routes/home.tsx"), route("feed.rss", "./routes/feed.ts")];`,
    },
    { path: "routes/home.tsx", content: "export function loader() {}\nexport default function H() {}" },
    { path: "routes/feed.ts", content: "export function loader() {}" },
  ]);
  const home = routes.find((r) => r.path === "/")!;
  assert.equal(home.kind, "page");
  assert.equal(home.render?.mode, "dynamic");
  const feed = routes.find((r) => r.path === "/feed.rss")!;
  assert.equal(feed.kind, "api");
  assert.deepEqual(feed.methods, ["GET"]);
});

test("assembleRouter: メソッド未エクスポートの API と重複パスに警告が付くこと", () => {
  const inst = assembleRouter(
    "next-app",
    "next",
    "app",
    [
      buildRoutes("next-app", "app", [
        { path: "api/empty/route.ts", content: "const x = 1;" },
        { path: "(a)/about/page.tsx", content: "" },
        { path: "(b)/about/page.tsx", content: "" },
      ]),
    ],
    false,
  );
  const empty = inst.routes.find((r) => r.path === "/api/empty")!;
  assert.equal(empty.warnings[0]?.code, "apiNoMethods");
  const dups = inst.routes.filter((r) => r.path === "/about");
  assert.equal(dups.length, 2);
  assert.ok(dups.every((r) => r.warnings.some((w) => w.code === "duplicatePath")));
  assert.ok(dups[0].warnings[0].vars.other.includes("(b)/about"));
});

test("assembleRouter: content 未読(undefined)の API は apiNoMethods を出さないこと（不明を欠陥と偽らない）", () => {
  const inst = assembleRouter(
    "next-app",
    "next",
    "app",
    [buildRoutes("next-app", "app", [{ path: "api/x/route.ts" }])],
    false,
  );
  assert.equal(inst.routes[0].warnings.length, 0);
  assert.equal(inst.routes[0].methodsKnown, false);
});
