import * as vscode from "vscode";
import { basename, relative, resolve, sep } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { parse as parseYaml, parseAllDocuments } from "yaml";
import { parse as parseToml } from "smol-toml";
import { resolveLocale } from "./locale";
import { buildUserAgent, createOnline, OnlineHttpError } from "./net";
import { parseDotenv, interpolateDeep, layerEnvMaps, collectRefFiles, type FileEnvMaps } from "./env";
import {
  type PgConnection,
  isLive,
  listTables,
  tableRowCounts,
  fetchRows,
  sqlLog,
  schema,
  viewNames,
  dbInfo,
  dbSettings,
  dbUsers,
  appliedMigrations,
  prismaApplied,
  drizzleApplied,
  dialectFromKind,
} from "./db";
import { sanitizeFilters, sanitizeSort } from "./row-filter";
import { reconstructSchema } from "./ddl";
import { ormFromMigrationTool, normalizeOrms } from "./schema";
import {
  computeMigrationStatus,
  reconcile,
  parseMigrationFilename,
  parseDrizzleJournal,
  prismaMigrations,
  upMigrationFiles,
  isSafeMigrationFileName,
  migrationDirForFile,
  pickMigrationSetup,
  type MigrationCandidate,
  type MigrationStatus,
} from "./migrations";
import { lintMigrationSql, splitMigrationSql } from "./migration-lint";
import { lintConfig, VALID_TOOLS } from "./config-lint";
import {
  listContainers,
  listNetworks,
  listVolumes,
  listImages,
  volumeSizes,
  containerAction,
  composeUp,
  dockerTarget,
  psList,
  containerLogs,
  type ContainerAction,
} from "./docker";
import { buildInfraGraph, serviceStatuses, absentServices } from "./infra";
import { pickComposeFile, deriveComposeProject, setComposePath, CONVENTIONAL_COMPOSE_NAMES } from "./compose";
import { isEnvFileName, sortEnvFiles, addEnvFiles } from "./envfiles";
import {
  parseManifest,
  installedInfo,
  npmLockInfo,
  isSafeDepName,
  workspaceGlobs,
  parseCargoManifest,
  cargoWorkspaceMembers,
  cargoWorkspaceVersion,
  cargoLockInfo,
  parsePyproject,
  parseRequirementsTxt,
  parsePipfile,
  uvWorkspaceMembers,
  pythonTomlLockInfo,
  pipfileLockInfo,
  parseGemfile,
  parseGemspec,
  mergeGemDeps,
  gemfileLockInfo,
  parseComposerJson,
  composerLockInfo,
  parseGoMod,
  goWorkUses,
  goModInfo,
  parseScripts,
  selectFallbackAnchors,
  type Manifest,
  type InstalledInfo,
  type WorkspaceGlobs,
  type Script,
  type Ecosystem,
} from "./packages";
import { parseWorkflow, parseCloudBuild, type Workflow } from "./workflows";
import { conventionsFor, buildRoutes, assembleRouter, type RouterInstance, type RouteFile } from "./routes";
import { openapiRoutes } from "./openapi";
import { buildCatalogs, isLocaleName, type I18nCatalog, type LocaleFileInput } from "./i18n-catalog";
import {
  parseHooks,
  splitFrontmatter,
  buildExtension,
  type HookGroup,
  type Extension,
  type ConfigSource,
} from "./claude-config";
import { detectFrameworks, clientPrefixes, type ClientPrefix } from "./frameworks";
import {
  parseCrontab,
  parseGithubSchedules,
  parseWranglerCrons,
  parseVercelCrons,
  parseK8sCronJobs,
  type ScheduledJob,
} from "./schedule";
import {
  diffSchema,
  drizzleSnapshotToSchema,
  prismaSchemaToSchema,
  isUnmanagedTrackingTable,
  type DriftSchema,
} from "./schema-drift";
import {
  parseWrangler,
  parseVercel,
  parseFly,
  classifyDevVars,
  foldDevVars,
  withWorkerSecrets,
  type PlatformConfig,
  type DevVarsFile,
} from "./platform";
import { terraformStack, cloudformationStack, parseTfvars, type IacStack } from "./iac";
import { cfnTags, detectCfn } from "./iac-cfn";
import { buildBatchQuery, parseBatchResult, parseAdvisory, type AuditPkg, type AuditVulns, type Advisory } from "./osv";
import { REGISTRY, classifyBump, parseJsonLines, worstBump, type Bump, type Registry } from "./registry";
import { parseImageRef, imageUpdate, parseHubTags, imageKey } from "./image-ref";
import { parseScan, pickScanner, type Scanner, type SeverityCounts } from "./image-scan";
import { parseActionRef, actionUpdate, parseActionTags } from "./actions";
import { buildSubtree } from "./deptree";
import {
  addConnection,
  addCompose,
  setMigrations,
  enableArea,
  removeTool,
  removeConnection,
  MIGRATION_PRESETS,
} from "./config-edit";
import { detectDbConnections } from "./detect";
import { detectProvider } from "./providers";
import { jsonForScript } from "./html-escape";
import { webviewCsp, makeNonce } from "./csp";
import { checkSettingValue, DEFAULT_TWO_FINGER_SCROLL } from "./settings";
import { assertTrusted, isWorkspaceTrusted, setTrustCheck } from "./trust";
import {
  DEMO_TABLES,
  demoTableCounts,
  demoTableData,
  demoSchema,
  demoDbInfo,
  demoDbSettings,
  demoDbUsers,
} from "./demo";

const CONFIG_FILE = ".backend.yml";
const ENV_FILE = ".env";
/** Selectable page sizes on the Data tab (index 1 = the default, 100). */
const ROWS_PAGE_SIZES = [50, 100, 200, 500];

const execFileP = promisify(execFile);

/** Build-time flag injected by esbuild (see esbuild.mjs): true for dev builds,
 *  false for production. Dev builds bundle react-grab into the webview and relax
 *  its CSP to match; production strips both. */
declare const __DEV__: boolean;

type PanelMode = "panel" | "catalog";
type RenderMode = "sidebar" | PanelMode;

interface MigrationsConfig {
  tool?: string;
  dir?: string;
  table?: string;
  versionColumn?: string;
}

interface BackendConfig {
  tools?: string[];
  database?: { connections?: PgConnection[]; migrations?: MigrationsConfig; orm?: string | string[] };
  containers?: { project?: string; compose?: string };
  env?: { files?: string[] };
  packages?: { roots?: string[]; lockstep?: boolean };
}

/** The ORM(s) that read this project's schema, for the method-collision lint:
 *  the explicit `database.orm` if set, else inferred from the migration tool.
 *  Empty when neither names one (e.g. a dbmate project with no `orm` set) — the
 *  lint then stays silent rather than guessing. */
function detectOrms(config: BackendConfig): string[] {
  const explicit = normalizeOrms(config.database?.orm);
  if (explicit.length) return explicit;
  const fromTool = ormFromMigrationTool(config.database?.migrations?.tool);
  return fromTool ? [fromTool] : [];
}

export function activate(context: vscode.ExtensionContext) {
  setTrustCheck(() => vscode.workspace.isTrusted);
  const sidebar = new SidebarViewProvider(context.extensionUri);

  const reloadAll = () => {
    StudioPanel.reloadAll();
    void sidebar.reload();
  };

  context.subscriptions.push(
    // Keep the sidebar's JS context alive while hidden: the webview holds the
    // session cache for network probes (request-cache.ts) and the user's screen
    // state, both of which should survive switching to another side bar view.
    vscode.window.registerWebviewViewProvider(SidebarViewProvider.viewType, sidebar, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand("backendStudio.open", () => StudioPanel.show(context.extensionUri, "panel")),
    vscode.commands.registerCommand("backendStudio.openCatalog", () =>
      StudioPanel.show(context.extensionUri, "catalog"),
    ),
    vscode.commands.registerCommand("backendStudio.refresh", reloadAll),
    vscode.commands.registerCommand("backendStudio.openConfig", openConfigFile),
    vscode.commands.registerCommand("backendStudio.selectCompose", () => selectComposeFile(reloadAll)),
    vscode.commands.registerCommand("backendStudio.addEnvFile", () => addEnvFileCmd(reloadAll)),
  );

  // Watch .backend.yml and every env file (.env + .env.<mode>): a connection can
  // now resolve its variables from .env.staging etc., so those are load-bearing.
  const watcher = vscode.workspace.createFileSystemWatcher(`**/{${CONFIG_FILE},${ENV_FILE},${ENV_FILE}.*}`);
  watcher.onDidChange(reloadAll);
  watcher.onDidCreate(reloadAll);
  watcher.onDidDelete(reloadAll);
  context.subscriptions.push(watcher);

  // Reload when our own settings change (e.g. language from the Settings screen
  // or VS Code's native settings UI), so the new locale takes effect.
  context.subscriptions.push(
    // Granting trust unlocks the screens that were refused, so redraw them.
    vscode.workspace.onDidGrantWorkspaceTrust(reloadAll),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("backendStudio")) reloadAll();
    }),
  );
  // No auto-generation: .backend.yml is created/extended only through the
  // Tools screen (tool.add), never silently on activation.

  // The extension-host tests (src/vscode-tests) reach the host-side logic through
  // this handle. It exists only when VS Code runs the extension under test, so
  // another extension cannot call dispatch in a normal session.
  if (context.extensionMode === vscode.ExtensionMode.Test) {
    return { dispatch, panelHtml: () => StudioPanel.html("panel") };
  }
}

export function deactivate() {}

/* ------------------------------------------------------------------ config */

/** The project Backend Studio operates on: the open workspace's first folder.
 *  Backend Studio always follows the open workspace (no configurable root). */
function projectRoot(): vscode.Uri | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri;
}

async function readFile(uri: vscode.Uri): Promise<string | null> {
  try {
    return Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
  } catch {
    return null;
  }
}

/** Parse a docker compose file with `merge: true`, so YAML anchors and `<<`
 *  merge keys (e.g. `<<: *dev-node`, common in larger compose files) are expanded
 *  into each service instead of left as a literal `<<` key. */
function parseCompose(text: string): Record<string, unknown> {
  return (parseYaml(text, { merge: true }) ?? {}) as Record<string, unknown>;
}

/** Read and parse the project's .backend.yml. Missing → null; parse error → surfaced. */
async function loadConfig(): Promise<BackendConfig | null> {
  const root = projectRoot();
  if (!root) return null;
  const text = await readFile(vscode.Uri.joinPath(root, CONFIG_FILE));
  if (text == null) return null;
  try {
    return (parseYaml(text) as BackendConfig) ?? {};
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    vscode.window.showErrorMessage(`Backend Studio: failed to parse ${CONFIG_FILE} — ${message}`);
    return null;
  }
}

/** The env map a connection's `${VAR}` placeholders resolve against: the base
 *  `.env`, then an optional connection-specific env file (e.g. `.env.staging`)
 *  layered on top, then `process.env` (which always wins, like dotenv). The extra
 *  file lets a staging/production connection read its own credentials when several
 *  env files exist. A missing file contributes nothing. */
async function loadEnvMap(extraFile?: string): Promise<Record<string, string | undefined>> {
  const root = projectRoot();
  if (!root) return { ...process.env };
  const readMap = async (rel: string) => {
    const text = await readFile(vscode.Uri.joinPath(root, rel));
    return text == null ? {} : parseDotenv(text);
  };
  const base = await readMap(ENV_FILE);
  const extra = extraFile && extraFile !== ENV_FILE ? await readMap(extraFile) : {};
  return layerEnvMaps(base, extra, process.env);
}

/** Load the specific dotenv files named by `${file::VAR}` references into a
 *  `file → { VAR → value }` map. Path-safe: a file outside the project (absolute
 *  or containing `..`) is skipped, so a reference can't read arbitrary disk. A
 *  missing file contributes an empty map (the reference resolves to ""). */
async function loadFileMaps(files: string[]): Promise<FileEnvMaps> {
  const root = projectRoot();
  const out: FileEnvMaps = {};
  if (!root) return out;
  for (const rel of files) {
    if (!rel || rel.startsWith("/") || rel.split("/").includes("..")) continue;
    const text = await readFile(vscode.Uri.joinPath(root, rel));
    out[rel] = text == null ? {} : parseDotenv(text);
  }
  return out;
}

function localeFor(): string {
  return resolveLocale({
    fromSetting: vscode.workspace.getConfiguration("backendStudio").get<string>("language"),
    fromEditor: vscode.env.language,
  });
}

/** The only door to the internet. Reads `backendStudio.onlineChecks` on every
 *  request, so flipping the setting takes effect without a restart. */
const online = createOnline(
  () => vscode.workspace.getConfiguration("backendStudio").get<boolean>("onlineChecks") ?? false,
  {
    userAgent: () =>
      buildUserAgent(String(vscode.extensions.getExtension("koedame.backend-studio")?.packageJSON?.version ?? "0.0.0")),
  },
);

/** Config sent to the webview — connection secrets stripped to name/kind only.
 *  Non-secret shape (containers path, migrations descriptor) is kept so the Tools
 *  screen can summarize what removing a tool would delete. */
async function publicConfig(config: BackendConfig): Promise<BackendConfig> {
  if (!config.database) return config;
  return {
    ...config,
    database: {
      // Only name/kind/provider/live cross to the webview — not host/url/credentials.
      // The provider is detected here from the (host-side) host/url so the switcher
      // can badge it without the raw host ever leaving the extension. `live` lets
      // the Database area flag a connection that resolves to nothing connectable
      // (its `${VAR}` are unset), so the demo data it falls back to isn't mistaken
      // for the real database — the same honesty the Migrations tab already has.
      connections: await Promise.all(
        (config.database.connections ?? []).map(async (c) => ({
          name: c.name,
          kind: c.kind,
          provider: detectProvider(c.host, c.url),
          live: isLive(interpolateDeep(c, await loadEnvMap(c.envFile), await loadFileMaps(collectRefFiles(c)))),
        })),
      ),
      migrations: config.database.migrations,
    },
  };
}

