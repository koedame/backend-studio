// File-convention route reconstruction — the shared model and the per-router
// adapters behind it. Many frameworks declare their HTTP surface (pages + API
// endpoints) purely through file layout, so the whole route map is statically
// recoverable without running the app. The shared `Route` model and the generic
// pieces (segment normalization, HTTP-method extraction, duplicate detection)
// carry every router; each convention only maps file paths to URL segments and
// extracts its own render declarations. Pure: the host lists/reads files and
// hands them in; nothing here touches vscode or the filesystem.

import { detectFrameworks, type FrameworkId } from "./frameworks.ts";
import { honoRoutes } from "./hono.ts";

export type RouterId = "next-app" | "next-pages" | "sveltekit" | "nuxt" | "astro" | "remix" | "react-router" | "hono";

export interface RouteFile {
  /** Path relative to the route base dir, POSIX separators (e.g. "blog/[slug]/page.tsx"). */
  path: string;
  /** File text when the host read it (method/render extraction); undefined = unread. */
  content?: string;
}

/** What a route declares about rendering. This reports declarations only — the
 *  effective behavior can differ (e.g. Next.js auto-detects static vs dynamic
 *  when nothing is declared), so "default" means "no explicit declaration". */
export interface RenderDecl {
  mode: "static" | "dynamic" | "isr" | "default";
  revalidate?: number;
  /** "use client" (Next) / `ssr = false` (SvelteKit): rendered on the client. */
  client?: boolean;
  edge?: boolean;
  /** The declaration that decided the mode, e.g. `dynamic = "force-dynamic"`. */
  source: string;
}

export type RouteWarnCode = "apiNoMethods" | "duplicatePath";

export interface RouteWarning {
  code: RouteWarnCode;
  vars: Record<string, string>;
}

export interface Route {
  /** Normalized URL pattern: `:param`, `*rest`, optional marked with `?`. */
  path: string;
  kind: "page" | "api";
  /** Project-relative source file. */
  file: string;
  /** Exported HTTP methods recognized in the file (API routes). */
  methods: string[];
  /** False when the convention can't declare methods statically (e.g. a
   *  pages/api handler switches on req.method at runtime) — an empty `methods`
   *  then means "unknown", not "none". */
  methodsKnown: boolean;
  render?: RenderDecl;
  warnings: RouteWarning[];
}

export interface RouterInstance {
  /** "openapi" = a declared spec document rather than a framework router. */
  router: RouterId | "openapi";
  framework: FrameworkId | "openapi";
  /** Project-relative base dir of the convention (e.g. "src/app") — for a spec
   *  instance, the spec file itself — shown as the instance identity in the UI. */
  dir: string;
  routes: Route[];
  /** True when the host hit its file cap — the list is incomplete. */
  truncated: boolean;
}

// ---------------------------------------------------------------------------
// Conventions: where each router keeps its route files. The host scans these
// (per detected framework, per manifest dir) and feeds matches to buildRouter.

export interface RouteSource {
  /** Candidate base dirs relative to the package dir; first with matches wins. */
  dirs: string[];
  /** Glob under the base dir (vscode findFiles syntax). */
  pattern: string;
  /** URL prefix this source mounts at (e.g. Nuxt server/api → "/api"). */
  prefix?: string;
}

export interface RouterConvention {
  id: RouterId;
  framework: FrameworkId;
  sources: RouteSource[];
  /** Code-defined routers (vs file conventions): files matching the glob are
   *  just candidates, so an instance with zero recognized routes means "no
   *  router code found here" and should not be listed. */
  codeDefined?: boolean;
}

