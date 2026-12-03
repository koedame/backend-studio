// Parse a project's Claude Code configuration (.claude/) into the model the
// agent config area renders. Pure: it operates on already-parsed objects (the
// host runs JSON/YAML parsers and the filesystem), so it unit-tests with plain
// values. Read-only — Backend Studio shows the config, it never runs hooks or
// edits settings.
//
// Scope (v1): project-level config only — `.claude/settings.json` (committed)
// and `.claude/settings.local.json` (personal overrides), plus the extension
// files under `.claude/{skills,commands,agents}`. User-level (~/.claude) is
// machine-specific and out of scope: the repository's config is the shared
// design surface this tool exists to make visible.

/** Which file a hook came from. Local overrides project at runtime. */
export type ConfigSource = "project" | "local";

export interface HookCmd {
  type: string;
  command: string;
  /** Project-relative path of the script the command runs, when it references
   *  one resolvably (`$CLAUDE_PROJECT_DIR/...` or a `.claude/...` path) — lets
   *  the host check the file exists. null for inline shell / external tools. */
  script: string | null;
  /** The referenced script does not exist (host-filled; false until checked). */
  missing: boolean;
}

export interface HookMatcher {
  /** Tool-name pattern the hook fires on ("" = all, for events without a matcher). */
  matcher: string;
  commands: HookCmd[];
}

export interface HookGroup {
  event: string;
  source: ConfigSource;
  matchers: HookMatcher[];
}

export type ExtensionType = "skill" | "command" | "subagent";

export interface Extension {
  type: ExtensionType;
  /** Resolved name (frontmatter name, else derived from the path). */
  name: string;
  /** The name as literally declared in frontmatter ("" if none) — kept distinct
   *  from `name` so the lint can flag a skill whose declared name ≠ its directory. */
  declaredName: string;
  description: string;
  /** Project-relative POSIX path. */
  path: string;
  source: ConfigSource;
  /** allowed-tools / tools, normalized to a list. */
  tools: string[];
  model: string;
  /** Slash command argument hint (commands only). */
  argumentHint: string;
}

export interface ClaudeConfig {
  present: boolean;
  hooks: HookGroup[];
  extensions: Extension[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

// `$CLAUDE_PROJECT_DIR/<relpath>` is the documented way to reference a repo
// script from a hook; a bare `.claude/...` path also resolves in-repo. Capture
// the project-relative path so the host can verify it exists.
const SCRIPT_RE = /\$CLAUDE_PROJECT_DIR\/([A-Za-z0-9._/-]+)|(?:^|[\s"'(])(\.claude\/[A-Za-z0-9._/-]+)/;

/** The in-repo script a hook command runs, project-relative, or null when the
 *  command is inline shell or an external tool (nothing to verify). */
export function extractHookScript(command: string): string | null {
  const m = SCRIPT_RE.exec(command);
  if (!m) return null;
  return (m[1] ?? m[2] ?? "").replace(/["')]+$/, "") || null;
}

/** Hooks from a parsed settings object. `settings.hooks` is
 *  `{ Event: [{ matcher?, hooks: [{ type, command }] }] }`. */
export function parseHooks(settings: unknown, source: ConfigSource): HookGroup[] {
  if (!isRecord(settings) || !isRecord(settings.hooks)) return [];
  const groups: HookGroup[] = [];
  for (const [event, entries] of Object.entries(settings.hooks)) {
    if (!Array.isArray(entries)) continue;
    const matchers: HookMatcher[] = [];
    for (const entry of entries) {
      if (!isRecord(entry)) continue;
      const cmds = Array.isArray(entry.hooks) ? entry.hooks : [];
      const commands: HookCmd[] = [];
      for (const h of cmds) {
        if (!isRecord(h)) continue;
        const command = str(h.command);
        commands.push({ type: str(h.type) || "command", command, script: extractHookScript(command), missing: false });
      }
      matchers.push({ matcher: str(entry.matcher), commands });
    }
    groups.push({ event, source, matchers });
  }
  return groups;
}

/** Split YAML frontmatter from a markdown doc. Returns null when there is no
 *  leading `---` fence. */
export function splitFrontmatter(md: string): { frontmatter: string; body: string } | null {
  if (!md.startsWith("---")) return null;
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(md);
  if (!m) return null;
  return { frontmatter: m[1], body: md.slice(m[0].length) };
}

/** Slash-command name from its path: `.claude/commands/git/commit.md` →
 *  `/git:commit` (nested dirs namespace with `:`). */
export function commandName(path: string): string {
  const m = /(?:^|\/)commands\/(.+)\.md$/.exec(path);
  const rel = m ? m[1] : path.replace(/\.md$/, "").replace(/^.*\//, "");
  return `/${rel.split("/").join(":")}`;
}

/** Skill directory name from `.claude/skills/<dir>/SKILL.md`. */
export function skillDirName(path: string): string {
  const parts = path.split("/");
  return parts.length >= 2 ? parts[parts.length - 2] : "";
}

const fileStem = (path: string): string => path.replace(/^.*\//, "").replace(/\.[^.]+$/, "");

/** allowed-tools / tools, normalized to a list (accepts a YAML list or a
 *  comma-separated string). */
export function normalizeTools(v: unknown): string[] {
  if (Array.isArray(v))
    return v
      .map(str)
      .map((s) => s.trim())
      .filter(Boolean);
  if (typeof v === "string")
    return v
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  return [];
}

/** Build an Extension from its parsed frontmatter (or null) and project path. */
export function buildExtension(
  type: ExtensionType,
  fm: unknown,
  path: string,
  source: ConfigSource = "project",
): Extension {
  const f = isRecord(fm) ? fm : {};
  const declaredName = str(f.name).trim();
  const derived = type === "skill" ? skillDirName(path) : type === "command" ? commandName(path) : fileStem(path);
  return {
    type,
    name: declaredName || derived,
    declaredName,
    description: str(f.description).trim(),
    path,
    source,
    tools: normalizeTools(f["allowed-tools"] ?? f.tools),
    model: str(f.model).trim(),
    argumentHint: str(f["argument-hint"]).trim(),
  };
}