async function resolveConnection(name?: string): Promise<PgConnection> {
  const config = (await loadConfig()) ?? {};
  const conns = config.database?.connections ?? [];
  const raw = name ? conns.find((c) => c.name === name) : conns[0];
  if (!raw) throw new Error(name ? `Connection not found: ${name}` : "No database connection configured");
  // `envFile` selects which env file resolves this connection's bare `${VAR}`; it
  // is itself a literal (read before interpolation), so a staging connection reads
  // .env.staging while the default connection reads .env. File-scoped
  // `${file::VAR}` references resolve from their own named file (loaded here).
  const resolved = interpolateDeep(raw, await loadEnvMap(raw.envFile), await loadFileMaps(collectRefFiles(raw)));
  // `sslRootCert` is a project-relative path (or absolute); db.ts reads it as given.
  const rootCert = (resolved as PgConnection).sslRootCert;
  const root = projectRoot();
  if (rootCert && root) (resolved as PgConnection).sslRootCert = resolve(root.fsPath, rootCert);
  // A referenced port (`${.env::PG_PORT}`) interpolates to a numeric *string*;
  // PgConnection / the pg client expect a number.
  const r = resolved as PgConnection & { port?: number | string };
  if (typeof r.port === "string") r.port = Number(r.port) || undefined;
  return resolved;
}

interface EnvVar {
  key: string;
  value: string;
  secret: boolean;
}
interface EnvFileGroup {
  path: string;
  vars: EnvVar[];
}

const SECRET_RE = /(PASSWORD|SECRET|TOKEN|PRIVATE|KEY)/i;

/** The env files to show in the Variables screen, project-relative: explicit
 *  `env.files` from .backend.yml → conventional `.env` / `.env.*` at the project
 *  root (read via readDirectory so .gitignored env files still show up). */
async function resolveEnvFiles(root: vscode.Uri, config: BackendConfig): Promise<string[]> {
  if (config.env?.files?.length) return config.env.files;
  let entries: [string, vscode.FileType][];
  try {
    entries = await vscode.workspace.fs.readDirectory(root);
  } catch {
    return [];
  }
  return sortEnvFiles(
    entries.filter(([name, type]) => type === vscode.FileType.File && isEnvFileName(name)).map(([name]) => name),
  );
}

/** Env vars grouped by file for the Variables screen. */
async function listEnvGroups(): Promise<EnvFileGroup[]> {
  assertTrusted();
  const root = projectRoot();
  if (!root) return [];
  const files = await resolveEnvFiles(root, (await loadConfig()) ?? {});
  const groups: EnvFileGroup[] = [];
  for (const rel of files) {
    const text = await readFile(vscode.Uri.joinPath(root, rel));
    if (text == null) continue;
    const vars = Object.entries(parseDotenv(text)).map(([key, value]) => ({ key, value, secret: SECRET_RE.test(key) }));
    groups.push({ path: rel, vars });
  }
  return groups;
}

/** Command: register additional env file(s) into .backend.yml `env.files` so the
 *  Variables screen groups them in. */
async function addEnvFileCmd(onChange: () => void): Promise<void> {
  const root = projectRoot();
  if (!root) {
    void vscode.window.showWarningMessage("Backend Studio: open a project folder first.");
    return;
  }
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: true,
    defaultUri: root,
    openLabel: "Add",
    title: "Backend Studio: add env file(s) to the Variables screen",
  });
  if (!picked?.length) return;
  const rels: string[] = [];
  for (const uri of picked) {
    const rel = relative(root.fsPath, uri.fsPath).split(sep).join("/");
    if (rel.startsWith("..")) {
      void vscode.window.showErrorMessage("Backend Studio: env files must be inside the project.");
      return;
    }
    rels.push(rel);
  }
  const cfgUri = vscode.Uri.joinPath(root, CONFIG_FILE);
  const next = addEnvFiles((await readFile(cfgUri)) ?? "", rels);
  await vscode.workspace.fs.writeFile(cfgUri, Buffer.from(next, "utf8"));
  void vscode.window.showInformationMessage(`Backend Studio: added ${rels.join(", ")} to ${CONFIG_FILE}.`);
  onChange();
}

/** The project-relative compose path to use: an explicit `docker.compose` when it
 *  points at an existing file, else the first conventional file at the root. */
async function resolveComposeRelPath(root: vscode.Uri, config: BackendConfig): Promise<string | undefined> {
  const candidates = config.containers?.compose ? [config.containers.compose] : CONVENTIONAL_COMPOSE_NAMES;
  for (const rel of candidates) {
    if ((await readFile(vscode.Uri.joinPath(root, rel))) != null) return rel;
  }
  return undefined;
}

/** Read the project's compose file body (registered path → conventional names). */
async function readComposeFile(): Promise<string | null> {
  const root = projectRoot();
  if (!root) return null;
  const rel = await resolveComposeRelPath(root, (await loadConfig()) ?? {});
  return rel ? await readFile(vscode.Uri.joinPath(root, rel)) : null;
}

/** The Compose project to scope the Docker screen to. Always returns a project,
 *  so the host's other containers are never listed. */
async function resolveDockerProject(): Promise<string | undefined> {
  const root = projectRoot();
  if (!root) return undefined;
  const config = (await loadConfig()) ?? {};
  const composeRelPath = await resolveComposeRelPath(root, config);
  let composeName: string | undefined;
  if (composeRelPath) {
    const text = await readFile(vscode.Uri.joinPath(root, composeRelPath));
    try {
      composeName = text == null ? undefined : (parseCompose(text) as { name?: string })?.name;
    } catch {
      // malformed compose file → fall through to the directory-name default
    }
  }
  return deriveComposeProject({
    explicit: config.containers?.project,
    composeName,
    composeRelPath,
    rootName: basename(root.fsPath),
  });
}

/** The Compose project, or an error when no folder is open — container actions and
 *  logs are only ever allowed on that project's own containers. */
async function requireDockerProject(): Promise<string> {
  const project = await resolveDockerProject();
  if (!project) throw new Error("Open a project folder first.");
  return project;
}

/** Every compose file in the workspace, project-relative (POSIX), shallowest first. */
async function discoverComposeFiles(): Promise<string[]> {
  const root = projectRoot();
  if (!root) return [];
  const hits = await vscode.workspace.findFiles(
    new vscode.RelativePattern(root, "**/{docker-compose,compose}.{yml,yaml}"),
    "**/node_modules/**",
  );
  return hits
    .map((u) => relative(root.fsPath, u.fsPath).split(sep).join("/"))
    .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
}

/** Write `docker.compose: <relPath>` into the project's .backend.yml, creating the
 *  file if needed and preserving existing content/comments. */
async function registerCompose(relPath: string): Promise<void> {
  const root = projectRoot();
  if (!root) return;
  const uri = vscode.Uri.joinPath(root, CONFIG_FILE);
  const next = setComposePath((await readFile(uri)) ?? "", relPath);
  await vscode.workspace.fs.writeFile(uri, Buffer.from(next, "utf8"));
}

/** Detect tools to pre-fill the Add-tool form (compose path, Postgres connections
 *  from it, env files). Detection never writes — the user reviews and confirms in
 *  the form, then `tool.add` writes .backend.yml. */
async function detectResources(): Promise<{ database: PgConnection[]; compose: string; envFiles: string[] }> {
  const root = projectRoot();
  if (!root) return { database: [], compose: "", envFiles: [] };
  const compose = pickComposeFile(await discoverComposeFiles()) ?? "";
  let database: PgConnection[] = [];
  if (compose) {
    const text = await readFile(vscode.Uri.joinPath(root, compose));
    try {
      if (text != null) database = detectDbConnections(parseCompose(text) as Parameters<typeof detectDbConnections>[0]);
    } catch {
      // malformed compose → no detected connections
    }
  }
  const envFiles = await resolveEnvFiles(root, (await loadConfig()) ?? {});
  return { database, compose, envFiles };
}

/** Add a tool to .backend.yml, creating the file on this explicit action (the only
 *  path that creates it). The file watcher then reloads the UI. */
/** The activity-bar area each tool type belongs to — so after adding a tool the
 *  UI opens that area (migration is a Database tab, container → Containers). */
const TYPE_AREA: Record<string, string> = {
  database: "database",
  migration: "database",
  container: "containers",
  packages: "packages",
  cicd: "cicd",
  schedule: "schedule",
  platform: "platform",
  iac: "iac",
  routes: "routes",
  i18n: "i18n",
  agent: "agent",
};

/** Set by addTool, consumed once by the next renderHtml: the area to open after
 *  the post-write reload, so the user lands on the tool they just added instead
 *  of the UI resetting to the first area. */
let pendingActiveArea: string | undefined;

/** Read and clear the pending area — one-shot so a later unrelated reload (e.g. a
 *  manual .backend.yml edit) doesn't keep re-navigating to a just-added tool. */
function takePendingArea(): string | undefined {
  const area = pendingActiveArea;
  pendingActiveArea = undefined;
  return area;
}

async function addTool(type: string, params: Record<string, unknown>): Promise<{ ok: true }> {
  const root = projectRoot();
  if (!root) throw new Error("Open a project folder first.");
  const uri = vscode.Uri.joinPath(root, CONFIG_FILE);
  const cur = (await readFile(uri)) ?? "";
  let next: string;
  if (type === "database") next = addConnection(cur, (params.connection ?? {}) as Parameters<typeof addConnection>[1]);
  else if (type === "container") next = addCompose(cur, String(params.compose ?? ""));
  else if (type === "migration")
    next = setMigrations(cur, (params.migration ?? {}) as Parameters<typeof setMigrations>[1]);
  else if (
    type === "packages" ||
    type === "cicd" ||
    type === "schedule" ||
    type === "platform" ||
    type === "iac" ||
    type === "routes" ||
    type === "i18n" ||
    type === "agent"
  )
    next = enableArea(cur, type);
  else throw new Error(`Unknown tool type: ${type}`);
  await vscode.workspace.fs.writeFile(uri, Buffer.from(next, "utf8"));
  pendingActiveArea = TYPE_AREA[type];
  return { ok: true };
}

/** Remove a single database connection (by name) from .backend.yml — for deleting
 *  one of several registered databases. The watcher then reloads the UI. */
async function removeConnectionCmd(name: string): Promise<{ ok: true }> {
  const root = projectRoot();
  if (!root) throw new Error("Open a project folder first.");
  const uri = vscode.Uri.joinPath(root, CONFIG_FILE);
  const cur = await readFile(uri);
  if (cur == null) return { ok: true };
  await vscode.workspace.fs.writeFile(uri, Buffer.from(removeConnection(cur, name), "utf8"));
  return { ok: true };
}

/** Remove a tool from .backend.yml: drop it from `tools` and delete its config
 *  section (e.g. the database's connections). The watcher then reloads the UI. */
async function removeToolCmd(toolId: string): Promise<{ ok: true }> {
  const root = projectRoot();
  if (!root) throw new Error("Open a project folder first.");
  if (!toolId) throw new Error("No tool to remove.");
  const uri = vscode.Uri.joinPath(root, CONFIG_FILE);
  const cur = await readFile(uri);
  if (cur == null) return { ok: true }; // no config → nothing to remove
  await vscode.workspace.fs.writeFile(uri, Buffer.from(removeTool(cur, toolId), "utf8"));
  return { ok: true };
}

/** Detect the project's migration setup to pre-fill the migration config form,
 *  with the matching tool and default tracking table. Searches the *whole* tree
 *  (not just the root) so a setup nested in a monorepo package — e.g.
 *  `services/api/prisma/migrations` or `backend/db/migrate` — is found too. The
 *  shallowest directory wins, preset order breaks ties (see pickMigrationSetup).
 *  Vendored/build trees are excluded and the nesting depth is capped, mirroring
 *  the Packages deep-nest sweep. Detection never writes. */
async function detectMigrations(): Promise<{ tool: string; dir: string; table: string } | null> {
  const root = projectRoot();
  if (!root) return null;
  const drizzleOrder = MIGRATION_PRESETS.findIndex((p) => p.tool === "drizzle");
  const candidates: MigrationCandidate[] = [];
  const seen = new Set<string>(); // `${tool}:${dir}` — dedupe many files in one dir
  const consider = (c: MigrationCandidate) => {
    const key = `${c.tool}:${c.dir}`;
    if (seen.has(key) || c.dir.split("/").length > FALLBACK_MAX_DEPTH) return;
    seen.add(key);
    candidates.push(c);
  };

  // Drizzle is identified by its journal (`<dir>/meta/_journal.json`), which is
  // often nested in a monorepo package (e.g. packages/db/drizzle) rather than a
  // top-level `drizzle/` — so look it up by the journal file, not a fixed path.
  for (const journal of await vscode.workspace.findFiles("**/drizzle/meta/_journal.json", FALLBACK_EXCLUDE)) {
    const dir = dirOf(dirOf(relPosix(root, journal))); // .../drizzle/meta/_journal.json -> .../drizzle
    consider({ tool: "drizzle", dir, table: "__drizzle_migrations", order: drizzleOrder });
  }
  // Every other tool keeps ordered files in a conventional directory. Glob for any
  // file under each preset dir anywhere in the tree, then truncate back to the dir.
  for (let i = 0; i < MIGRATION_PRESETS.length; i++) {
    const p = MIGRATION_PRESETS[i];
    if (p.tool === "drizzle") continue; // handled above
    for (const uri of await vscode.workspace.findFiles(`**/${p.dir}/**`, FALLBACK_EXCLUDE)) {
      const dir = migrationDirForFile(relPosix(root, uri), p.dir);
      if (dir) consider({ tool: p.tool, dir, table: p.table, order: i });
    }
  }

  const chosen = pickMigrationSetup(candidates);
  return chosen ? { tool: chosen.tool, dir: chosen.dir, table: chosen.table } : null;
}

/** For the Add-database form: distinct env var names (so a password can reference
 *  an existing ${VAR}) and the env files present (so a connection can pick which
 *  file resolves its variables — `.env.staging` for a staging DB, etc.). */
/** Env var *names* grouped by file, for the connection form's variable picker.
 *  Names only — values never cross to the webview (the same boundary as the rest
 *  of the credential handling). Feeds `${file::VAR}` references. */
async function envFileVars(): Promise<{ groups: Array<{ file: string; names: string[] }> }> {
  const groups = await listEnvGroups();
  return { groups: groups.map((g) => ({ file: g.path, names: g.vars.map((v) => v.key) })) };
}