export const ROUTER_CONVENTIONS: RouterConvention[] = [
  {
    id: "next-app",
    framework: "next",
    sources: [{ dirs: ["app", "src/app"], pattern: "**/{page,route}.{js,jsx,ts,tsx,mdx}" }],
  },
  {
    id: "next-pages",
    framework: "next",
    sources: [{ dirs: ["pages", "src/pages"], pattern: "**/*.{js,jsx,ts,tsx,md,mdx}" }],
  },
  {
    id: "sveltekit",
    framework: "sveltekit",
    sources: [{ dirs: ["src/routes"], pattern: "**/+{page,server,page.server}.{svelte,ts,js}" }],
  },
  {
    id: "nuxt",
    framework: "nuxt",
    sources: [
      { dirs: ["pages", "app/pages", "src/pages"], pattern: "**/*.vue" },
      { dirs: ["server/api"], pattern: "**/*.{ts,js,mjs}", prefix: "/api" },
      { dirs: ["server/routes"], pattern: "**/*.{ts,js,mjs}" },
    ],
  },
  {
    id: "astro",
    framework: "astro",
    sources: [{ dirs: ["src/pages"], pattern: "**/*.{astro,md,mdx,html,ts,js}" }],
  },
  {
    id: "remix",
    framework: "remix",
    sources: [{ dirs: ["app/routes"], pattern: "**/*.{js,jsx,ts,tsx,mdx}" }],
  },
  {
    // React Router v7 framework mode routes through a config file (app/routes.ts)
    // by default — file conventions only apply via the fs-routes plugin. Both the
    // config and the route modules are collected so the adapter can parse the
    // config and read the referenced files for loader/render extraction.
    id: "react-router",
    framework: "react-router",
    sources: [
      {
        dirs: ["app", "src/app"],
        pattern: "{routes.ts,routes.js,routes/**/*.js,routes/**/*.jsx,routes/**/*.ts,routes/**/*.tsx,routes/**/*.mdx}",
      },
    ],
  },
  {
    // Hono routes are code-defined (`app.get("/path", h)`), not file-layout —
    // every candidate dir is scanned (one source each, so a match in one dir
    // doesn't stop the others) and the adapter keeps only files that actually
    // construct a Hono app.
    id: "hono",
    framework: "hono",
    sources: [
      { dirs: ["src"], pattern: "**/*.{ts,tsx,js,mjs}" },
      { dirs: ["workers"], pattern: "**/*.{ts,tsx,js,mjs}" },
      { dirs: ["server"], pattern: "**/*.{ts,tsx,js,mjs}" },
      { dirs: ["api"], pattern: "**/*.{ts,tsx,js,mjs}" },
      { dirs: ["functions"], pattern: "**/*.{ts,tsx,js,mjs}" },
    ],
    codeDefined: true,
  },
];

/** Conventions activated by a manifest's dependency names. */
export function conventionsFor(depNames: Iterable<string>): RouterConvention[] {
  const fws = new Set(detectFrameworks(depNames));
  return ROUTER_CONVENTIONS.filter((c) => fws.has(c.framework));
}

// ---------------------------------------------------------------------------
// Shared helpers

const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const METHOD_SET = new Set(HTTP_METHODS);

/** HTTP methods a module exports: `export function GET`, `export const GET =`,
 *  and re-export lists `export { GET, handler as POST }`. */
export function extractHttpMethods(content: string): string[] {
  const found = new Set<string>();
  for (const m of content.matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z]+)\b/g)) {
    const name = m[1].toUpperCase();
    if (METHOD_SET.has(name) && m[1] === name) found.add(name);
  }
  for (const m of content.matchAll(/export\s+const\s+([A-Z]+)\s*[:=]/g)) {
    if (METHOD_SET.has(m[1])) found.add(m[1]);
  }
  for (const m of content.matchAll(/export\s*\{([^{}]*)\}/g)) {
    for (const part of m[1].split(",")) {
      const name = (part.includes(" as ") ? part.split(" as ").pop()! : part).trim();
      if (METHOD_SET.has(name)) found.add(name);
    }
  }
  return HTTP_METHODS.filter((m) => found.has(m));
}

/** Normalize one dynamic-segment syntax to the shared display form. */
function seg(raw: string, syntax: "bracket" | "remix"): string | null {
  if (syntax === "bracket") {
    // [[...x]] optional catch-all / [...x] catch-all / [x] param / [x=matcher]
    let m = raw.match(/^\[\[\.\.\.(\w+)\]\]$/);
    if (m) return `*${m[1]}?`;
    m = raw.match(/^\[\.\.\.(\w+)\]$/);
    if (m) return `*${m[1]}`;
    m = raw.match(/^\[\[(\w+)\]\]$/);
    if (m) return `:${m[1]}?`;
    m = raw.match(/^\[(\w+)(?:=\w+)?\]$/);
    if (m) return `:${m[1]}`;
    return raw;
  }
  // remix flat segments: $param / bare $ splat / ($optional)
  if (raw === "$") return "*";
  if (raw.startsWith("$")) return `:${raw.slice(1)}`;
  const opt = raw.match(/^\((.+)\)$/);
  if (opt) return opt[1].startsWith("$") ? `:${opt[1].slice(1)}?` : `${opt[1]}?`;
  return raw;
}

