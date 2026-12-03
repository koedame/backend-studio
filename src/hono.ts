// Hono adapter for the Routes area — the first code-defined router (vs the
// file-convention ones). Hono apps register routes with literal calls
// (`app.get("/healthz", h)`), so the URL surface is statically recoverable the
// same way React Router's routes.ts is: by reading the literals. Non-literal
// paths (variables, computed strings) are skipped honestly, never guessed.
// Pure: files come in as path+content; nothing here touches vscode or fs.

import type { Route, RouteFile } from "./routes.ts";

const METHOD_CALLS = ["get", "post", "put", "patch", "delete", "options", "head", "all"] as const;
const METHOD_RE = new RegExp(
  `\\b([A-Za-z_$][\\w$]*)\\.(${METHOD_CALLS.join("|")})\\s*\\(\\s*(["'\`])((?:\\\\.|(?!\\3).)*)\\3`,
  "g",
);
// app.on("GET", "/path") / app.on(["GET","POST"], "/path")
const ON_RE = /\b([A-Za-z_$][\w$]*)\.on\s*\(\s*(\[[^[\]]*\]|["'][A-Za-z]+["'])\s*,\s*(["'`])((?:\\.|(?!\3).)*)\3/g;
// app.route("/base", subApp)
const MOUNT_RE = /\b([A-Za-z_$][\w$]*)\.route\s*\(\s*(["'])((?:\\.|(?!\2).)*)\2\s*,\s*([A-Za-z_$][\w$]*)/g;
// const app = new Hono<…>()  (+ optional .basePath("…") chain). The type arguments
// are read for at most 1000 characters and the arguments allow one level of nested
// parentheses, so no part of the pattern rescans the rest of the file from every
// `new Hono` (the scan stays linear in the file size).
const APP_RE =
  /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+Hono(?:<[\s\S]{0,1000}?>)?\s*\((?:[^()]|\([^()]*\))*\)(?:\s*\.\s*basePath\s*\(\s*(["'])((?:\\.|(?!\2).)*)\2\s*\))?/g;
const DEFAULT_IMPORT_RE = /import\s+([A-Za-z_$][\w$]*)\s*(?:,\s*\{[^{}]*\})?\s+from\s+(["'])((?:\\.|(?!\2).)*)\2/g;

interface AppRoute {
  /** Uppercase methods; empty + known=false means "any method" (`.all`). */
  methods: string[];
  known: boolean;
  path: string;
}

interface AppModel {
  basePath: string;
  routes: AppRoute[];
  mounts: Array<{ path: string; targetId: string }>;
  mounted: boolean;
}

export interface HonoFileModel {
  /** App variable name → its registrations. */
  apps: Map<string, AppModel>;
  /** Identifier the file default-exports (sub-apps are usually exported this way). */
  defaultExport?: string;
  /** Default-import local name → import source (for cross-file mounts). */
  imports: Map<string, string>;
}

/** Hono path → shared display form: regex constraints (`:id{[0-9]+}`) drop the
 *  constraint; `:param` and `*` already match the shared syntax. */
function normalizePath(p: string): string {
  const cleaned = p.replace(/(:[\w]+)\{[^{}]*\}/g, "$1");
  return `/${cleaned.split("/").filter(Boolean).join("/")}`;
}

export function parseHonoFile(content: string): HonoFileModel | null {
  if (!/from\s+["']hono["'/]/.test(content)) return null;
  const apps = new Map<string, AppModel>();
  for (const m of content.matchAll(APP_RE)) {
    apps.set(m[1], { basePath: m[3] ?? "", routes: [], mounts: [], mounted: false });
  }
  if (apps.size === 0) return null;

  for (const m of content.matchAll(METHOD_RE)) {
    const app = apps.get(m[1]);
    if (!app) continue;
    const call = m[2];
    const path = normalizePath(m[4]);
    if (call === "all") app.routes.push({ methods: [], known: false, path });
    else app.routes.push({ methods: [call.toUpperCase()], known: true, path });
  }
  for (const m of content.matchAll(ON_RE)) {
    const app = apps.get(m[1]);
    if (!app) continue;
    const methods = [...m[2].matchAll(/["']([A-Za-z]+)["']/g)].map((x) => x[1].toUpperCase());
    if (methods.length === 0) continue;
    app.routes.push({ methods, known: true, path: normalizePath(m[4]) });
  }
  for (const m of content.matchAll(MOUNT_RE)) {
    const app = apps.get(m[1]);
    if (!app) continue;
    app.mounts.push({ path: m[3], targetId: m[4] });
  }

  const imports = new Map<string, string>();
  for (const m of content.matchAll(DEFAULT_IMPORT_RE)) imports.set(m[1], m[3]);
  const def = content.match(/export\s+default\s+([A-Za-z_$][\w$]*)\s*;?\s*$/m);
  return { apps, defaultExport: def?.[1], imports };
}

const joinPaths = (...parts: string[]): string =>
  "/" +
  parts
    .flatMap((p) => p.split("/"))
    .filter(Boolean)
    .join("/");

/** Resolve a relative import source against the collected files (extension and
 *  /index resolution). Returns the matching file path or null. */
function resolveImport(fromFile: string, source: string, byPath: Set<string>): string | null {
  if (!source.startsWith(".")) return null;
  const baseParts = fromFile.split("/").slice(0, -1);
  for (const part of source.split("/")) {
    if (part === "." || part === "") continue;
    else if (part === "..") baseParts.pop();
    else baseParts.push(part);
  }
  const base = baseParts.join("/");
  const candidates = [base, base.replace(/\.(ts|tsx|js|mjs)$/, "")].flatMap((b) => [
    b,
    `${b}.ts`,
    `${b}.tsx`,
    `${b}.js`,
    `${b}.mjs`,
    `${b}/index.ts`,
    `${b}/index.js`,
  ]);
  for (const c of candidates) if (byPath.has(c)) return c;
  return null;
}

/** Build the route table for one source dir of Hono files. Apps mounted via
 *  `parent.route(path, child)` are folded into the parent (same file, or the
 *  default export of a relatively-imported file) and not listed standalone. */
export function honoRoutes(files: RouteFile[], baseDir: string): Route[] {
  const models = new Map<string, HonoFileModel>();
  for (const f of files) {
    if (f.content == null) continue;
    // Test files construct throwaway apps to exercise middleware — they are
    // not part of the served surface (and would duplicate real paths).
    if (/\.(test|spec)\.[jt]sx?$|(^|\/)__tests__\//.test(f.path)) continue;
    const model = parseHonoFile(f.content);
    if (model) models.set(f.path, model);
  }
  const filePaths = new Set(models.keys());

  /** Collect an app's routes (its own + mounted children), prefix applied. */
  const collect = (
    file: string,
    appId: string,
    prefix: string,
    seen: Set<string>,
  ): Array<AppRoute & { file: string }> => {
    const key = `${file}#${appId}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const app = models.get(file)?.apps.get(appId);
    if (!app) return [];
    const base = joinPaths(prefix, app.basePath);
    const out = app.routes.map((r) => ({ ...r, path: joinPaths(base, r.path), file }));
    for (const mount of app.mounts) {
      const mountAt = joinPaths(base, mount.path);
      const local = models.get(file)?.apps.get(mount.targetId);
      if (local) {
        local.mounted = true;
        out.push(...collect(file, mount.targetId, mountAt, seen));
        continue;
      }
      const source = models.get(file)?.imports.get(mount.targetId);
      const target = source != null ? resolveImport(file, source, filePaths) : null;
      const targetModel = target != null ? models.get(target) : undefined;
      if (target && targetModel?.defaultExport && targetModel.apps.has(targetModel.defaultExport)) {
        targetModel.apps.get(targetModel.defaultExport)!.mounted = true;
        out.push(...collect(target, targetModel.defaultExport, mountAt, seen));
      }
      // Unresolvable mount target (re-exported, non-literal): its routes are
      // unknown — nothing is emitted rather than something guessed.
    }
    return out;
  };

  // Two passes: mounting marks children, then unmounted apps are the roots.
  for (const [file, model] of models) {
    for (const [id] of model.apps) collect(file, id, "", new Set());
  }
  const collected: Array<AppRoute & { file: string }> = [];
  for (const [file, model] of models) {
    for (const [id, app] of model.apps) {
      if (!app.mounted) collected.push(...collect(file, id, "", new Set()));
    }
  }

  // Merge registrations on the same path in the same file (GET + POST on one
  // path is one endpoint, not a duplicate-path warning).
  const merged = new Map<string, Route>();
  for (const r of collected) {
    const key = `${r.file} ${r.path}`;
    const cur = merged.get(key);
    if (!cur) {
      merged.set(key, {
        path: r.path,
        kind: "api",
        file: `${baseDir}/${r.file}`,
        methods: [...r.methods],
        methodsKnown: r.known,
        warnings: [],
      });
      continue;
    }
    for (const m of r.methods) if (!cur.methods.includes(m)) cur.methods.push(m);
    if (!r.known) cur.methodsKnown = false;
  }
  return [...merged.values()];
}