/** Command: register any compose file — pick from the discovered list or browse. */
async function selectComposeFile(onChange: () => void): Promise<void> {
  const root = projectRoot();
  if (!root) {
    void vscode.window.showWarningMessage("Backend Studio: open a project folder first.");
    return;
  }
  const found = await discoverComposeFiles();
  const BROWSE = "$(folder-opened) Browse…";
  const choice = await vscode.window.showQuickPick([...found.map((label) => ({ label })), { label: BROWSE }], {
    title: "Backend Studio: select a Docker Compose file",
    placeHolder: found.length
      ? "Register a compose file in .backend.yml"
      : "No compose file found — Browse to pick one",
  });
  if (!choice) return;
  let rel = choice.label;
  if (choice.label === BROWSE) {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      defaultUri: root,
      openLabel: "Register",
      filters: { "Compose files": ["yml", "yaml"] },
    });
    if (!picked?.length) return;
    rel = relative(root.fsPath, picked[0].fsPath).split(sep).join("/");
    if (rel.startsWith("..")) {
      void vscode.window.showErrorMessage("Backend Studio: the compose file must be inside the project.");
      return;
    }
  }
  await registerCompose(rel);
  void vscode.window.showInformationMessage(`Backend Studio: registered ${rel} in ${CONFIG_FILE}.`);
  onChange();
}

/** The .sql migration files in the configured directory, project-relative names. */
async function listMigrationFiles(root: vscode.Uri, dir: string): Promise<string[]> {
  try {
    const entries = await vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(root, dir));
    return entries.filter(([n, t]) => t === vscode.FileType.File && n.endsWith(".sql")).map(([n]) => n);
  } catch {
    return [];
  }
}

/** The child directory names under the migrations dir. Prisma keeps each migration
 *  as `<name>/migration.sql`, so its "files" are these subdirectories (the lock
 *  file `migration_lock.toml` is a file, so it's excluded). */
async function listMigrationDirs(root: vscode.Uri, dir: string): Promise<string[]> {
  try {
    const entries = await vscode.workspace.fs.readDirectory(vscode.Uri.joinPath(root, dir));
    return entries.filter(([, t]) => t === vscode.FileType.Directory).map(([n]) => n);
  } catch {
    return [];
  }
}

/** Without a live DB, pretend all but the newest migration are applied so the
 *  demo shows a realistic applied/pending split. */
function demoAppliedVersions(files: string[]): string[] {
  const versions = files
    .map((f) => parseMigrationFilename(f)?.version)
    .filter((v): v is string => Boolean(v))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return versions.slice(0, -1);
}

/** Read-only migration status: reconcile the migration files on disk with the
 *  versions recorded in the tool's tracking table. No apply/rollback. */
async function migrationStatus(connectionName?: string) {
  const root = projectRoot();
  const config = (await loadConfig()) ?? {};
  const mig = config.database?.migrations;
  if (!root || !mig?.dir) {
    return {
      configured: false,
      tool: mig?.tool ?? "",
      dir: mig?.dir ?? "",
      table: mig?.table ?? "",
      migrations: [],
      applied: 0,
      pending: 0,
    };
  }
  const tool = mig.tool ?? "migrations";
  const table = mig.table ?? "schema_migrations";
  // Migrations can be configured with no DB connection at all (only `dir` is
  // required). Resolve a connection only when one exists; otherwise treat it as
  // non-live so the file list + sample status still render instead of throwing.
  const conn = (config.database?.connections ?? []).length > 0 ? await resolveConnection(connectionName) : null;
  const live = conn !== null && isLive(conn);
  // `initialized` = the tracking table exists. When it doesn't, we don't pretend
  // every migration is pending (a schema may already be there) — the UI says so.
  let initialized = true;
  let status: MigrationStatus;

  if (tool === "drizzle") {
    // Drizzle has no version column: files come from the journal, applied-ness is
    // matched on the journal `when` (== `drizzle.__drizzle_migrations.created_at`).
    const journal = await readFile(vscode.Uri.joinPath(root, mig.dir, "meta", "_journal.json"));
    const files = journal ? parseDrizzleJournal(journal) : [];
    let applied: string[];
    if (live && conn) {
      const res = await drizzleApplied(conn);
      initialized = res.exists;
      applied = res.createdAt;
    } else {
      applied = files.slice(0, -1).map((f) => f.matchKey); // demo: all but the newest
    }
    status = reconcile({ tool, dir: mig.dir, table, files, applied });
  } else if (tool === "prisma") {
    // Prisma keeps each migration as `<name>/migration.sql` and records the applied
    // ones by `migration_name` in `_prisma_migrations` (no version column) — so
    // files come from the subdirectories and applied-ness matches the directory name.
    const files = prismaMigrations(await listMigrationDirs(root, mig.dir));
    let applied: string[];
    if (live && conn) {
      const res = await prismaApplied(conn, table);
      initialized = res.exists;
      applied = res.names;
    } else {
      applied = files.slice(0, -1).map((f) => f.matchKey); // demo: all but the newest
    }
    status = reconcile({ tool, dir: mig.dir, table, files, applied });
  } else {
    const files = await listMigrationFiles(root, mig.dir);
    let applied: string[];
    if (live && conn) {
      const res = await appliedMigrations(conn, table, mig.versionColumn ?? "version");
      initialized = res.exists;
      applied = res.versions;
    } else {
      applied = demoAppliedVersions(files);
    }
    status = computeMigrationStatus({ tool, dir: mig.dir, table, files, applied });
  }
  // Lint each migration's SQL for common footguns (NOT NULL w/o default, *_id w/o FK, …).
  for (const m of status.migrations) {
    if (!m.file) continue;
    const sql = await readFile(vscode.Uri.joinPath(root, mig.dir, m.file));
    if (sql == null) continue;
    const w = lintMigrationSql(sql);
    if (w.length) m.warnings = w;
  }
  // `live` lets the UI flag that applied-status came from a sample (the selected
  // connection isn't reachable) rather than the real DB — otherwise switching to
  // an unconfigured connection silently shows demo data that looks identical.
  return { ...status, initialized, live, connection: connectionName ?? "" };
}

/** One migration file's SQL, split into up/down for the detail panel. The name
 *  is a basename from listMigrationFiles / the drizzle journal, so reject any
 *  path separator to keep the read inside the configured migrations dir (the
 *  same guard the schema replay uses — names with spaces/non-ASCII are valid). */
async function migrationFile(file: string) {
  const root = projectRoot();
  const mig = (await loadConfig())?.database?.migrations;
  if (!root || !mig?.dir || !isSafeMigrationFileName(file))
    return { file, found: false, marked: false, up: "", down: "" };
  const sql = await readFile(vscode.Uri.joinPath(root, mig.dir, file));
  if (sql == null) return { file, found: false, marked: false, up: "", down: "" };
  return { file, found: true, ...splitMigrationSql(sql) };
}

/** Reconstruct the resulting schema by replaying every migration's up-SQL, so the
 *  schema-lint warnings (un-indexed FK, reserved-word column, …) can be shown
 *  WITHOUT a live database. Tool-agnostic: any tool whose migrations are SQL files
 *  (dbmate / Flyway / golang-migrate / plain-SQL / drizzle) flows through the one
 *  `ddl.ts` reconstructor. The webview runs the same `analyzeSchema` it uses for
 *  the live ERD, so warnings are identical regardless of source. */
async function migrationSchema(connectionName?: string) {
  const root = projectRoot();
  const config = (await loadConfig()) ?? {};
  const mig = config.database?.migrations;
  if (!root || !mig?.dir) return { available: false as const };
  const dir = mig.dir;
  // Ordered up-migrations: the drizzle journal defines order; everything else
  // goes through upMigrationFiles (version order, rollback halves excluded —
  // .down.sql / Flyway U*/R__*; marker-style downs are cut by splitMigrationSql).
  // Both paths reject names with path separators so every read stays inside the
  // migrations dir (the journal is repo content).
  const tool = mig.tool ?? "";
  let ordered: string[];
  if (tool === "drizzle") {
    ordered = parseDrizzleJournal((await readFile(vscode.Uri.joinPath(root, dir, "meta", "_journal.json"))) ?? "")
      .flatMap((f) => (f.file ? [f.file] : []))
      .filter(isSafeMigrationFileName);
  } else if (tool === "prisma") {
    // Prisma's ordered SQL is `<name>/migration.sql` per migration directory.
    ordered = prismaMigrations(await listMigrationDirs(root, dir))
      .flatMap((f) => (f.file ? [f.file] : []))
      .filter(isSafeMigrationFileName);
  } else {
    ordered = upMigrationFiles(await listMigrationFiles(root, dir), tool);
  }
  const texts = await Promise.all(ordered.map((f) => readFile(vscode.Uri.joinPath(root, dir, f))));
  const parts = texts.flatMap((sql) => (sql != null ? [splitMigrationSql(sql).up] : []));
  if (parts.length === 0) return { available: false as const };
  // Engine rules differ (fk-no-index is a Postgres concern, InnoDB auto-indexes;
  // reserved words differ), so the dialect follows the connection selected in the
  // switcher — `kind` is a plain literal in the config, no env resolution needed.
  const conns = config.database?.connections ?? [];
  const conn = (connectionName ? conns.find((c) => c.name === connectionName) : undefined) ?? conns[0];
  const schema = reconstructSchema(parts.join("\n;\n"), dialectFromKind(conn?.kind));
  schema.orms = detectOrms(config);
  return { available: true as const, schema };
}

/* -------------------------------------------------------------- packages */

const braceGlob = (parts: string[]): string => (parts.length === 1 ? parts[0] : `{${parts.join(",")}}`);

const readRel = (root: vscode.Uri, rel: string) => readFile(vscode.Uri.joinPath(root, ...rel.split("/")));

const dirOf = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** A discovered file's path relative to `base`, in POSIX form (forward slashes). */
const relPosix = (base: vscode.Uri, target: vscode.Uri): string =>
  relative(base.fsPath, target.fsPath).split(sep).join("/");

// Fallback (deep) manifest discovery: trees that hold a project's installed
// dependencies, vendored copies, or build output — never the project's own
// manifests — so they stay out of the sweep that finds nested project roots.
const FALLBACK_EXCLUDE =
  "**/{node_modules,.git,.hg,.svn,vendor,bower_components,.terraform,target,dist,build,out,.next,.nuxt,.svelte-kit,.venv,venv,__pycache__,.gradle,.cargo,.pnpm-store}/**";
// Generous guard against a pathological deep scan; the vendor exclusion above is
// the real noise filter. Counted in directory segments, so a manifest may sit one
// level deeper than this.
const FALLBACK_MAX_DEPTH = 8;
// The primary manifest file(s) per ecosystem, used to locate nested project roots
// when the workspace root anchored none of that ecosystem.
const FALLBACK_FILES: Record<Ecosystem, string[]> = {
  npm: ["package.json"],
  cargo: ["Cargo.toml"],
  python: ["pyproject.toml", "requirements.txt", "Pipfile"],
  ruby: ["Gemfile"],
  composer: ["composer.json"],
  go: ["go.mod"],
};

/** Find an ecosystem's member manifests by its declared workspace globs (e.g.
 *  `crates/*` → `crates/*​/Cargo.toml`), parse each, and add it. Like the npm
 *  scan, this is glob-scoped to the declared members — never a recursive
 *  `**​/<file>` sweep — so vendored/third-party trees stay out of the list. */
async function findMembers(
  root: vscode.Uri,
  globs: WorkspaceGlobs,
  memberFile: string,
  parse: (path: string, text: string) => Manifest | null,
  add: (m: Manifest | null) => void,
  // Member globs are searched relative to `root` (the manifest's directory), but
  // the manifest path is reported relative to `pathBase` (the project root) so a
  // member found under an explicit/nested anchor still gets its full project path.
  pathBase: vscode.Uri = root,
): Promise<void> {
  if (!globs.include.length) return;
  const inc = braceGlob(globs.include.map((g) => `${g}/${memberFile}`));
  const exc = braceGlob(["**/node_modules/**", ...globs.exclude.map((g) => `${g}/${memberFile}`)]);
  const hits = await vscode.workspace.findFiles(new vscode.RelativePattern(root, inc), exc);
  for (const uri of hits) {
    const rel = relPosix(pathBase, uri);
    const text = await readFile(uri);
    if (text != null) add(parse(rel, text));
  }
}

/** Scan one anchor directory for every ecosystem's manifest and expand its
 *  declared workspace members. `searchDir` is where files are read; `pathBase`
 *  (the project root) is what manifest paths are reported relative to — equal for
 *  the root anchor, different for an explicit/nested anchor so e.g. a manifest
 *  under `backend/` is reported as `backend/package.json`. Member discovery stays
 *  glob-scoped to declared members (never a recursive sweep). */
