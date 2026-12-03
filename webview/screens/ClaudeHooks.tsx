import { useMemo } from "react";
import { Webhook, Terminal, FileWarning, TriangleAlert, CheckCircle2 } from "lucide-react";
import type { ScreenProps } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice } from "../ui";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";
import { lintHooks, type ClaudeConfig, type HookGroup, type HookCmd } from "../claude-lint";

/** The agent config area's Hooks tab: which events fire which commands, grouped
 *  by event. Hooks are the most invisible part of a project's config (they run
 *  silently), so this surfaces the event → matcher → command chain plus
 *  mechanical NG checks (a referenced script that doesn't exist, a typo'd event
 *  name, an empty command). Read-only — Backend Studio never runs hooks. */
export function ClaudeHooks({ screen, tabs, context }: ScreenProps) {
  const state = useAsync(() => request<ClaudeConfig>("agent.config"), []);
  const config = state.status === "ready" ? state.data : null;
  const groups = config?.hooks ?? [];
  const findings = useMemo(() => lintHooks(groups), [groups]);
  const unknownEvents = new Set(findings.filter((f) => f.code === "hookUnknownEvent").map((f) => f.target));
  const totalCommands = groups.reduce((n, g) => n + g.matchers.reduce((m, x) => m + x.commands.length, 0), 0);

  return (
    <ScreenFrame screen={screen} tabs={tabs} context={context}>
      {state.status === "loading" && <Skeleton variant="cards" rows={3} />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && groups.length === 0 && (
        <Notice
          icon={Webhook}
          color="orange"
          title={t("agent.hooks.empty.title")}
          message={t("agent.hooks.empty.hint")}
        />
      )}
      {state.status === "ready" && groups.length > 0 && (
        <div className="cc-main">
          <div className="list-toolbar">
            <span className="list-toolbar-count">
              {t("agent.hooks.summary", { commands: totalCommands, events: groups.length })}
            </span>
            <span className="spacer" />
            {findings.length > 0 ? (
              <span className="erd-warn-total has" title={t("agent.warn.total.hint")}>
                <TriangleAlert size={12} /> {t("agent.warn.total", { n: findings.length })}
              </span>
            ) : (
              <span className="erd-warn-total none">
                <CheckCircle2 size={12} /> {t("agent.warn.none")}
              </span>
            )}
          </div>
          {groups.map((g, i) => (
            <HookGroupPanel key={`${g.event}:${g.source}:${i}`} group={g} unknown={unknownEvents.has(g.event)} />
          ))}
        </div>
      )}
    </ScreenFrame>
  );
}

function HookGroupPanel({ group, unknown }: { group: HookGroup; unknown: boolean }) {
  return (
    <div className="panel" data-cc-event={group.event}>
      <div className="panel-header">
        <Webhook size={16} color="var(--orange)" />
        <span className="name mono">{group.event}</span>
        {group.source === "local" && (
          <span className="cc-source" title={t("agent.source.local.hint")}>
            {t("agent.source.local")}
          </span>
        )}
        <span className="spacer" />
        {unknown && (
          <span className="i18n-badge missing" title={t("agent.warn.hookUnknownEvent", { event: group.event })}>
            ⚠ {t("agent.warn.hookUnknownEvent.short")}
          </span>
        )}
      </div>
      {group.matchers.map((m, i) => (
        <div key={i} className="cc-matcher">
          <div className="cc-matcher-head">
            <span className="cc-matcher-label">{t("agent.hooks.matcher")}</span>
            {m.matcher ? (
              <span className="mono cc-matcher-pat">{m.matcher}</span>
            ) : (
              <span className="muted">{t("agent.hooks.allTools")}</span>
            )}
          </div>
          {m.commands.map((c, j) => (
            <CommandRow key={j} cmd={c} event={group.event} />
          ))}
        </div>
      ))}
    </div>
  );
}

function CommandRow({ cmd, event }: { cmd: HookCmd; event: string }) {
  const empty = !cmd.command.trim();
  return (
    <div className="cc-cmd">
      <Terminal size={13} className="cc-cmd-icon" />
      <span className="mono cc-cmd-text">{cmd.command || t("agent.hooks.emptyCommand")}</span>
      <span className="spacer" />
      {empty ? (
        <span className="i18n-badge missing" title={t("agent.warn.hookEmptyCommand", { event })}>
          ⚠ {t("agent.warn.hookEmptyCommand.short")}
        </span>
      ) : cmd.missing && cmd.script ? (
        <span className="i18n-badge broken" title={t("agent.warn.hookMissingScript", { script: cmd.script })}>
          <FileWarning size={12} /> {t("agent.warn.hookMissingScript.short")}
        </span>
      ) : null}
    </div>
  );
}
