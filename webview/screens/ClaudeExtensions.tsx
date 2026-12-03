import { useMemo } from "react";
import { Sparkles, SquareSlash, Bot, TriangleAlert, CheckCircle2, Wrench, Cpu } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ScreenProps } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice } from "../ui";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";
import { lintExtensions, type ClaudeConfig, type Extension, type ExtensionType, type Finding } from "../claude-lint";

const TYPE_META: Record<ExtensionType, { icon: LucideIcon; color: string; titleKey: string }> = {
  skill: { icon: Sparkles, color: "var(--purple)", titleKey: "agent.ext.skills" },
  command: { icon: SquareSlash, color: "var(--green)", titleKey: "agent.ext.commands" },
  subagent: { icon: Bot, color: "var(--orange)", titleKey: "agent.ext.subagents" },
};
const ORDER: ExtensionType[] = ["skill", "command", "subagent"];

/** The agent config area's Extensions tab: skills, slash commands, and subagents
 *  the project defines, grouped by type. Each is something that extends Claude's
 *  behavior but is otherwise scattered across .claude/ files. Mechanical checks:
 *  a missing description (Claude can't decide when to use it), a skill whose
 *  name ≠ its directory, a duplicate name that shadows another. Read-only. */
export function ClaudeExtensions({ screen, tabs, context }: ScreenProps) {
  const state = useAsync(() => request<ClaudeConfig>("agent.config"), []);
  const config = state.status === "ready" ? state.data : null;
  const exts = config?.extensions ?? [];
  const findings = useMemo(() => lintExtensions(exts), [exts]);
  const byType = useMemo(() => {
    const m = new Map<ExtensionType, Extension[]>();
    for (const e of exts) (m.get(e.type) ?? m.set(e.type, []).get(e.type)!).push(e);
    return m;
  }, [exts]);

  return (
    <ScreenFrame screen={screen} tabs={tabs} context={context}>
      {state.status === "loading" && <Skeleton variant="cards" rows={3} />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && exts.length === 0 && (
        <Notice icon={Sparkles} color="purple" title={t("agent.ext.empty.title")} message={t("agent.ext.empty.hint")} />
      )}
      {state.status === "ready" && exts.length > 0 && (
        <div className="cc-main">
          <div className="list-toolbar">
            <span className="list-toolbar-count">{t("agent.ext.summary", { n: exts.length })}</span>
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
          {ORDER.filter((tp) => (byType.get(tp)?.length ?? 0) > 0).map((tp) => (
            <ExtGroup key={tp} type={tp} items={byType.get(tp)!} findings={findings} />
          ))}
        </div>
      )}
    </ScreenFrame>
  );
}

function ExtGroup({ type, items, findings }: { type: ExtensionType; items: Extension[]; findings: Finding[] }) {
  const meta = TYPE_META[type];
  const Icon = meta.icon;
  return (
    <div className="panel" data-cc-exttype={type}>
      <div className="panel-header">
        <Icon size={16} color={meta.color} />
        <span className="name">{t(meta.titleKey)}</span>
        <span className="muted" style={{ fontSize: 11 }}>
          {t("agent.ext.count", { n: items.length })}
        </span>
      </div>
      {items.map((e) => (
        <ExtRow key={`${e.type}:${e.path}`} ext={e} findings={findings.filter((f) => f.target === e.name)} />
      ))}
    </div>
  );
}

function ExtRow({ ext, findings }: { ext: Extension; findings: Finding[] }) {
  return (
    <div className="cc-ext" data-cc-ext={ext.name}>
      <div className="cc-ext-line">
        <span className="mono cc-ext-name">{ext.name}</span>
        {ext.source === "local" && <span className="cc-source">{t("agent.source.local")}</span>}
        {ext.model && (
          <span className="cc-tag">
            <Cpu size={10} /> {ext.model}
          </span>
        )}
        {ext.tools.length > 0 && (
          <span className="cc-tag" title={ext.tools.join(", ")}>
            <Wrench size={10} /> {t("agent.ext.tools", { n: ext.tools.length })}
          </span>
        )}
        {ext.argumentHint && <span className="cc-tag mono">{ext.argumentHint}</span>}
        <span className="spacer" />
        {findings.map((f, i) => (
          <span key={i} className="i18n-badge missing" title={t(`agent.warn.${f.code}`, f.vars)}>
            ⚠ {t(`agent.warn.${f.code}.short`)}
          </span>
        ))}
      </div>
      {ext.description ? (
        <div className="cc-ext-desc">{ext.description}</div>
      ) : (
        <div className="cc-ext-desc muted">{t("agent.ext.noDescription")}</div>
      )}
      <div className="cc-ext-path mono muted">{ext.path}</div>
    </div>
  );
}