async function scanAnchor(
  searchDir: vscode.Uri,
  pathBase: vscode.Uri,
  add: (m: Manifest | null) => void,
): Promise<void> {
  const prefix = relPosix(pathBase, searchDir);
  const p = (file: string) => (prefix ? `${prefix}/${file}` : file);

  // npm — package.json + npm/yarn `workspaces` + pnpm-workspace.yaml
  const pkgText = await readRel(searchDir, "package.json");
  if (pkgText != null) {
    add(parseManifest(p("package.json"), pkgText));
    let rootPkg: unknown = null;
    try {
      rootPkg = JSON.parse(pkgText);
    } catch {
      // unparseable root — treat as single package
    }
    let pnpmPackages: unknown;
    const pnpmText = await readRel(searchDir, "pnpm-workspace.yaml");
    if (pnpmText != null) {
      try {
        pnpmPackages = (parseYaml(pnpmText) as { packages?: unknown } | null)?.packages;
      } catch {
        // malformed pnpm-workspace.yaml — fall back to package.json workspaces only
      }
    }
    await findMembers(searchDir, workspaceGlobs(rootPkg, pnpmPackages), "package.json", parseManifest, add, pathBase);
  }

  // Cargo — Cargo.toml + [workspace] members
  const cargoText = await readRel(searchDir, "Cargo.toml");
  if (cargoText != null) {
    // Members with `version.workspace = true` inherit the root's
    // [workspace.package] version — resolve it here, where the root is in hand.
    const wsVersion = cargoWorkspaceVersion(cargoText);
    const fillWs = (m: Manifest | null): Manifest | null =>
      m?.versionInherited && !m.version && wsVersion ? { ...m, version: wsVersion } : m;
    add(fillWs(parseCargoManifest(p("Cargo.toml"), cargoText)));
    await findMembers(
      searchDir,
      cargoWorkspaceMembers(cargoText),
      "Cargo.toml",
      (path, text) => fillWs(parseCargoManifest(path, text)),
      add,
      pathBase,
    );
  }

  // Python — pyproject.toml (+ uv workspace members), requirements.txt, Pipfile
  const pyText = await readRel(searchDir, "pyproject.toml");
  if (pyText != null) {
    add(parsePyproject(p("pyproject.toml"), pyText));
    await findMembers(searchDir, uvWorkspaceMembers(pyText), "pyproject.toml", parsePyproject, add, pathBase);
  }
  const reqText = await readRel(searchDir, "requirements.txt");
  if (reqText != null) add(parseRequirementsTxt(p("requirements.txt"), reqText));
  const pipfileText = await readRel(searchDir, "Pipfile");
  if (pipfileText != null) add(parsePipfile(p("Pipfile"), pipfileText));

  // Ruby — Gemfile, merging the sibling *.gemspec when `gemspec` is referenced
  const gemfileText = await readRel(searchDir, "Gemfile");
  if (gemfileText != null) {
    const gem = parseGemfile(p("Gemfile"), gemfileText);
    if (/^\s*gemspec\b/m.test(gemfileText)) {
      const specs = await vscode.workspace.findFiles(new vscode.RelativePattern(searchDir, "*.gemspec"));
      for (const uri of specs) {
        const text = await readFile(uri);
        if (text != null) gem.deps = mergeGemDeps(gem.deps, parseGemspec(text));
      }
    }
    add(gem);
  }

  // Composer — composer.json
  const composerText = await readRel(searchDir, "composer.json");
  if (composerText != null) add(parseComposerJson(p("composer.json"), composerText));

  // Go — go.mod (+ go.work modules)
  const goModText = await readRel(searchDir, "go.mod");
  if (goModText != null) add(parseGoMod(p("go.mod"), goModText));
  const goWorkText = await readRel(searchDir, "go.work");
  if (goWorkText != null) {
    for (const dir of goWorkUses(goWorkText)) {
      const text = await readRel(searchDir, `${dir}/go.mod`);
      if (text != null) add(parseGoMod(p(`${dir}/go.mod`), text));
    }
  }
}

/** Locate nested project roots for ecosystems the workspace root anchored none
 *  of. Only the ecosystems still empty are swept (so a populated monorepo never
 *  triggers this), vendored/build trees are excluded, and discovery is depth-
 *  capped — keeping the canon's "no vendored noise" guarantee while still finding
 *  a project whose manifest lives deep (e.g. only `backend/package.json` exists,
 *  not a root one). Each discovered directory is scanned like an anchor. */
async function fallbackManifests(
  root: vscode.Uri,
  foundEcos: Set<Ecosystem>,
  scannedDirs: Set<string>,
  add: (m: Manifest | null) => void,
): Promise<void> {
  const files = new Set<string>();
  for (const eco of Object.keys(FALLBACK_FILES) as Ecosystem[]) {
    if (!foundEcos.has(eco)) for (const f of FALLBACK_FILES[eco]) files.add(f);
  }
  if (files.size === 0) return;
  const inc = braceGlob([...files].map((f) => `**/${f}`));
  const hits = await vscode.workspace.findFiles(new vscode.RelativePattern(root, inc), FALLBACK_EXCLUDE);
  const dirs = selectFallbackAnchors(
    hits.map((u) => dirOf(relPosix(root, u))),
    FALLBACK_MAX_DEPTH,
  );
  for (const dir of dirs) {
    if (!dir || scannedDirs.has(dir)) continue;
    scannedDirs.add(dir);
    await scanAnchor(vscode.Uri.joinPath(root, ...dir.split("/")), root, add);
  }
}

/** The project's package manifests across ecosystems. Primary path: anchor at the
 *  workspace root and expand each ecosystem's declared workspace members (never a
 *  recursive `**​/<manifest>` sweep — that pulls in vendored trees and prebuilt
 *  stubs). When `.backend.yml` lists `packages.roots`, those directories are
 *  scanned as additional explicit anchors and the fuzzy fallback is suppressed
 *  (the user has said where to look). Otherwise, for any ecosystem the root
 *  anchored nothing, a depth-capped vendor-excluded fallback finds nested project
 *  roots. A manifest is listed if it declares ≥1 dependency or carries a
 *  name+version (zero-dep real packages stay — their version matters on the
 *  Versions tab); virtual workspace roots are dropped. Root first, then
 *  shallowest path. */
async function listManifests(): Promise<{ manifests: Manifest[]; lockstep: boolean }> {
  const root = projectRoot();
  const config = await loadConfig();
  // Declared intent that every manifest shares one version — upgrades mixed
  // versions from a neutral observation to a warning on the Versions tab.
  const lockstep = config?.packages?.lockstep === true;
  if (!root) return { manifests: [], lockstep };
  const manifests: Manifest[] = [];
  const seen = new Set<string>();
  const foundEcos = new Set<Ecosystem>();
  const add = (m: Manifest | null) => {
    // Keep real packages even with zero deps — their self-version belongs on
    // the Versions tab (a dependency-less crate still has to lockstep). Drop
    // only virtual workspace roots: no name/version and nothing declared.
    if (m && (m.deps.length > 0 || (m.name && m.version)) && !seen.has(m.path)) {
      manifests.push(m);
      seen.add(m.path);
      foundEcos.add(m.ecosystem);
    }
  };

  const scannedDirs = new Set<string>([""]);
  await scanAnchor(root, root, add);

  // Explicit override: scan each configured root as an additional anchor. A path
  // that escapes the project (absolute or containing `..`) is ignored.
  const explicitRoots = (config?.packages?.roots ?? []).filter(
    (r): r is string => typeof r === "string" && !!r && !r.startsWith("/") && !r.split("/").includes(".."),
  );
  for (const r of explicitRoots) {
    const dir = r.replace(/^\.?\/+/, "").replace(/\/+$/, "");
    if (!dir || scannedDirs.has(dir)) continue;
    scannedDirs.add(dir);
    await scanAnchor(vscode.Uri.joinPath(root, ...dir.split("/")), root, add);
  }

  if (explicitRoots.length === 0) await fallbackManifests(root, foundEcos, scannedDirs, add);

  manifests.sort((a, b) => a.path.split("/").length - b.path.split("/").length || a.path.localeCompare(b.path));
  return { manifests, lockstep };
}

/** Read the nearest lock file: next to the manifest first, then at the project
 *  root (a Cargo workspace shares one Cargo.lock at the root; npm/composer/ruby
 *  locks sit beside the manifest). Returns the first match's text and name. */
async function readNearestLock(
  root: vscode.Uri,
  manifestDir: string,
  names: string[],
): Promise<{ text: string; name: string } | null> {
  for (const dir of [...new Set([manifestDir, ""])]) {
    for (const name of names) {
      const text = await readFile(vscode.Uri.joinPath(root, ...(dir ? `${dir}/${name}` : name).split("/")));
      if (text != null) return { text, name };
    }
  }
  return null;
}

/** Resolved versions for a lock-file ecosystem (Cargo, Python, Ruby, Composer):
 *  parse the lock once into a name→info map. `installedDir` here means "a lock
 *  file was found" — false drives the Partial "not locked" state. */
async function lockResolved(
  root: vscode.Uri,
  manifest: Manifest,
  names: string[],
  parsers: Record<string, (text: string) => Record<string, InstalledInfo>>,
): Promise<{ installed: Record<string, InstalledInfo>; installedDir: boolean }> {
  const lock = await readNearestLock(root, dirOf(manifest.path), names);
  if (!lock) return { installed: {}, installedDir: false };
  const parse = parsers[lock.name] ?? Object.values(parsers)[0];
  return { installed: parse(lock.text), installedDir: true };
}

/** Resolved library metadata for one manifest's dependencies. npm reads each
 *  package's own package.json under node_modules; the lock-file ecosystems parse
 *  their lock (Cargo.lock / uv.lock|poetry.lock|pdm.lock|Pipfile.lock /
 *  Gemfile.lock / composer.lock); Go reads the versions go.mod already pins.
 *  `manifestPath` is validated against the discovered manifests first. */
async function packageInstalled(
  manifestPath: string,
): Promise<{ installed: Record<string, InstalledInfo>; installedDir: boolean }> {
  const root = projectRoot();
  if (!root) return { installed: {}, installedDir: false };
  const { manifests } = await listManifests();
  const manifest = manifests.find((m) => m.path === manifestPath);
  if (!manifest) return { installed: {}, installedDir: false };

  switch (manifest.ecosystem) {
    case "cargo":
      return lockResolved(root, manifest, ["Cargo.lock"], { "Cargo.lock": cargoLockInfo });
    case "python":
      return lockResolved(root, manifest, ["uv.lock", "poetry.lock", "pdm.lock", "Pipfile.lock"], {
        "uv.lock": pythonTomlLockInfo,
        "poetry.lock": pythonTomlLockInfo,
        "pdm.lock": pythonTomlLockInfo,
        "Pipfile.lock": pipfileLockInfo,
      });
    case "ruby":
      return lockResolved(root, manifest, ["Gemfile.lock"], { "Gemfile.lock": gemfileLockInfo });
    case "composer":
      return lockResolved(root, manifest, ["composer.lock"], { "composer.lock": composerLockInfo });
    case "go": {
      const text = await readRel(root, manifest.path);
      return { installed: text != null ? goModInfo(text) : {}, installedDir: text != null };
    }
    default:
      return npmInstalled(root, manifest);
  }
}

// npm-family lock files, nearest-first. Order = the resolver preference when more
// than one is present (rare): the package manager's own lock wins.
const NPM_LOCKS = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock"];

/** npm resolution: versions come from the lock file (package-lock.json /
 *  pnpm-lock.yaml / yarn.lock / bun.lock) — the reproducible source of truth that
 *  works without `npm install`, consistent with every other ecosystem. When
 *  node_modules is present its richer metadata (description / license / links) is
 *  overlaid on top. `installedDir` (= "versions resolved") is true when a lock OR
 *  node_modules supplied them; false → the Partial "no lock" state. Dep names are
 *  filesystem-guarded (isSafeDepName) before any node_modules read. */
async function npmInstalled(
  root: vscode.Uri,
  manifest: Manifest,
): Promise<{ installed: Record<string, InstalledInfo>; installedDir: boolean }> {
  const dir = dirOf(manifest.path);

  // 1. Versions + sub-deps from the nearest lock file.
  const lock = await readNearestLock(root, dir, NPM_LOCKS);
  const fromLock = lock ? npmLockInfo(lock.name, lock.text) : {};

  // 2. node_modules metadata overlay (only when installed), nearest first.
  const nmDirs = [...new Set([dir ? `${dir}/node_modules` : "node_modules", "node_modules"])];
  let nodeModules = false;
  const fromNm: Record<string, InstalledInfo> = {};
  await Promise.all(
    manifest.deps.map(async (dep) => {
      if (!isSafeDepName(dep.name)) return;
      for (const d of nmDirs) {
        const text = await readFile(vscode.Uri.joinPath(root, d, ...dep.name.split("/"), "package.json"));
        if (text != null) {
          fromNm[dep.name] = installedInfo(text);
          nodeModules = true;
          return;
        }
      }
    }),
  );

  // node_modules (actual + rich metadata) wins over the lock when present.
  const installed: Record<string, InstalledInfo> = {};
  for (const dep of manifest.deps) {
    const info = fromNm[dep.name] ?? fromLock[dep.name];
    if (info) installed[dep.name] = info;
  }
  return { installed, installedDir: lock != null || nodeModules };
}

/* -------------------------------------------------------------- vuln audit */

/** GET/POST the OSV API through the single online gate (`online`). The host is the
 *  only side that touches the network; the webview stays offline. Throws on
 *  off / non-2xx / timeout so the caller can fall back to an "unavailable"
 *  (unknown) state rather than "clean". */
function osvFetch(path: string, init?: { method: string; body: string }): Promise<unknown> {
  return online.json(`https://api.osv.dev${path}`, {
    timeoutMs: 15000,
    method: init?.method,
    body: init?.body,
    headers: init ? { "content-type": "application/json" } : undefined,
  });
}

/** Audit a manifest's declared dependencies (the rows the list shows) against
 *  OSV in a single querybatch. `available:false` means the lookup itself failed
 *  (offline / API error) — the UI shows "unknown" rather than implying the deps
 *  are clean. Deps with no resolved version are skipped (can't be matched). */
async function auditManifest(
  manifestPath: string,
  manifestList?: Manifest[],
): Promise<{ available: boolean; vulns: AuditVulns }> {
  const manifests = manifestList ?? (await listManifests()).manifests;
  const manifest = manifests.find((m) => m.path === manifestPath);
  // Manifest gone (edited/removed between list and audit) — that's "couldn't
  // check", not "checked and clean", so report unknown rather than no-vulns.
  if (!manifest) return { available: false, vulns: {} };
  const { installed } = await packageInstalled(manifestPath);
  const pkgs: AuditPkg[] = [];
  for (const d of manifest.deps) {
    const version = installed[d.name]?.version ?? "";
    if (version) pkgs.push({ name: d.name, ecosystem: manifest.ecosystem, version });
  }
  const { body, queried } = buildBatchQuery(pkgs);
  if (!queried.length) return { available: true, vulns: {} };
  try {
    const res = await osvFetch("/v1/querybatch", { method: "POST", body: JSON.stringify(body) });
    return { available: true, vulns: parseBatchResult(queried, res) };
  } catch {
    return { available: false, vulns: {} };
  }
}

/** Fetch advisory details for one package's vulnerability ids (lazy — only when
 *  its detail panel opens). Ids are validated before going into the URL, and the
 *  count is capped so a pathological package can't fan out unbounded requests. */
async function fetchAdvisories(name: string, ids: string[]): Promise<{ advisories: Advisory[] }> {
  const safe = ids.filter((id) => /^[A-Za-z0-9._-]{1,64}$/.test(id)).slice(0, 50);
  const results = await Promise.all(
    safe.map(async (id) => {
      try {
        return parseAdvisory(name, await osvFetch(`/v1/vulns/${id}`));
      } catch {
        return null;
      }
    }),
  );
  return { advisories: results.filter((a): a is Advisory => a !== null) };
}

/* ------------------------------------------------------------ outdated check */

