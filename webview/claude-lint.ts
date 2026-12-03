// Mechanical NG-pattern detection for a project's Claude Code config, plus the
// webview-side mirror types the agent config screens render. Pure — unit-tested
// directly. Findings carry i18n message keys; the UI shows a short line inline
// and the full "what / why / how" on hover, like schema-lint.

export type ConfigSource = "project" | "local";

export interface HookCmd {
  type: string;
  command: string;
  script: string | null;
  missing: boolean;
}
export interface HookMatcher {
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
  name: string;
  declaredName: string;
  description: string;
  path: string;
  source: ConfigSource;
  tools: string[];
  model: string;
  argumentHint: string;
}

export interface ClaudeConfig {
  present: boolean;
  hooks: HookGroup[];
  extensions: Extension[];
}

export interface Finding {
  code: string;
  severity: "warn" | "info";
  /** What the finding is about — a hook event or an extension name/path. */
  target: string;
  vars: Record<string, string>;
}

// Hook events Claude Code recognizes. An event outside this set is almost
// always a typo (e.g. "Stops"), so the hook silently never fires.
export const KNOWN_HOOK_EVENTS = new Set([
  "PreToolUse",
  "PostToolUse",
  "UserPromptSubmit",
  "Notification",
  "Stop",
  "SubagentStop",
  "SessionStart",
  "SessionEnd",
  "PreCompact",
]);

export function lintHooks(groups: HookGroup[]): Finding[] {
  const out: Finding[] = [];
  for (const g of groups) {
    if (!KNOWN_HOOK_EVENTS.has(g.event)) {
      out.push({ code: "hookUnknownEvent", severity: "warn", target: g.event, vars: { event: g.event } });
    }
    for (const m of g.matchers) {
      for (const c of m.commands) {
        if (c.missing && c.script) {
          out.push({
            code: "hookMissingScript",
            severity: "warn",
            target: g.event,
            vars: { event: g.event, script: c.script },
          });
        } else if (!c.command.trim()) {
          out.push({ code: "hookEmptyCommand", severity: "warn", target: g.event, vars: { event: g.event } });
        }
      }
    }
  }
  return out;
}

export function lintExtensions(exts: Extension[]): Finding[] {
  const out: Finding[] = [];
  // Duplicate name within a type = one shadows the other (Claude can't address
  // both). Count occurrences first.
  const counts = new Map<string, number>();
  for (const e of exts) {
    const key = `${e.type}:${e.name}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const reportedDup = new Set<string>();
  for (const e of exts) {
    if (!e.description.trim()) {
      out.push({ code: "extNoDescription", severity: "warn", target: e.name, vars: { type: e.type, name: e.name } });
    }
    // A skill's frontmatter name should match its directory; a mismatch means
    // the skill is addressed by one name but lives under another.
    if (e.type === "skill" && e.declaredName) {
      const dir = e.path.split("/").slice(-2, -1)[0] ?? "";
      if (dir && e.declaredName !== dir) {
        out.push({
          code: "extSkillNameMismatch",
          severity: "warn",
          target: e.name,
          vars: { name: e.declaredName, dir },
        });
      }
    }
    const key = `${e.type}:${e.name}`;
    if ((counts.get(key) ?? 0) > 1 && !reportedDup.has(key)) {
      reportedDup.add(key);
      out.push({ code: "extDuplicateName", severity: "warn", target: e.name, vars: { type: e.type, name: e.name } });
    }
  }
  return out;
}
