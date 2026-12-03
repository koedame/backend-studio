import { useMemo, useState } from "react";
import { Settings as SettingsIcon, FileText, Eye, EyeOff } from "lucide-react";
import type { ScreenProps } from "../screens";
import { ScreenFrame, SearchBox, Skeleton, ErrorState, Notice } from "../ui";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";
import { lintPublicEnv, FRAMEWORK_LABEL, type ClientPrefix, type PublicEnvWarning } from "../env-lint";

interface EnvVar {
  key: string;
  value: string;
  secret: boolean;
}
interface EnvFileGroup {
  path: string;
  vars: EnvVar[];
}

export function EnvManager({ screen, tabs, context }: ScreenProps) {
  const state = useAsync(() => request<{ files: EnvFileGroup[]; clientPrefixes?: ClientPrefix[] }>("env.list"), []);
  const groups = state.status === "ready" ? state.data.files : [];
  const prefixes = state.status === "ready" ? (state.data.clientPrefixes ?? []) : [];
  const total = groups.reduce((n, g) => n + g.vars.length, 0);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  // Filter by key or value; a file with no remaining matches drops out.
  const filtered = q
    ? groups
        .map((g) => ({
          ...g,
          vars: g.vars.filter((v) => v.key.toLowerCase().includes(q) || v.value.toLowerCase().includes(q)),
        }))
        .filter((g) => g.vars.length > 0)
    : groups;
  const shown = filtered.reduce((n, g) => n + g.vars.length, 0);

  // Client-exposure lint: vars whose framework prefix inlines them into the
  // client bundle, but whose name/value looks like a server secret. Computed per
  // file so the warning sits on the exact row.
  const warningsByFile = useMemo(() => {
    const map = new Map<string, Map<string, PublicEnvWarning>>();
    for (const g of groups) {
      const ws = lintPublicEnv(g.vars, prefixes);
      if (ws.length) map.set(g.path, new Map(ws.map((w) => [w.key, w])));
    }
    return map;
  }, [groups, prefixes]);

  return (
    <ScreenFrame screen={screen} tabs={tabs} context={context}>
      {state.status === "loading" && <Skeleton variant="cards" rows={4} />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && total === 0 && (
        <Notice icon={SettingsIcon} color="slate" title={t("env.empty.title")} message={t("env.empty.hint")} />
      )}
      {state.status === "ready" && total > 0 && (
        <div className="list-toolbar">
          <SearchBox placeholder={t("env.search")} value={query} onChange={setQuery} />
          <span className="list-toolbar-count">{t("env.count", { n: shown, total })}</span>
        </div>
      )}
      {state.status === "ready" && total > 0 && filtered.length === 0 && (
        <Notice icon={SettingsIcon} color="slate" title={t("env.noMatch")} message={t("env.noMatch.hint", { query })} />
      )}
      {state.status === "ready" &&
        filtered.map((group) => (
          <div className="panel" key={group.path}>
            <div className="panel-header">
              <FileText size={16} color="var(--teal)" />
              <span className="name mono">{group.path}</span>
              <span className="spacer" />
              <span className="muted" style={{ fontSize: 11 }}>
                {t("env.varCount", { n: group.vars.length })}
              </span>
            </div>
            {group.vars.length === 0 ? (
              <div style={{ padding: 16 }} className="muted">
                {t("env.file.empty")}
              </div>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>{t("env.col.key")}</th>
                    <th>{t("env.col.value")}</th>
                  </tr>
                </thead>
                <tbody>
                  {group.vars.map((v) => (
                    <EnvRow key={v.key} item={v} warning={warningsByFile.get(group.path)?.get(v.key)} />
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ))}
    </ScreenFrame>
  );
}

function EnvRow({ item, warning }: { item: EnvVar; warning?: PublicEnvWarning }) {
  const [shown, setShown] = useState(false);
  const masked = item.secret && !shown;
  return (
    <tr>
      <td className="mono">
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          {item.key}
          {warning && (
            <span
              className="env-public-warn"
              data-env-warn={item.key}
              title={t(`env.warn.publicSecret.${warning.reason}`, {
                key: warning.key,
                prefix: warning.prefix,
                framework: FRAMEWORK_LABEL[warning.framework] ?? warning.framework,
              })}
            >
              ⚠ {t("env.warn.publicSecret.short")}
            </span>
          )}
        </span>
      </td>
      <td className="mono muted">
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          {masked ? "••••••••" : item.value || "—"}
          {item.secret && (
            <button
              type="button"
              className="icon-btn"
              title={shown ? t("env.hide") : t("env.reveal")}
              onClick={() => setShown((s) => !s)}
            >
              {shown ? <EyeOff size={12} /> : <Eye size={12} />}
            </button>
          )}
        </span>
      </td>
    </tr>
  );
}