const joinUrl = (parts: string[]): string => `/${parts.filter(Boolean).join("/")}`;

/** First few lines contain a "use client" / "use server" style directive. */
function hasDirective(content: string, directive: string): boolean {
  for (const line of content.split(/\r?\n/, 10)) {
    const s = line.trim();
    if (!s || s.startsWith("//")) continue;
    if (s === `"${directive}"` || s === `'${directive}'` || s === `"${directive}";` || s === `'${directive}';`)
      return true;
    // Past the directive prologue once real code starts.
    if (!s.startsWith('"') && !s.startsWith("'") && !s.startsWith("/*")) return false;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Per-router adapters

type Adapter = (files: RouteFile[], baseDir: string, prefix: string) => Route[];

function nextAppRoutes(files: RouteFile[], baseDir: string): Route[] {
  const out: Route[] = [];
  for (const f of files) {
    const parts = f.path.split("/");
    const fname = parts.pop()!;
    const isPage = /^page\.(js|jsx|ts|tsx|mdx)$/.test(fname);
    const isApi = /^route\.(js|jsx|ts|tsx)$/.test(fname);
    if (!isPage && !isApi) continue;
    // Parallel slots (@modal) and intercepting routes ((.)photo) overlay an URL
    // that another page already owns — listing them would read as duplicate
    // routes, so they're left out of the route table.
    if (parts.some((p) => p.startsWith("@") || /^\(\.{1,3}\)/.test(p))) continue;
    const segs: string[] = [];
    for (const raw of parts) {
      if (/^\(.*\)$/.test(raw)) continue; // (group) — invisible in the URL
      const s = seg(raw, "bracket");
      if (s) segs.push(s);
    }
    const path = joinUrl(segs);
    if (isApi) {
      out.push({
        path,
        kind: "api",
        file: `${baseDir}/${f.path}`,
        methods: f.content ? extractHttpMethods(f.content) : [],
        methodsKnown: f.content != null,
        warnings: [],
      });
    } else {
      out.push({
        path,
        kind: "page",
        file: `${baseDir}/${f.path}`,
        methods: [],
        methodsKnown: false,
        render: f.content != null ? nextAppRender(f.content) : undefined,
        warnings: [],
      });
    }
  }
  return out;
}

/** Next.js App Router render declarations (route segment config + directives). */
export function nextAppRender(content: string): RenderDecl {
  const edge = /export\s+const\s+runtime\s*=\s*["']edge["']/.test(content) || undefined;
  const client = hasDirective(content, "use client") || undefined;
  const dyn = content.match(/export\s+const\s+dynamic\s*=\s*["'](force-dynamic|force-static|error|auto)["']/);
  if (dyn?.[1] === "force-dynamic") return { mode: "dynamic", source: `dynamic = "force-dynamic"`, client, edge };
  const reval = content.match(/export\s+const\s+revalidate\s*=\s*(\d+)/);
  if (reval && Number(reval[1]) > 0) {
    return { mode: "isr", revalidate: Number(reval[1]), source: `revalidate = ${reval[1]}`, client, edge };
  }
  if (reval) return { mode: "dynamic", source: "revalidate = 0", client, edge };
  if (dyn?.[1] === "force-static") return { mode: "static", source: `dynamic = "force-static"`, client, edge };
  if (dyn?.[1] === "error") return { mode: "static", source: `dynamic = "error"`, client, edge };
  if (/export\s+(?:async\s+)?function\s+generateStaticParams\b/.test(content)) {
    return { mode: "static", source: "generateStaticParams", client, edge };
  }
  return { mode: "default", source: "", client, edge };
}

function nextPagesRoutes(files: RouteFile[], baseDir: string): Route[] {
  const out: Route[] = [];
  for (const f of files) {
    if (f.path.endsWith(".d.ts")) continue;
    const parts = f.path.split("/");
    const fname = parts.pop()!;
    const stem = fname.replace(/\.(js|jsx|ts|tsx|md|mdx)$/, "");
    if (stem.startsWith("_")) continue; // _app / _document / _error
    const isApi = parts[0] === "api";
    const segs = parts.map((p) => seg(p, "bracket")!).filter(Boolean);
    if (stem !== "index") {
      const s = seg(stem, "bracket");
      if (s) segs.push(s);
    }
    const path = joinUrl(segs);
    if (isApi) {
      // A pages/api handler branches on req.method at runtime — methods are not
      // statically declared, so they're reported as unknown, not as none.
      out.push({ path, kind: "api", file: `${baseDir}/${f.path}`, methods: [], methodsKnown: false, warnings: [] });
    } else {
      out.push({
        path,
        kind: "page",
        file: `${baseDir}/${f.path}`,
        methods: [],
        methodsKnown: false,
        render: f.content != null ? nextPagesRender(f.content) : undefined,
        warnings: [],
      });
    }
  }
  return out;
}

/** Next.js Pages Router data-fetching declarations. */
export function nextPagesRender(content: string): RenderDecl {
  if (
    /export\s+(?:async\s+)?function\s+getServerSideProps\b|export\s+const\s+getServerSideProps\s*[:=]/.test(content)
  ) {
    return { mode: "dynamic", source: "getServerSideProps" };
  }
  if (/export\s+(?:async\s+)?function\s+getStaticProps\b|export\s+const\s+getStaticProps\s*[:=]/.test(content)) {
    const reval = content.match(/\brevalidate\s*:\s*(\d+)/);
    if (reval) return { mode: "isr", revalidate: Number(reval[1]), source: `getStaticProps (revalidate: ${reval[1]})` };
    return { mode: "static", source: "getStaticProps" };
  }
  if (/\bgetInitialProps\b/.test(content)) return { mode: "dynamic", source: "getInitialProps" };
  return { mode: "default", source: "" };
}

function sveltekitRoutes(files: RouteFile[], baseDir: string): Route[] {
  // Group by dir: +page.svelte is the page; +page(.server).ts carries options;
  // +server.ts is an endpoint.
  const byDir = new Map<string, RouteFile[]>();
  for (const f of files) {
    const idx = f.path.lastIndexOf("/");
    const dir = idx === -1 ? "" : f.path.slice(0, idx);
    (byDir.get(dir) ?? byDir.set(dir, []).get(dir)!).push(f);
  }
  const out: Route[] = [];
  for (const [dir, group] of byDir) {
    const segs = dir
      .split("/")
      .filter((p) => p && !/^\(.*\)$/.test(p))
      .map((p) => seg(p, "bracket")!)
      .filter(Boolean);
    const path = joinUrl(segs);
    const page = group.find((f) => f.path.endsWith("+page.svelte"));
    const server = group.find((f) => /\+server\.(ts|js)$/.test(f.path));
    if (page) {
      out.push({
        path,
        kind: "page",
        file: `${baseDir}/${page.path}`,
        methods: [],
        methodsKnown: false,
        render: sveltekitRender(group),
        warnings: [],
      });
    }
    if (server) {
      out.push({
        path,
        kind: "api",
        file: `${baseDir}/${server.path}`,
        methods: server.content ? extractHttpMethods(server.content) : [],
        methodsKnown: server.content != null,
        warnings: [],
      });
    }
  }
  return out;
}

/** SvelteKit page options from the route's sibling +page(.server).ts files. */
export function sveltekitRender(group: RouteFile[]): RenderDecl | undefined {
  const opts = group.filter((f) => /\+page(\.server)?\.(ts|js)$/.test(f.path) && f.content != null);
  const serverLoad = group.some((f) => /\+page\.server\.(ts|js)$/.test(f.path));
  for (const f of opts) {
    const base = f.path.split("/").pop()!;
    const pre = f.content!.match(/export\s+const\s+prerender\s*=\s*(true|false)/);
    if (pre) {
      return pre[1] === "true"
        ? { mode: "static", source: `${base}: prerender = true` }
        : { mode: "dynamic", source: `${base}: prerender = false` };
    }
    if (/export\s+const\s+ssr\s*=\s*false/.test(f.content!)) {
      return { mode: "default", client: true, source: `${base}: ssr = false` };
    }
  }
  if (serverLoad) return { mode: "dynamic", source: "+page.server load" };
  return { mode: "default", source: "" };
}

function nuxtRoutes(files: RouteFile[], baseDir: string, prefix: string): Route[] {
  const out: Route[] = [];
  const isApiSource = baseDir.includes("server/");
  for (const f of files) {
    const parts = f.path.split("/");
    const fname = parts.pop()!;
    let stem = fname.replace(/\.(vue|ts|js|mjs)$/, "");
    let method: string | undefined;
    if (isApiSource) {
      // Nitro method suffix: users.get.ts → GET /users
      const m = stem.match(/^(.*)\.(get|post|put|patch|delete|head|options)$/);
      if (m) {
        stem = m[1];
        method = m[2].toUpperCase();
      }
    }
    const segs = parts.map((p) => seg(p, "bracket")!).filter(Boolean);
    if (stem !== "index") {
      const s = seg(stem, "bracket");
      if (s) segs.push(s);
    }
    const path = joinUrl([...(prefix ? prefix.split("/").filter(Boolean) : []), ...segs]);
    if (isApiSource) {
      out.push({
        path,
        kind: "api",
        file: `${baseDir}/${f.path}`,
        methods: method ? [method] : [],
        // No method suffix = the handler accepts any method; not statically known.
        methodsKnown: method != null,
        warnings: [],
      });
    } else {
      out.push({ path, kind: "page", file: `${baseDir}/${f.path}`, methods: [], methodsKnown: false, warnings: [] });
    }
  }
  return out;
}

function astroRoutes(files: RouteFile[], baseDir: string): Route[] {
  const out: Route[] = [];
  for (const f of files) {
    if (f.path.endsWith(".d.ts")) continue;
    const parts = f.path.split("/");
    const fname = parts.pop()!;
    const isApi = /\.(ts|js)$/.test(fname);
    const stem = fname.replace(/\.(astro|md|mdx|html|ts|js)$/, "");
    if (stem.startsWith("_")) continue; // _underscore files are excluded from routing
    const segs = parts.map((p) => seg(p, "bracket")!).filter(Boolean);
    if (stem !== "index") {
      const s = seg(stem, "bracket");
      if (s) segs.push(s);
    }
    const path = joinUrl(segs);
    if (isApi) {
      out.push({
        path,
        kind: "api",
        file: `${baseDir}/${f.path}`,
        methods: f.content ? extractHttpMethods(f.content) : [],
        methodsKnown: f.content != null,
        warnings: [],
      });
    } else {
      out.push({
        path,
        kind: "page",
        file: `${baseDir}/${f.path}`,
        methods: [],
        methodsKnown: false,
        render: f.content != null ? astroRender(f.content) : undefined,
        warnings: [],
      });
    }
  }
  return out;
}

/** Astro per-page prerender declaration (frontmatter or module script). */
export function astroRender(content: string): RenderDecl {
  const pre = content.match(/export\s+const\s+prerender\s*=\s*(true|false)/);
  if (pre) {
    return pre[1] === "true"
      ? { mode: "static", source: "prerender = true" }
      : { mode: "dynamic", source: "prerender = false" };
  }
  return { mode: "default", source: "" };
}

function remixRoutes(files: RouteFile[], baseDir: string): Route[] {
  const out: Route[] = [];
  for (const f of files) {
    if (f.path.endsWith(".d.ts")) continue;
    const parts = f.path.split("/");
    const fname = parts.pop()!;
    // Folder convention: app/routes/users.$id/route.tsx — the folder is the name.
    let name: string;
    if (/^route\.(js|jsx|ts|tsx|mdx)$/.test(fname) && parts.length === 1) name = parts[0];
    else if (parts.length === 0) name = fname.replace(/\.(js|jsx|ts|tsx|mdx)$/, "");
    else continue; // nested non-route files (components beside route.tsx) are not routes
    const segs: string[] = [];
    for (let raw of name.split(".")) {
      if (raw === "_index") continue;
      if (raw.startsWith("_")) continue; // pathless layout segment
      if (raw.endsWith("_")) raw = raw.slice(0, -1); // opt out of parent layout, path kept
      const s = seg(raw, "remix");
      if (s) segs.push(s);
    }
    const path = joinUrl(segs);
    const content = f.content ?? "";
    // A route module without a default component export is a resource route —
    // it serves data (loader = GET, action = mutations), not a page.
    const isResource = f.content != null && !/export\s+default\b|export\s*\{[^{}]*\bdefault\b/.test(content);
    const hasLoader = /export\s+(?:async\s+)?function\s+loader\b|export\s+const\s+loader\s*[:=]/.test(content);
    const hasAction = /export\s+(?:async\s+)?function\s+action\b|export\s+const\s+action\s*[:=]/.test(content);
    if (isResource) {
      const methods: string[] = [];
      if (hasLoader) methods.push("GET");
      if (hasAction) methods.push("POST");
      out.push({ path, kind: "api", file: `${baseDir}/${f.path}`, methods, methodsKnown: false, warnings: [] });
    } else {
      out.push({
        path,
        kind: "page",
        file: `${baseDir}/${f.path}`,
        methods: [],
        methodsKnown: false,
        render:
          f.content != null
            ? hasLoader
              ? { mode: "dynamic", source: "loader" }
              : { mode: "default", source: "" }
            : undefined,
        warnings: [],
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// React Router v7 config-based routing: parse the literal `index()` / `route()`
// / `layout()` / `prefix()` calls in app/routes.ts. A tiny cursor parser, not a
// JS evaluator — non-literal constructs (variables, computed paths) are skipped
// honestly rather than guessed at.

export interface RouteConfigEntry {
  path: string;
  file: string;
}

export function parseRouteConfig(content: string): RouteConfigEntry[] {
  const out: RouteConfigEntry[] = [];
  const n = content.length;
  let i = 0;

  const ws = () => {
    while (i < n) {
      const c = content[i];
      if (/\s/.test(c)) {
        i++;
        continue;
      }
      if (c === "/" && content[i + 1] === "/") {
        while (i < n && content[i] !== "\n") i++;
        continue;
      }
      if (c === "/" && content[i + 1] === "*") {
        i += 2;
        while (i < n && !(content[i] === "*" && content[i + 1] === "/")) i++;
        i += 2;
        continue;
      }
      break;
    }
  };

  const str = (): string | null => {
    ws();
    const q = content[i];
    if (q !== '"' && q !== "'" && q !== "`") return null;
    i++;
    let s = "";
    while (i < n && content[i] !== q) {
      if (content[i] === "\\") i++;
      s += content[i];
      i++;
    }
    i++;
    return s;
  };

  /** Skip a value we don't model (identifier, object literal, unknown call) up to
   *  the next `,` / closing bracket at depth 0. */
  const skipValue = () => {
    let depth = 0;
    while (i < n) {
      const c = content[i];
      if (c === '"' || c === "'" || c === "`") {
        str();
        continue;
      }
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") {
        if (depth === 0) return;
        depth--;
      } else if (c === "," && depth === 0) return;
      i++;
    }
  };

  const join = (base: string, p: string) => `/${[...base.split("/"), ...p.split("/")].filter(Boolean).join("/")}`;

  /** Consume the rest of a call's args; arrays inside recurse with `base`. */
  const finishCall = (base: string) => {
    while (i < n) {
      ws();
      const c = content[i];
      if (c === "[") {
        arr(base);
        continue;
      }
      if (c === ")") {
        i++;
        return;
      }
      if (c === ",") {
        i++;
        continue;
      }
      skipValue();
    }
  };

  const value = (base: string) => {
    ws();
    if (content.startsWith("...", i)) i += 3; // ...prefix("api", […]) spreads
    ws();
    const m = content.slice(i, i + 24).match(/^(index|route|layout|prefix)\s*\(/);
    if (!m) {
      skipValue();
      return;
    }
    i += m[0].length;
    if (m[1] === "index") {
      const file = str();
      if (file != null) out.push({ path: base || "/", file });
      finishCall(base);
    } else if (m[1] === "route") {
      const p = str();
      ws();
      if (content[i] === ",") i++;
      const file = str();
      const full = p != null ? join(base, p) : base || "/";
      if (file != null) out.push({ path: full, file });
      finishCall(full);
    } else if (m[1] === "layout") {
      str(); // the layout component wraps children but isn't a route itself
      finishCall(base);
    } else {
      const p = str();
      finishCall(p != null ? join(base, p) : base);
    }
  };

  const arr = (base: string) => {
    i++; // consume "["
    while (i < n) {
      ws();
      if (content[i] === "]") {
        i++;
        return;
      }
      if (content[i] === ",") {
        i++;
        continue;
      }
      value(base);
    }
  };

  const start = content.search(/export\s+default\s+\[/);
  if (start === -1) return [];
  i = content.indexOf("[", start);
  arr("");
  return out;
}

function reactRouterRoutes(files: RouteFile[], baseDir: string): Route[] {
  const config = files.find((f) => f.path === "routes.ts" || f.path === "routes.js");
  const byPath = new Map(files.map((f) => [f.path, f]));
  if (!config?.content) return [];
  const entries = parseRouteConfig(config.content);
  if (entries.length === 0) {
    // No literal routes — fs-routes plugin users configure `flatRoutes()`, which
    // is the Remix flat-file convention over app/routes.
    if (/\bflatRoutes\s*\(/.test(config.content)) {
      const flat = files
        .filter((f) => f.path.startsWith("routes/"))
        .map((f) => ({ ...f, path: f.path.slice("routes/".length) }));
      return remixRoutes(flat, `${baseDir}/routes`);
    }
    return [];
  }
  return entries.map(({ path, file }) => {
    const rel = file.replace(/^\.\//, "");
    const mod = byPath.get(rel);
    const content = mod?.content ?? "";
    const isResource = mod?.content != null && !/export\s+default\b|export\s*\{[^{}]*\bdefault\b/.test(content);
    const hasLoader = /export\s+(?:async\s+)?function\s+loader\b|export\s+const\s+loader\s*[:=]/.test(content);
    const hasAction = /export\s+(?:async\s+)?function\s+action\b|export\s+const\s+action\s*[:=]/.test(content);
    if (isResource) {
      const methods: string[] = [];
      if (hasLoader) methods.push("GET");
      if (hasAction) methods.push("POST");
      return { path, kind: "api" as const, file: `${baseDir}/${rel}`, methods, methodsKnown: false, warnings: [] };
    }
    return {
      path,
      kind: "page" as const,
      file: `${baseDir}/${rel}`,
      methods: [],
      methodsKnown: false,
      render:
        mod?.content != null
          ? hasLoader
            ? { mode: "dynamic" as const, source: "loader" }
            : { mode: "default" as const, source: "" }
          : undefined,
      warnings: [],
    };
  });
}

const ADAPTERS: Record<RouterId, Adapter> = {
  "next-app": nextAppRoutes,
  "next-pages": nextPagesRoutes,
  sveltekit: sveltekitRoutes,
  nuxt: nuxtRoutes,
  astro: astroRoutes,
  remix: remixRoutes,
  "react-router": reactRouterRoutes,
  hono: honoRoutes,
};

// ---------------------------------------------------------------------------
// Lints: mechanical traps a reviewer can catch from the route table alone.

function lintRoutes(routes: Route[]): void {
  // API file that exports no recognized HTTP method → every request 404/405s.
  // Only conventions where methods ARE statically declared (methodsKnown).
  for (const r of routes) {
    if (r.kind === "api" && r.methodsKnown && r.methods.length === 0) {
      r.warnings.push({ code: "apiNoMethods", vars: { file: r.file } });
    }
  }
  // Two files resolving to the same URL: the framework picks one or fails the
  // build — either way one file silently doesn't serve.
  const byPath = new Map<string, Route[]>();
  for (const r of routes) {
    const key = `${r.kind} ${r.path}`;
    (byPath.get(key) ?? byPath.set(key, []).get(key)!).push(r);
  }
  for (const group of byPath.values()) {
    if (group.length < 2) continue;
    for (const r of group) {
      const others = group
        .filter((g) => g !== r)
        .map((g) => g.file)
        .join(", ");
      r.warnings.push({ code: "duplicatePath", vars: { other: others } });
    }
  }
}

/** Build one router instance's routes from the files the host collected for one
 *  source. `baseDir` is project-relative (e.g. "web/src/app"); file paths inside
 *  `files` are relative to it. */
export function buildRoutes(router: RouterId, baseDir: string, files: RouteFile[], prefix = ""): Route[] {
  return ADAPTERS[router](files, baseDir, prefix);
}

/** Assemble a RouterInstance from per-source route lists (lints run across the
 *  whole instance so duplicate paths between sources are caught too). */
export function assembleRouter(
  router: RouterId | "openapi",
  framework: FrameworkId | "openapi",
  dir: string,
  routeLists: Route[][],
  truncated: boolean,
): RouterInstance {
  const routes = routeLists.flat();
  lintRoutes(routes);
  routes.sort((a, b) => (a.path === b.path ? a.kind.localeCompare(b.kind) : a.path.localeCompare(b.path)));
  return { router, framework, dir, routes, truncated };
}