/** GET a package registry as JSON (or JSON Lines for the crates.io index). Throws
 *  on off / non-2xx / timeout so the caller counts it as a failed probe rather than
 *  "up to date". Pacing, caching and the User-Agent are the gate's (`online`). */
async function registryFetch(url: string, format?: Registry["format"]): Promise<unknown> {
  if (format === "jsonl") return parseJsonLines(await online.text(url, { timeoutMs: 10000 }));
  return online.json(url, { timeoutMs: 10000, headers: { accept: "application/json" } });
}

/** The latest version of one package from its registry. When the registry has no
 *  such name (404) and spells names in a way the manifest may not (crates `a_b` vs
 *  `a-b`), the alternate spelling is tried before giving up. */
async function registryLatest(registry: Registry, name: string, url: string): Promise<string> {
  try {
    return registry.latest(await registryFetch(url, registry.format));
  } catch (e) {
    const alternate = e instanceof OnlineHttpError && e.status === 404 ? registry.fallbackUrl?.(name) : null;
    if (!alternate) throw e;
    return registry.latest(await registryFetch(alternate, registry.format));
  }
}

/** Run `tasks` with at most `limit` in flight, preserving result order. Caps the
 *  fan-out so a large manifest doesn't open dozens of registry connections at once
 *  (and trip rate limits). */
async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** A manifest's declared deps too many to probe registries for in one go. Real
 *  manifests stay well under this; beyond it, the extra deps just go unprobed and
 *  show "—" (unknown), never a false "up to date". */
const MAX_OUTDATED = 300;

/** Check a manifest's declared dependencies for newer published versions. Each
 *  ecosystem has its own registry, so this fans out one request per package
 *  (pooled). `available:false` means every probe failed (offline) → the UI says
 *  "unknown" rather than implying everything is current. Per-package failures just
 *  omit that package (it shows "—"). Workspace-internal packages are skipped (they
 *  aren't on a public registry). The bump is computed against the resolved version
 *  when known; without one, the latest still shows but no update is claimed. */
async function checkOutdated(
  manifestPath: string,
  manifestList?: Manifest[],
): Promise<{ available: boolean; latest: Record<string, { version: string; bump: Bump }> }> {
  const manifests = manifestList ?? (await listManifests()).manifests;
  const manifest = manifests.find((m) => m.path === manifestPath);
  // Manifest gone between list and check — unknown, not "everything current".
  if (!manifest) return { available: false, latest: {} };
  const registry = REGISTRY[manifest.ecosystem];
  const internal = new Set(manifests.map((m) => m.name).filter(Boolean));
  const { installed } = await packageInstalled(manifestPath);

  const targets = manifest.deps
    .filter((d) => !internal.has(d.name))
    .map((d) => ({ name: d.name, url: registry.url(d.name) }))
    .filter((t): t is { name: string; url: string } => t.url !== null)
    .slice(0, MAX_OUTDATED);

  let attempts = 0;
  let failures = 0;
  const latest: Record<string, { version: string; bump: Bump }> = {};
  await mapPool(targets, 8, async ({ name, url }) => {
    attempts++;
    try {
      const version = await registryLatest(registry, name, url);
      if (!version) return;
      const resolved = installed[name]?.version ?? "";
      latest[name] = { version, bump: resolved ? classifyBump(resolved, version) : "" };
    } catch {
      failures++;
    }
  });

  return { available: !(attempts > 0 && failures === attempts), latest };
}

/** Per-manifest vulnerability + outdated summary for the manifest sidebar, so a
 *  polyglot repo shows at a glance which manifests have issues without opening
 *  each. Audits and version-checks every manifest (the active one is also covered
 *  in full by packages.audit / packages.outdated; this is the all-manifests roll-
 *  up). Counts only — `available:false` for either check yields a 0 count, so a
 *  manifest we couldn't reach shows no badge rather than a false "clean" one (the
 *  authoritative "unknown" banner lives in the opened manifest's main view). */
interface ManifestSummary {
  vulns: number;
  vulnAvailable: boolean;
  outdated: number;
  outdatedAvailable: boolean;
  worstBump: Bump;
}
async function packagesOverview(): Promise<{ manifests: Record<string, ManifestSummary> }> {
  const { manifests } = await listManifests();
  const entries = await mapPool(manifests, 3, async (m): Promise<[string, ManifestSummary]> => {
    const [audit, outdated] = await Promise.all([auditManifest(m.path, manifests), checkOutdated(m.path, manifests)]);
    const bumps = outdated.available
      ? Object.values(outdated.latest)
          .map((l) => l.bump)
          .filter((b): b is Bump => b !== "")
      : [];
    return [
      m.path,
      {
        vulns: audit.available ? Object.keys(audit.vulns).length : 0,
        vulnAvailable: audit.available,
        outdated: bumps.length,
        outdatedAvailable: outdated.available,
        worstBump: worstBump(bumps),
      },
    ];
  });
  return { manifests: Object.fromEntries(entries) };
}

/* -------------------------------------------------- container image updates */

/** Fetch a Docker Hub repository's tags (the first couple of pages by recency).
 *  We compute the max version from the list ourselves, so ordering only has to put
 *  the newest tags within reach. Throws on failure so the caller counts a failed
 *  probe rather than "up to date". */
async function fetchHubTags(repo: string): Promise<string[]> {
  const tags: string[] = [];
  let url: string | null = `https://hub.docker.com/v2/repositories/${repo}/tags?page_size=100`;
  for (let page = 0; page < 2 && url; page++) {
    const json = (await registryFetch(url)) as { next?: unknown };
    tags.push(...parseHubTags(json));
    url = typeof json.next === "string" ? json.next : null;
  }
  return tags;
}

/** Image references too many to probe in one pass — real compose files stay well
 *  under this; beyond it the extras just go unchecked (no badge), never falsely
 *  "current". */
const MAX_IMAGE_PROBES = 60;

/** All `image:` refs declared by compose services (built services have none). */
async function composeServiceImages(): Promise<{ service: string; image: string }[]> {
  const text = await readComposeFile();
  if (text == null) return [];
  let compose: { services?: Record<string, { image?: unknown }> };
  try {
    compose = parseCompose(text) as { services?: Record<string, { image?: unknown }> };
  } catch {
    return [];
  }
  const out: { service: string; image: string }[] = [];
  for (const [service, def] of Object.entries(compose.services ?? {})) {
    const image = typeof def?.image === "string" ? def.image : "";
    if (image) out.push({ service, image });
  }
  return out;
}

/** Probe Docker Hub for a newer tag of each compose base image. One probe per
 *  distinct repo (cached, since several services share an image). Shared by the
 *  service-keyed view (infra diagram) and the image-keyed view (resource list):
 *  one fetch loop, two shapings. `available:false` = every probe failed (offline)
 *  → the UI says "unknown" rather than implying all images are current. Non-Hub /
 *  built / non-version images are skipped (not comparable). */
async function probeComposeImages(): Promise<{
  available: boolean;
  items: { service: string; image: string; upd: { tag: string; bump: Bump } | null }[];
}> {
  const targets = (await composeServiceImages())
    .map(({ service, image }) => ({ service, image, ref: parseImageRef(image) }))
    .filter((t) => t.ref?.hubRepo && t.ref.version)
    .slice(0, MAX_IMAGE_PROBES);

  const tagCache = new Map<string, string[] | null>(); // repo → tags, or null on failure
  let attempts = 0;
  let failures = 0;
  const items: { service: string; image: string; upd: { tag: string; bump: Bump } | null }[] = [];
  await mapPool(targets, 6, async ({ service, image, ref }) => {
    if (!ref?.hubRepo) return;
    attempts++;
    let tags = tagCache.get(ref.hubRepo);
    if (tags === undefined) {
      try {
        tags = await fetchHubTags(ref.hubRepo);
      } catch {
        tags = null;
      }
      tagCache.set(ref.hubRepo, tags);
    }
    if (tags === null) {
      failures++;
      return;
    }
    items.push({ service, image, upd: imageUpdate(ref, tags) });
  });
  return { available: !(attempts > 0 && failures === attempts), items };
}

/** Service-keyed newer-tag map for the infra diagram. */
async function checkImageUpdates(): Promise<{
  available: boolean;
  updates: Record<string, { tag: string; bump: Bump }>;
}> {
  const { available, items } = await probeComposeImages();
  const updates: Record<string, { tag: string; bump: Bump }> = {};
  for (const it of items) if (it.upd) updates[it.service] = it.upd;
  return { available, updates };
}

/** Image-keyed newer-tag map for the Docker resource list, whose container and
 *  image rows match by imageKey (they carry image refs, not service names). */
async function imageUpdatesByImage(): Promise<{
  available: boolean;
  updates: Record<string, { tag: string; bump: Bump }>;
}> {
  const { available, items } = await probeComposeImages();
  const updates: Record<string, { tag: string; bump: Bump }> = {};
  for (const it of items) if (it.upd) updates[imageKey(it.image)] = it.upd;
  return { available, updates };
}

/* --------------------------------------------- base image vulnerability scan */

let scannerProbe: Promise<Scanner | null> | undefined;
/** Detect a vulnerability scanner on PATH (Trivy preferred, then Grype). Cached
 *  for the session; installing one mid-session is rare and a reload re-probes. */
function detectScanner(): Promise<Scanner | null> {
  if (scannerProbe) return scannerProbe;
  const has = async (cmd: string) => {
    try {
      await execFileP(cmd, ["--version"], { timeout: 5000 });
      return true;
    } catch {
      return false;
    }
  };
  scannerProbe = (async () => pickScanner({ trivy: await has("trivy"), grype: await has("grype") }))();
  return scannerProbe;
}

/** Images too many to scan in one pass; the extras go unscanned (no badge),
 *  never falsely "clean". Scanning is heavy, so this is deliberately small. */
const MAX_IMAGE_SCANS = 20;

/** Scan one image ref, returning severity counts or null on failure (a failed
 *  scan is omitted, never reported as clean). */
async function scanImage(scanner: Scanner, ref: string): Promise<SeverityCounts | null> {
  try {
    // `--` ends option parsing so an image ref that starts with "-" can't be
    // read as a flag (defence-in-depth; the ref already comes from the compose
    // file and is filtered to locally-present images).
    const args =
      scanner === "trivy"
        ? ["image", "--quiet", "--format", "json", "--severity", "CRITICAL,HIGH,MEDIUM,LOW", "--", ref]
        : ["-o", "json", "-q", "--", ref];
    const { stdout } = await execFileP(scanner, args, { timeout: 180000, maxBuffer: 64 * 1024 * 1024 });
    return parseScan(scanner, JSON.parse(stdout || "{}"));
  } catch {
    return null;
  }
}

/** Scan the compose base images that are present locally (so we never pull) for
 *  known vulnerabilities, keyed by imageKey. `available:false` = no scanner
 *  installed, or online checks are off (the scanners fetch their own vulnerability
 *  database) → the UI says scanning is off rather than implying "clean". */
async function checkImageVulns(): Promise<{
  available: boolean;
  scanner?: Scanner;
  vulns: Record<string, SeverityCounts>;
}> {
  if (!online.enabled()) return { available: false, vulns: {} };
  // Runs a program on the project's images — never in an untrusted workspace. Checked
  // here because scanImage swallows its own errors and would report "not scanned".
  assertTrusted();
  const scanner = await detectScanner();
  if (!scanner) return { available: false, vulns: {} };

  const composeImgs = await composeServiceImages();
  if (composeImgs.length === 0) return { available: true, scanner, vulns: {} };
  // Only scan images already pulled locally — scanning by ref would otherwise pull
  // from the registry, which a read-only viewer must never trigger.
  const local = new Set((await listImages(composeImgs.map((c) => c.image))).map((i) => `${i.repository}:${i.tag}`));
  const distinct = [
    ...new Map(
      composeImgs.map((c) => [imageKey(c.image), c.image] as const).filter(([key]) => local.has(key)),
    ).values(),
  ].slice(0, MAX_IMAGE_SCANS);

  const vulns: Record<string, SeverityCounts> = {};
  await mapPool(distinct, 2, async (image) => {
    const counts = await scanImage(scanner, image);
    if (counts) vulns[imageKey(image)] = counts;
  });
  return { available: true, scanner, vulns };
}

/* ------------------------------------------------ GitHub Action updates */

/** Distinct actions too many to probe in one pass — beyond this the extras go
 *  unchecked (no badge), never falsely "current". */
const MAX_ACTION_PROBES = 60;

/** Check the workflows' `uses:` actions for newer GitHub releases. Probes each
 *  distinct repo's tag list once (cached — `actions/checkout` recurs), keyed
 *  by the full `uses` string so different pins of the same repo classify separately.
 *  `available:false` means every probe failed (offline) → the UI says "unknown"
 *  rather than implying all actions are current; a per-action failure just omits it.
 *  Local / docker / branch / SHA pins are skipped (not comparable to a version). */
async function checkActionUpdates(): Promise<{
  available: boolean;
  updates: Record<string, { latest: string; bump: Bump }>;
}> {
  const { workflows } = await listWorkflows();
  const usesSet = new Set<string>();
  // GitHub Actions only — Cloud Build step images aren't `owner/repo@ref` actions,
  // so they must not be probed against github.com tags.
  for (const w of workflows)
    if (w.provider === "github") for (const j of w.jobs) for (const s of j.steps) if (s.uses) usesSet.add(s.uses);

  const targets = [...usesSet]
    .map((uses) => ({ uses, action: parseActionRef(uses) }))
    .filter((t) => t.action.repo)
    .slice(0, MAX_ACTION_PROBES);

  const repoCache = new Map<string, string[] | null>(); // repo → tags, or null on failure
  let attempts = 0;
  let failures = 0;
  const updates: Record<string, { latest: string; bump: Bump }> = {};
  await mapPool(targets, 6, async ({ uses, action }) => {
    if (!action.repo) return;
    attempts++;
    let tags = repoCache.get(action.repo);
    if (tags === undefined) {
      try {
        tags = parseActionTags(
          await online.json(`https://api.github.com/repos/${action.repo}/tags?per_page=100`, {
            timeoutMs: 10000,
            headers: { accept: "application/vnd.github+json" },
          }),
        );
      } catch {
        tags = null;
      }
      repoCache.set(action.repo, tags);
    }
    if (tags === null) {
      failures++;
      return;
    }
    const upd = actionUpdate(action, tags);
    if (upd) updates[uses] = upd;
  });

  return { available: !(attempts > 0 && failures === attempts), updates };
}

/** Scripts declared in a manifest (package.json / composer.json). Read-only — we
 *  list them; we don't run them. */
async function packageScripts(manifestPath: string): Promise<{ scripts: Script[] }> {
  const root = projectRoot();
  if (!root) return { scripts: [] };
  const { manifests } = await listManifests();
  const manifest = manifests.find((m) => m.path === manifestPath);
  if (!manifest) return { scripts: [] };
  const text = await readRel(root, manifest.path);
  return { scripts: text != null ? parseScripts(manifest.ecosystem, text) : [] };
}

/* -------------------------------------------------------------- dep graph */

const MAX_TREE_NODES = 60;

/** Build a name→{version,deps} map by walking node_modules from `start` in BFS
 *  order, bounded by `cap` reads. npm's install tree only has each declared dep's
 *  own package.json read by packageInstalled, so the transitive graph needs its
 *  own walk. Hoisted deps resolve at the manifest's node_modules or the root's;
 *  a name we can't find becomes a versionless leaf (still shown as depended-on). */
async function npmDepsMap(
  root: vscode.Uri,
  nmDirs: string[],
  start: string,
  cap: number,
): Promise<Record<string, { version: string; deps: string[] }>> {
  const out: Record<string, { version: string; deps: string[] }> = {};
  const queued = new Set([start]);
  const queue = [start];
  while (queue.length && Object.keys(out).length < cap) {
    const name = queue.shift() as string;
    if (!isSafeDepName(name)) continue;
    let text: string | null = null;
    for (const d of nmDirs) {
      text = await readFile(vscode.Uri.joinPath(root, d, ...name.split("/"), "package.json"));
      if (text != null) break;
    }
    if (text == null) {
      out[name] = { version: "", deps: [] };
      continue;
    }
    const info = installedInfo(text);
    out[name] = { version: info.version, deps: info.deps.map((d) => d.name) };
    for (const d of info.deps) {
      if (!queued.has(d.name)) {
        queued.add(d.name);
        queue.push(d.name);
      }
    }
  }
  return out;
}

/** The transitive dependency subtree rooted at one package, for the detail
 *  panel's graph. Lock-file ecosystems already parse to a full graph; npm walks
 *  node_modules. The subtree's nodes are audited against OSV in one batch so the
 *  graph can mark which dependencies (at any depth) carry known vulnerabilities —
 *  showing the path a vulnerability sits on. */
async function packageTree(
  manifestPath: string,
  name: string,
): Promise<{
  root: string;
  nodes: { id: string; version: string; vulns: number; internal: boolean }[];
  edges: { from: string; to: string }[];
  truncated: boolean;
}> {
  const empty = { root: name, nodes: [], edges: [], truncated: false };
  const root = projectRoot();
  if (!root || !name) return empty;
  const { manifests } = await listManifests();
  const manifest = manifests.find((m) => m.path === manifestPath);
  if (!manifest) return empty;
  const internalNames = new Set(manifests.map((m) => m.name).filter(Boolean));

  let depsMap: Record<string, { version: string; deps: string[] }>;
  if (manifest.ecosystem === "npm") {
    const dir = dirOf(manifest.path);
    const nmDirs = [...new Set([dir ? `${dir}/node_modules` : "node_modules", "node_modules"])];
    depsMap = await npmDepsMap(root, nmDirs, name, MAX_TREE_NODES + 1);
  } else {
    // Lock-file ecosystems: the parsed lock is already the whole graph.
    const { installed } = await packageInstalled(manifestPath);
    depsMap = {};
    for (const [n, info] of Object.entries(installed))
      depsMap[n] = { version: info.version, deps: info.deps.map((d) => d.name) };
  }

  const sub = buildSubtree(depsMap, name, MAX_TREE_NODES);

  // Audit every node version once; offline → no marks (the graph still draws).
  let vulns: AuditVulns = {};
  const auditPkgs: AuditPkg[] = sub.nodes
    .filter((n) => n.version)
    .map((n) => ({ name: n.id, ecosystem: manifest.ecosystem, version: n.version }));
  const { body, queried } = buildBatchQuery(auditPkgs);
  if (queried.length) {
    try {
      vulns = parseBatchResult(
        queried,
        await osvFetch("/v1/querybatch", { method: "POST", body: JSON.stringify(body) }),
      );
    } catch {
      // offline — leave vulns empty
    }
  }

  return {
    root: name,
    nodes: sub.nodes.map((n) => ({
      id: n.id,
      version: n.version,
      vulns: vulns[n.id]?.ids.length ?? 0,
      internal: internalNames.has(n.id),
    })),
    edges: sub.edges,
    truncated: sub.truncated,
  };
}

/* ----------------------------------------------------------------- ci/cd */

// Cloud Build configs are conventionally named cloudbuild.yaml, with multi-config
// repos using cloudbuild-<x>.yaml; the filename scope keeps this from sweeping
// arbitrary YAML, and parseCloudBuild's "needs a steps array" guard rejects any
// same-named file that isn't actually a build config.
const MAX_CLOUDBUILD_FILES = 50;

/** Parse the project's CI/CD pipeline definitions (GitHub Actions workflows and
 *  Cloud Build configs) into the shared model via the per-provider adapters.
 *  Read-only — we show the definitions, not run history (that needs each provider's
 *  API + a token). A malformed file is skipped, not fatal. */
async function listWorkflows(): Promise<{ workflows: Workflow[] }> {
  const root = projectRoot();
  if (!root) return { workflows: [] };
  const rel = (uri: vscode.Uri) => relative(root.fsPath, uri.fsPath).split(sep).join("/");
  const workflows: Workflow[] = [];

  for (const uri of await vscode.workspace.findFiles(
    new vscode.RelativePattern(root, ".github/workflows/*.{yml,yaml}"),
  )) {
    const text = await readFile(uri);
    if (text == null) continue;
    let parsed: unknown;
    try {
      parsed = parseYaml(text);
    } catch {
      continue;
    }
    const wf = parseWorkflow(rel(uri), parsed);
    if (wf) workflows.push(wf);
  }

  for (const uri of await vscode.workspace.findFiles(
    new vscode.RelativePattern(root, "**/cloudbuild*.{yaml,yml}"),
    "**/{node_modules,dist,build,vendor}/**",
    MAX_CLOUDBUILD_FILES,
  )) {
    const text = await readFile(uri);
    if (text == null) continue;
    let parsed: unknown;
    try {
      parsed = parseYaml(text);
    } catch {
      continue;
    }
    const wf = parseCloudBuild(rel(uri), parsed);
    if (wf) workflows.push(wf);
  }

  workflows.sort((a, b) => a.path.localeCompare(b.path));
  return { workflows };
}

// The Routes screen reads route files to extract method/render declarations; a
// pathological tree is capped here (the instance is then marked truncated).
const MAX_ROUTE_FILES = 400;

/** Route map: detect file-convention routers from each npm manifest's declared
 *  dependencies (Next.js / SvelteKit / Nuxt / Astro / Remix), scan their route
 *  dirs, and reconstruct the URL surface. Read-only — files are only read so the
 *  pure adapters can extract methods and render declarations. */
async function listRoutes(): Promise<{ routers: RouterInstance[] }> {
  const root = projectRoot();
  if (!root) return { routers: [] };
  const { manifests } = await listManifests();
  const routers: RouterInstance[] = [];
  const seen = new Set<string>();
  for (const m of manifests) {
    if (m.ecosystem !== "npm") continue;
    const base = m.path.includes("/") ? m.path.slice(0, m.path.lastIndexOf("/")) : "";
    for (const conv of conventionsFor(m.deps.map((d) => d.name))) {
      const lists: ReturnType<typeof buildRoutes>[] = [];
      let truncated = false;
      let instanceDir = "";
      for (const source of conv.sources) {
        for (const dir of source.dirs) {
          const baseDir = base ? `${base}/${dir}` : dir;
          const hits = await vscode.workspace.findFiles(
            new vscode.RelativePattern(root, `${baseDir}/${source.pattern}`),
            "**/node_modules/**",
            MAX_ROUTE_FILES + 1,
          );
          if (hits.length === 0) continue;
          if (hits.length > MAX_ROUTE_FILES) truncated = true;
          const files: RouteFile[] = [];
          for (const uri of hits.slice(0, MAX_ROUTE_FILES)) {
            const rel = relative(root.fsPath, uri.fsPath)
              .split(sep)
              .join("/")
              .slice(baseDir.length + 1);
            files.push({ path: rel, content: (await readFile(uri)) ?? undefined });
          }
          lists.push(buildRoutes(conv.id, baseDir, files, source.prefix));
          if (!instanceDir) instanceDir = baseDir;
          break; // first dir candidate with matches wins for this source
        }
      }
      if (lists.length === 0) continue;
      const key = `${conv.id}:${instanceDir}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const inst = assembleRouter(conv.id, conv.framework, instanceDir, lists, truncated);
      // Code-defined routers glob candidate files; zero recognized routes means
      // no router code lives here (not an empty-but-real route tree).
      if (conv.codeDefined && inst.routes.length === 0) continue;
      routers.push(inst);
    }
  }
  // Declared specs (OpenAPI/Swagger) are route sources too — not tied to any
  // npm manifest, so they're scanned independently of the framework loop.
  const specHits = await vscode.workspace.findFiles(
    new vscode.RelativePattern(root, "**/{openapi,swagger}.{json,yaml,yml}"),
    "**/{node_modules,dist,build,vendor}/**",
    20,
  );
  for (const uri of specHits) {
    const rel = relative(root.fsPath, uri.fsPath).split(sep).join("/");
    const content = await readFile(uri);
    if (content == null) continue;
    let doc: unknown;
    try {
      doc = rel.endsWith(".json") ? JSON.parse(content) : parseYaml(content);
    } catch {
      continue; // unparseable candidate — not a spec we can read
    }
    const specRoutes = openapiRoutes(doc, rel);
    if (specRoutes) routers.push(assembleRouter("openapi", "openapi", rel, [specRoutes], false));
  }
  routers.sort((a, b) => a.dir.localeCompare(b.dir) || a.router.localeCompare(b.router));
  return { routers };
}

/** Locale catalogs: files under conventionally-named catalog dirs, two layouts
 *  (locales/<locale>.json and locales/<locale>/<namespace>.json). The glob is
 *  scoped to known dir names so this never sweeps arbitrary project JSON. */
const I18N_DIRS = "{locales,locale,i18n,lang,langs,translations,messages}";
const MAX_I18N_FILES = 200;

async function listI18nCatalogs(): Promise<{ catalogs: I18nCatalog[]; truncated: boolean }> {
  const root = projectRoot();
  if (!root) return { catalogs: [], truncated: false };
  // Both layouts in one pass: dir/<locale>.json and dir/<locale>/<ns>.json.
  const hits = await vscode.workspace.findFiles(
    new vscode.RelativePattern(root, `**/${I18N_DIRS}/{*.json,*/*.json}`),
    "**/{node_modules,dist,build,vendor}/**",
    MAX_I18N_FILES + 1,
  );
  const truncated = hits.length > MAX_I18N_FILES;
  const files: LocaleFileInput[] = [];
  for (const uri of hits.slice(0, MAX_I18N_FILES)) {
    const rel = relative(root.fsPath, uri.fsPath).split(sep).join("/");
    // Only read files that can belong to a catalog (locale-named file, or a
    // file inside a locale-named subdir) — skips config JSON in those dirs.
    const parts = rel.split("/");
    const stem = parts[parts.length - 1].replace(/\.json$/, "");
    const parent = parts.length > 1 ? parts[parts.length - 2] : "";
    if (!isLocaleName(stem) && !isLocaleName(parent)) continue;
    const content = await readFile(uri);
    if (content == null) continue;
    files.push({ path: rel, content });
  }
  return { catalogs: buildCatalogs(files), truncated };
}

const MAX_CLAUDE_EXT_FILES = 300;

/** A project's Claude Code config (.claude/): hooks from settings.json /
 *  settings.local.json, and the extension files (skills / slash commands /
 *  subagents). Project-level only — user-level (~/.claude) is machine-specific
 *  and out of scope. Read-only: the host reads files and checks script existence;
 *  it never runs a hook. */
async function listClaudeConfig(): Promise<{ present: boolean; hooks: HookGroup[]; extensions: Extension[] }> {
  const root = projectRoot();
  if (!root) return { present: false, hooks: [], extensions: [] };
  const dir = vscode.Uri.joinPath(root, ".claude");

  // Hooks from the two settings files (local overrides project at runtime).
  const hooks: HookGroup[] = [];
  let anySettings = false;
  for (const [file, source] of [
    ["settings.json", "project"],
    ["settings.local.json", "local"],
  ] as [string, ConfigSource][]) {
    const text = await readFile(vscode.Uri.joinPath(dir, file));
    if (text == null) continue;
    anySettings = true;
    try {
      hooks.push(...parseHooks(JSON.parse(text), source));
    } catch {
      // malformed settings JSON — skip its hooks (don't crash the whole area)
    }
  }
  // Flag commands whose referenced in-repo script doesn't exist.
  for (const g of hooks) {
    for (const m of g.matchers) {
      for (const c of m.commands) {
        if (!c.script) continue;
        const uri = vscode.Uri.joinPath(root, ...c.script.split("/"));
        c.missing = (await readFile(uri)) == null;
      }
    }
  }

  // Extensions: skills, slash commands, subagents. Glob-scoped to .claude/.
  const extensions: Extension[] = [];
  const readFm = async (uri: vscode.Uri): Promise<unknown> => {
    const text = await readFile(uri);
    if (text == null) return null;
    const split = splitFrontmatter(text);
    if (!split) return null;
    try {
      return parseYaml(split.frontmatter);
    } catch {
      return null;
    }
  };
  const collect = async (glob: string, type: "skill" | "command" | "subagent") => {
    const hits = await vscode.workspace.findFiles(
      new vscode.RelativePattern(root, glob),
      undefined,
      MAX_CLAUDE_EXT_FILES,
    );
    for (const uri of hits) {
      const rel = relative(root.fsPath, uri.fsPath).split(sep).join("/");
      extensions.push(buildExtension(type, await readFm(uri), rel));
    }
  };
  await collect(".claude/skills/*/SKILL.md", "skill");
  await collect(".claude/commands/**/*.md", "command");
  await collect(".claude/agents/*.md", "subagent");

  return { present: anySettings || extensions.length > 0, hooks, extensions };
}

/** Client-exposed env prefixes for the Variables screen's exposure lint, from the
 *  frameworks the npm manifests actually declare (no dir-name guessing). Merged
 *  across the whole workspace — env files at the root feed every app in it. */
async function detectClientPrefixes(): Promise<ClientPrefix[]> {
  const { manifests } = await listManifests();
  const deps = new Set<string>();
  for (const m of manifests) {
    if (m.ecosystem !== "npm") continue;
    for (const d of m.deps) deps.add(d.name);
  }
  return clientPrefixes(detectFrameworks(deps));
}

/** Collect scheduled jobs (cron) from every place a project declares them, via the
 *  per-source adapters in schedule.ts. Read-only — the host only reads files; the
 *  webview computes the human description / next run. */
async function listSchedules(): Promise<{ jobs: ScheduledJob[] }> {
  const root = projectRoot();
  if (!root) return { jobs: [] };
  const rel = (uri: vscode.Uri) => relative(root.fsPath, uri.fsPath).split(sep).join("/");
  const jobs: ScheduledJob[] = [];
  const NODE = "**/node_modules/**";
  const find = (inc: string, exc: string = NODE) =>
    vscode.workspace.findFiles(new vscode.RelativePattern(root, inc), exc);

  for (const uri of await find(".github/workflows/*.{yml,yaml}")) {
    const text = await readFile(uri);
    if (text == null) continue;
    try {
      jobs.push(...parseGithubSchedules(parseYaml(text), rel(uri)));
    } catch {
      /* invalid YAML — skip */
    }
  }
  for (const uri of await find("**/{crontab,Crontab,*.crontab}")) {
    const text = await readFile(uri);
    if (text != null) jobs.push(...parseCrontab(text, rel(uri)));
  }
  for (const uri of await find("**/wrangler.toml")) {
    const text = await readFile(uri);
    if (text == null) continue;
    try {
      jobs.push(...parseWranglerCrons(parseToml(text), rel(uri)));
    } catch {
      /* invalid TOML — skip */
    }
  }
  for (const uri of await find("**/vercel.json")) {
    const text = await readFile(uri);
    if (text == null) continue;
    try {
      jobs.push(...parseVercelCrons(JSON.parse(text), rel(uri)));
    } catch {
      /* invalid JSON — skip */
    }
  }
  // Kubernetes manifests: scan YAML (workflows excluded — already read above) and
  // only parse files that mention a CronJob, to avoid parsing every manifest.
  for (const uri of await find("**/*.{yaml,yml}", "{**/node_modules/**,**/.github/**}")) {
    const text = await readFile(uri);
    if (text == null || !/kind:\s*["']?CronJob/.test(text)) continue;
    try {
      jobs.push(
        ...parseK8sCronJobs(
          parseAllDocuments(text).map((d) => d.toJSON()),
          rel(uri),
        ),
      );
    } catch {
      /* skip */
    }
  }
  return { jobs };
}

/** Read prisma's schema-as-code next to its migrations dir. Prisma always writes
 *  `migrations/` inside the schema directory, so `dirOf(migDir)` is that directory
 *  — which also means a monorepo-nested setup is already carried by `migDir`. Both
 *  layouts are handled: the classic single `schema.prisma`, and the 5.15+
 *  `prismaSchemaFolder` (a `schema/` folder of `.prisma` files, concatenated). */
async function readPrismaSchema(root: vscode.Uri, migDir: string): Promise<string | null> {
  const dir = dirOf(migDir);
  const single = await readFile(vscode.Uri.joinPath(root, dir, "schema.prisma"));
  if (single != null) return single;
  const folder = vscode.Uri.joinPath(root, dir, "schema");
  let entries: [string, vscode.FileType][] = [];
  try {
    entries = await vscode.workspace.fs.readDirectory(folder);
  } catch {
    return null;
  }
  const files = entries
    .filter(([n, t]) => t === vscode.FileType.File && n.endsWith(".prisma"))
    .map(([n]) => n)
    .sort();
  if (files.length === 0) return null;
  const texts = await Promise.all(files.map((n) => readFile(vscode.Uri.joinPath(folder, n))));
  const joined = texts.filter((t): t is string => t != null).join("\n");
  return joined || null;
}

/** Compare the declared schema (an ORM's schema-as-code) against the live database
 *  and report the drift. The declared source is taken from `database.migrations`:
 *  drizzle's meta snapshot or prisma's schema.prisma. Read-only. Honest about state:
 *  `supported:false` when there's no recognized declared-schema source, `live:false`
 *  when the connection isn't live (so we don't compare against demo data and report
 *  fake drift). */
async function schemaDrift(connectionName?: string) {
  const config = (await loadConfig()) ?? {};
  const mig = config.database?.migrations;
  const tool = (mig?.tool ?? "").toLowerCase();
  const root = projectRoot();
  if (!mig?.dir || !root) return { supported: false };
  let declared: DriftSchema;
  if (tool === "drizzle") {
    // Latest drizzle meta snapshot = highest-numbered <dir>/meta/NNNN_snapshot.json.
    const snaps = await vscode.workspace.findFiles(new vscode.RelativePattern(root, `${mig.dir}/meta/*_snapshot.json`));
    if (snaps.length === 0) return { supported: false };
    const latest = snaps
      .map((u) => u.fsPath)
      .sort()
      .at(-1)!;
    try {
      const text = await readFile(vscode.Uri.file(latest));
      declared = drizzleSnapshotToSchema(text ? JSON.parse(text) : {});
    } catch {
      return { supported: false };
    }
  } else if (tool === "prisma") {
    const text = await readPrismaSchema(root, mig.dir);
    if (text == null) return { supported: false };
    declared = prismaSchemaToSchema(text);
  } else {
    return { supported: false };
  }
  // Resolve a connection only when one exists (drift can be declared without a
  // connection); a non-live connection reports drift as sample, not real.
  const conn = (config.database?.connections ?? []).length > 0 ? await resolveConnection(connectionName) : null;
  const base = { supported: true, tool, connection: connectionName ?? "", declaredTables: declared.length };
  if (!conn || !isLive(conn)) return { ...base, live: false };
  const live = await schema(conn);
  // Drop, from the live side, tables that schema-as-code never declares so they
  // aren't reported as phantom "extra" tables:
  //  - the migration tracking table + prisma's reserved `_`-prefixed tables
  //    (_prisma_migrations + implicit m2m join tables) — see isUnmanagedTrackingTable
  //    (drizzle's __drizzle_migrations lives in its own schema, unseen here anyway),
  //  - views/matviews — schema() reads view columns from information_schema, but
  //    every view column reports nullable, which would fire false nullable drift;
  //    drift is a base-table concern (prismaSchemaToSchema drops `view` blocks too).
  const views = await viewNames(conn);
  const actual: DriftSchema = live.tables
    .filter((t) => !isUnmanagedTrackingTable(t.name, tool, mig.table) && !views.has(t.name))
    .map((t) => ({
      name: t.name,
      columns: t.columns.map((c) => ({ name: c.name, type: c.type, nullable: c.nullable })),
    }));
  return { ...base, live: true, drifts: diffSchema(declared, actual) };
}

/** Read the project's deploy-target descriptors (wrangler.toml / vercel.json /
 *  fly.toml) via the per-platform adapters in platform.ts. Read-only; only binding
 *  names + non-secret targets cross to the webview (the credential boundary). */
async function listPlatforms(): Promise<{ configs: PlatformConfig[] }> {
  const root = projectRoot();
  if (!root) return { configs: [] };
  const rel = (uri: vscode.Uri) => relative(root.fsPath, uri.fsPath).split(sep).join("/");
  const configs: PlatformConfig[] = [];
  const find = (inc: string) => vscode.workspace.findFiles(new vscode.RelativePattern(root, inc), "**/node_modules/**");
  for (const uri of await find("**/wrangler.toml")) {
    const text = await readFile(uri);
    if (text == null) continue;
    let c: PlatformConfig | null = null;
    try {
      c = parseWrangler(parseToml(text), rel(uri));
    } catch {
      /* invalid TOML — skip */
    }
    if (!c) continue;
    // Cloudflare Worker secrets: read the worker's sibling `.dev.vars*` files. Their
    // local dev values cross masked (revealable) like the Variables screen — only in
    // a trusted workspace, as for every env file; untrusted, only the names cross.
    // Use readDirectory so a gitignored `.dev.vars` still shows up.
    const trusted = isWorkspaceTrusted();
    const dir = vscode.Uri.joinPath(uri, "..");
    const devVars: DevVarsFile[] = [];
    let entries: [string, vscode.FileType][] = [];
    try {
      entries = await vscode.workspace.fs.readDirectory(dir);
    } catch {
      /* unreadable dir */
    }
    for (const [name, ftype] of entries) {
      if (ftype !== vscode.FileType.File) continue;
      const cls = classifyDevVars(name);
      if (!cls) continue;
      const dvText = await readFile(vscode.Uri.joinPath(dir, name));
      if (dvText == null) continue;
      const vars = parseDotenv(dvText);
      if (!trusted) for (const key of Object.keys(vars)) vars[key] = "";
      devVars.push({ env: cls.env, template: cls.template, vars });
    }
    if (devVars.length) withWorkerSecrets(c, foldDevVars(devVars));
    configs.push(c);
  }
  for (const uri of await find("**/vercel.json")) {
    const text = await readFile(uri);
    if (text == null) continue;
    try {
      const c = parseVercel(JSON.parse(text), rel(uri));
      if (c) configs.push(c);
    } catch {
      /* invalid JSON — skip */
    }
  }
  for (const uri of await find("**/fly.toml")) {
    const text = await readFile(uri);
    if (text == null) continue;
    try {
      const c = parseFly(parseToml(text), rel(uri));
      if (c) configs.push(c);
    } catch {
      /* invalid TOML — skip */
    }
  }
  configs.sort((a, b) => a.file.localeCompare(b.file));
  return { configs };
}

// CloudFormation/SAM templates have no fixed extension, so detection is by
// conventional name/location (then confirmed by content) rather than scanning
// every YAML/JSON in the repo. Extensible: add patterns here as needed.
const CFN_GLOBS = [
  "**/template.{yaml,yml,json}",
  "**/*.template",
  "**/*.{cfn,cf}.{yaml,yml,json}",
  "**/{cloudformation,cfn,templates,stacks}/**/*.{yaml,yml,json}",
];

/** Discover Infrastructure-as-Code stacks: Terraform modules (a directory's
 *  `.tf` / `.tf.json` files = one stack) and CloudFormation/SAM templates (one
 *  file = one stack, confirmed by content). Read-only — no terraform/cfn CLI. */
async function listIacStacks(): Promise<{ stacks: IacStack[] }> {
  const root = projectRoot();
  if (!root) return { stacks: [] };
  const rel = (uri: vscode.Uri) => relative(root.fsPath, uri.fsPath).split(sep).join("/");
  // `.terraform/` holds downloaded providers/modules — not the project's own code.
  const find = (inc: string) =>
    vscode.workspace.findFiles(new vscode.RelativePattern(root, inc), "**/{node_modules,.terraform}/**");
  const stacks: IacStack[] = [];

  // Terraform: group all .tf / .tf.json under a directory into one module stack.
  const tfByDir = new Map<string, Array<{ text: string; json?: unknown }>>();
  for (const uri of [...(await find("**/*.tf")), ...(await find("**/*.tf.json"))]) {
    const text = await readFile(uri);
    if (text == null) continue;
    const relPath = rel(uri);
    const dir = relPath.includes("/") ? relPath.slice(0, relPath.lastIndexOf("/")) : ".";
    const list = tfByDir.get(dir) ?? [];
    if (relPath.endsWith(".tf.json")) {
      try {
        list.push({ text: "", json: JSON.parse(text) });
      } catch {
        /* invalid JSON — skip file */
      }
    } else {
      list.push({ text });
    }
    tfByDir.set(dir, list);
  }
  // Variable values (terraform.tfvars / *.auto.tfvars[.json]) — per-env facts
  // like the GCP project id usually live here. Terraform precedence: the named
  // file first, then auto files in lexical order, later wins.
  const tfvarsByDir = new Map<string, Array<{ name: string; text: string }>>();
  for (const glob of ["**/terraform.tfvars", "**/terraform.tfvars.json", "**/*.auto.tfvars", "**/*.auto.tfvars.json"]) {
    for (const uri of await find(glob)) {
      const text = await readFile(uri);
      if (text == null) continue;
      const relPath = rel(uri);
      const dir = relPath.includes("/") ? relPath.slice(0, relPath.lastIndexOf("/")) : ".";
      tfvarsByDir.set(dir, [...(tfvarsByDir.get(dir) ?? []), { name: basename(relPath), text }]);
    }
  }
  const tfvarsFor = (dir: string): Record<string, string> | undefined => {
    const files = tfvarsByDir.get(dir);
    if (!files) return undefined;
    files.sort(
      (a, b) => Number(a.name.includes(".auto.")) - Number(b.name.includes(".auto.")) || a.name.localeCompare(b.name),
    );
    const merged: Record<string, string> = {};
    for (const f of files) Object.assign(merged, parseTfvars(f.name, f.text));
    return Object.keys(merged).length ? merged : undefined;
  };

  for (const [dir, files] of tfByDir) {
    const name = dir === "." ? basename(root.fsPath) : basename(dir);
    const stack = terraformStack(name, dir, files);
    const tfvars = tfvarsFor(dir);
    if (tfvars) stack.tfvars = tfvars;
    if (stack.resources.length || stack.variables.length || stack.outputs.length) stacks.push(stack);
  }

  // CloudFormation/SAM: confirm each candidate by content before adding.
  const seen = new Set<string>();
  for (const glob of CFN_GLOBS) {
    for (const uri of await find(glob)) {
      const relPath = rel(uri);
      if (seen.has(relPath)) continue;
      seen.add(relPath);
      const text = await readFile(uri);
      if (text == null) continue;
      try {
        const obj = relPath.endsWith(".json") ? JSON.parse(text) : parseYaml(text, { customTags: cfnTags });
        if (detectCfn(obj)) stacks.push(cloudformationStack(basename(relPath), relPath, obj));
      } catch {
        /* invalid template — skip */
      }
    }
  }

  stacks.sort((a, b) => a.file.localeCompare(b.file));
  return { stacks };
}

/* --------------------------------------------------------------- dispatch */

async function dispatch(channel: string, params: Record<string, unknown> = {}): Promise<unknown> {
  switch (channel) {
    case "db.tables": {
      const conn = await resolveConnection(params.connection as string | undefined);
      return { tables: isLive(conn) ? await listTables(conn) : DEMO_TABLES };
    }
    case "db.tableCounts": {
      const conn = await resolveConnection(params.connection as string | undefined);
      return { counts: isLive(conn) ? await tableRowCounts(conn) : demoTableCounts() };
    }
    case "db.rows": {
      const conn = await resolveConnection(params.connection as string | undefined);
      const table = String(params.table ?? "");
      // Page, page size, filters and sort come from the webview and are
      // re-validated here (runtime allowlists — the TS type is not trusted).
      const page = Math.max(0, Math.floor(Number(params.page) || 0));
      const limit = ROWS_PAGE_SIZES.includes(Number(params.limit)) ? Number(params.limit) : ROWS_PAGE_SIZES[1];
      const filters = sanitizeFilters(params.filters);
      const sort = sanitizeSort(params.sort);
      const opts = { limit, offset: page * limit, filters, sort };
      return isLive(conn) ? await fetchRows(conn, table, opts) : demoTableData(table, opts);
    }
    case "db.sqlLog": {
      // Scoped to the active connection like every Database tab; entries are
      // recorded by name, so pass the same name the switcher uses.
      return { entries: sqlLog(params.connection as string | undefined) };
    }
    case "db.schema": {
      const conn = await resolveConnection(params.connection as string | undefined);
      const s = isLive(conn) ? await schema(conn) : demoSchema();
      return { ...s, orms: detectOrms((await loadConfig()) ?? {}) };
    }
    case "db.info": {
      const conn = await resolveConnection(params.connection as string | undefined);
      return isLive(conn) ? await dbInfo(conn) : demoDbInfo();
    }
    case "db.settings": {
      const conn = await resolveConnection(params.connection as string | undefined);
      return isLive(conn) ? await dbSettings(conn) : demoDbSettings();
    }
    case "db.users": {
      const conn = await resolveConnection(params.connection as string | undefined);
      return isLive(conn) ? await dbUsers(conn) : demoDbUsers();
    }
    case "docker.overview": {
      const project = await resolveDockerProject();
      // Containers / networks / volumes are independent — fetch concurrently.
      // Only images depend on the container list (their image refs).
      const [containers, networks, volumes] = await Promise.all([
        listContainers(project),
        listNetworks(project),
        listVolumes(project),
      ]);
      // Compose-declared services with no container yet → "not created" rows, so
      // the list reflects the project's services (even when the stack is down)
      // and matches the Topology view rather than showing nothing.
      const composeText = await readComposeFile();
      const declared = composeText
        ? absentServices(parseCompose(composeText) as Parameters<typeof absentServices>[0], containers).map((s) => ({
            id: "",
            name: s.name,
            image: s.image,
            ports: "",
            state: "absent",
            status: "",
            service: s.name,
            profiles: s.profiles,
          }))
        : [];
      const allContainers = [...containers, ...declared];
      const images = await listImages(allContainers.map((c) => c.image));
      return { containers: allContainers, networks, volumes, images };
    }
    case "docker.action":
      // action is validated against an allowlist inside containerAction (the
      // payload is untrusted), so a forged message can't pass e.g. "rm".
      await containerAction(
        String(params.id ?? ""),
        String(params.action ?? "") as ContainerAction,
        await requireDockerProject(),
      );
      return { ok: true };
    case "docker.composeUp": {
      // Start a compose service that has no container yet (a "not created" row).
      const root = projectRoot();
      if (!root) throw new Error("Open a project folder first.");
      const composeFile = await resolveComposeRelPath(root, (await loadConfig()) ?? {});
      if (!composeFile) throw new Error("No compose file found for this project.");
      await composeUp({
        rootFs: root.fsPath,
        composeFile,
        project: await resolveDockerProject(),
        service: String(params.service ?? ""),
      });
      return { ok: true };
    }
    case "trust.manage":
      await vscode.commands.executeCommand("workbench.trust.manage");
      return { ok: true };
    case "docker.target":
      return dockerTarget();
    case "docker.ps": {
      // Fast container list (no stats) for the logs picker.
      return { containers: await psList(await resolveDockerProject()) };
    }
    case "docker.logs":
      return { lines: await containerLogs(String(params.id ?? ""), await requireDockerProject()) };
    case "infra.graph": {
      // Structure only — parse compose.yml and return immediately (no docker), so
      // the diagram renders instantly. Live status comes from "infra.runtime".
      const text = await readComposeFile();
      if (text == null) return { services: [], networks: [], volumes: [] };
      // A present-but-unparseable compose throws → the webview shows an Error
      // state (not a misleading "no services"), consistent with docker.overview.
      return buildInfraGraph(parseCompose(text) as Parameters<typeof buildInfraGraph>[0]);
    }
    case "infra.runtime": {
      // Async overlay for the already-rendered structure: which services are up,
      // and volume disk usage. The slow docker calls live here, off the render path.
      const text = await readComposeFile();
      if (text == null) return { services: {}, volumes: {} };
      // Unparseable compose throws → Error state, matching infra.graph.
      const compose = parseCompose(text);
      const project = await resolveDockerProject();
      const [containers, sizes] = await Promise.all([listContainers(project), volumeSizes(project)]);
      return {
        services: serviceStatuses(compose as Parameters<typeof serviceStatuses>[0], containers),
        volumes: sizes,
      };
    }
    case "infra.imageUpdates":
      return checkImageUpdates();
    case "docker.imageUpdates":
      return imageUpdatesByImage();
    case "image.vulns":
      return checkImageVulns();
    case "env.list":
      return { files: await listEnvGroups(), clientPrefixes: await detectClientPrefixes() };
    case "routes.list":
      return listRoutes();
    case "i18n.list":
      return listI18nCatalogs();
    case "agent.config":
      return listClaudeConfig();
    case "packages.list":
      return listManifests();
    case "packages.installed":
      return packageInstalled(String(params.manifest ?? ""));
    case "packages.audit":
      return auditManifest(String(params.manifest ?? ""));
    case "packages.outdated":
      return checkOutdated(String(params.manifest ?? ""));
    case "packages.overview":
      return packagesOverview();
    case "packages.advisories":
      return fetchAdvisories(String(params.name ?? ""), Array.isArray(params.ids) ? params.ids.map(String) : []);
    case "packages.tree":
      return packageTree(String(params.manifest ?? ""), String(params.name ?? ""));
    case "packages.scripts":
      return packageScripts(String(params.manifest ?? ""));
    case "cicd.list":
      return listWorkflows();
    case "cicd.actionUpdates":
      return checkActionUpdates();
    case "schedule.list":
      return listSchedules();
    case "platform.list":
      return listPlatforms();
    case "iac.list":
      return listIacStacks();
    case "env.fileVars":
      return envFileVars();
    case "tool.detect":
      return detectResources();
    case "migration.detect":
      return { found: await detectMigrations() };
    case "tool.add":
      return addTool(String(params.type ?? ""), params);
    case "tool.remove":
      return removeToolCmd(String(params.tool ?? ""));
    case "tool.removeConnection":
      return removeConnectionCmd(String(params.name ?? ""));
    case "migration.status":
      return migrationStatus(params.connection as string | undefined);
    case "migration.schema":
      return migrationSchema(params.connection as string | undefined);
    case "schema.drift":
      return schemaDrift(params.connection as string | undefined);
    case "migration.file":
      return migrationFile(String(params.file ?? ""));
    case "settings.update": {
      // Backend Studio's own extension settings (not .backend.yml). The config
      // listener reloads the webview so a language change applies immediately.
      const key = String(params.key ?? "");
      if (key !== "language" && key !== "timezone" && key !== "twoFingerScroll" && key !== "onlineChecks")
        throw new Error(`Unknown setting: ${key}`);
      // The value comes from the webview message, so it is checked here too.
      const value = checkSettingValue(key, params.value);
      await vscode.workspace.getConfiguration("backendStudio").update(key, value, vscode.ConfigurationTarget.Global);
      return { ok: true };
    }
    default:
      throw new Error(`Unknown channel: ${channel}`);
  }
}

/* ----------------------------------------------------------------- config cmd */

async function openConfigFile() {
  const root = projectRoot();
  if (!root) {
    vscode.window.showWarningMessage("Backend Studio: open a project folder first.");
    return;
  }
  const uri = vscode.Uri.joinPath(root, CONFIG_FILE);
  // Don't scaffold a .backend.yml that doesn't exist — it's created only by the
  // Tools screen. Point the user there instead of generating one for them.
  if ((await readFile(uri)) == null) {
    vscode.window.showInformationMessage(
      "Backend Studio: no .backend.yml yet — add a tool from the Backend Studio sidebar to create it.",
    );
    return;
  }
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
}

/* ----------------------------------------------------------------- webviews */

class SidebarViewProvider implements vscode.WebviewViewProvider {
  static readonly viewType = "backendStudio.sidebar";
  private view?: vscode.WebviewView;

  constructor(private readonly extensionUri: vscode.Uri) {}

  async resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [this.extensionUri] };
    view.webview.html = await renderHtml(view.webview, this.extensionUri, "sidebar");
    wireWebview(view.webview, this.extensionUri);
  }

  async reload() {
    if (this.view) {
      this.view.webview.html = await renderHtml(this.view.webview, this.extensionUri, "sidebar");
    }
  }
}

class StudioPanel {
  private static panels = new Map<PanelMode, StudioPanel>();
  private disposables: vscode.Disposable[] = [];

  static show(extensionUri: vscode.Uri, mode: PanelMode) {
    const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.One;
    const existing = StudioPanel.panels.get(mode);
    if (existing) {
      existing.panel.reveal(column);
      return;
    }
    const title = mode === "catalog" ? "Backend Studio — Components" : "Backend Studio";
    const panel = vscode.window.createWebviewPanel(`backendStudio.${mode}`, title, column, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [extensionUri],
    });
    StudioPanel.panels.set(mode, new StudioPanel(panel, extensionUri, mode));
  }

  static reloadAll() {
    for (const p of StudioPanel.panels.values()) void p.reload();
  }

  static html(mode: PanelMode): string | undefined {
    return StudioPanel.panels.get(mode)?.panel.webview.html;
  }

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    private readonly extensionUri: vscode.Uri,
    private readonly mode: PanelMode,
  ) {
    void this.reload();
    wireWebview(panel.webview, extensionUri, this.disposables);
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
  }

  async reload() {
    this.panel.webview.html = await renderHtml(this.panel.webview, this.extensionUri, this.mode);
  }

  private dispose() {
    StudioPanel.panels.delete(this.mode);
    this.panel.dispose();
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
  }
}

/* ----------------------------------------------------------------- messages */

interface RequestMessage {
  type: "request";
  id: number;
  channel: string;
  params?: Record<string, unknown>;
}
type LegacyMessage = { type: "openStudio" | "openConfig" | "ready" };

function wireWebview(webview: vscode.Webview, extensionUri: vscode.Uri, disposables?: vscode.Disposable[]) {
  webview.onDidReceiveMessage(
    async (m: RequestMessage | LegacyMessage) => {
      if (m.type === "request") {
        try {
          const data = await dispatch(m.channel, m.params ?? {});
          void webview.postMessage({ type: "response", id: m.id, ok: true, data });
        } catch (e) {
          void webview.postMessage({
            type: "response",
            id: m.id,
            ok: false,
            error: e instanceof Error ? e.message : String(e),
          });
        }
        return;
      }
      if (m.type === "openStudio") StudioPanel.show(extensionUri, "panel");
      else if (m.type === "openConfig") void openConfigFile();
    },
    null,
    disposables,
  );
}

/* --------------------------------------------------------------------- html */

async function renderHtml(webview: vscode.Webview, extensionUri: vscode.Uri, mode: RenderMode) {
  const uri = (...parts: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, ...parts));
  const scriptUri = uri("dist", "webview.js");
  const styleUri = uri("dist", "webview.css");
  const nonce = makeNonce();
  const loaded = await loadConfig();
  const config = loaded ?? {};
  // Validate the .backend.yml (only when one exists) so the webview can flag
  // unusable values / likely mistakes.
  const problems = loaded ? lintConfig(loaded, { validTools: VALID_TOOLS }) : [];
  const locale = localeFor();
  const settings = {
    language: vscode.workspace.getConfiguration("backendStudio").get<string>("language") ?? "auto",
    timezone: vscode.workspace.getConfiguration("backendStudio").get<string>("timezone") ?? "auto",
    twoFingerScroll:
      vscode.workspace.getConfiguration("backendStudio").get<string>("twoFingerScroll") ?? DEFAULT_TWO_FINGER_SCROLL,
    onlineChecks: online.enabled(),
  };
  const csp = webviewCsp(webview.cspSource, nonce, __DEV__);

  return `<!DOCTYPE html>
<html lang="${locale.replace(/[^a-zA-Z-]/g, "")}">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="${csp}" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <link href="${styleUri}" rel="stylesheet" />
    <title>Backend Studio</title>
  </head>
  <body data-mode="${mode}">
    <div id="root"></div>
    <script nonce="${nonce}">
      window.__BACKEND_STUDIO_MODE__ = ${jsonForScript(mode)};
      window.__BACKEND_STUDIO_LOCALE__ = ${jsonForScript(locale)};
      window.__BACKEND_STUDIO_HAS_CONFIG__ = ${jsonForScript(loaded != null)};
      window.__BACKEND_STUDIO_CONFIG__ = ${jsonForScript(await publicConfig(config))};
      window.__BACKEND_STUDIO_SETTINGS__ = ${jsonForScript(settings)};
      window.__BACKEND_STUDIO_CONFIG_PROBLEMS__ = ${jsonForScript(problems)};
      window.__BACKEND_STUDIO_TRUSTED__ = ${jsonForScript(vscode.workspace.isTrusted)};
      window.__BACKEND_STUDIO_ACTIVE_AREA__ = ${jsonForScript(takePendingArea())};
    </script>
    <script nonce="${nonce}" src="${scriptUri}"></script>
  </body>
</html>`;
}
