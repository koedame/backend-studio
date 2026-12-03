import { useState } from "react";
import { Search, SlidersHorizontal } from "lucide-react";
import type { ScreenProps } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice } from "../ui";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";
import { filterSettings, groupSettings, filterExtensions, type DbSetting, type DbExtension } from "../db-settings";

/** The Database area's "Settings" tab: every server configuration parameter for
 *  the active connection (pg_settings), grouped by category and searchable,
 *  plus the database's installed extensions (per-database objects, so they
 *  belong here with the server configuration, not on the Connection tab). */
export function DbSettings({ screen, tabs, context, connection }: ScreenProps) {
  const state = useAsync(
    () => request<{ settings: DbSetting[]; extensions?: DbExtension[] }>("db.settings", { connection }),
    [connection],
  );
  const [query, setQuery] = useState("");

  return (
    <ScreenFrame screen={screen} tabs={tabs} context={context}>
      {state.status === "loading" && <Skeleton variant="cards" rows={4} />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" &&
        (state.data.settings.length === 0 ? (
          <Notice
            icon={SlidersHorizontal}
            color="slate"
            title={t("dbsettings.empty")}
            message={t("dbsettings.empty.hint")}
          />
        ) : (
          <SettingsList
            settings={state.data.settings}
            extensions={state.data.extensions ?? []}
            query={query}
            onQuery={setQuery}
          />
        ))}
    </ScreenFrame>
  );
}

function SettingsList({
  settings,
  extensions,
  query,
  onQuery,
}: {
  settings: DbSetting[];
  extensions: DbExtension[];
  query: string;
  onQuery: (q: string) => void;
}) {
  const matched = filterSettings(settings, query);
  const matchedExt = filterExtensions(extensions, query);
  const groups = groupSettings(matched, t("dbsettings.other"));
  // The search filters this list, so it sits with the list (pinned at its top),
  // next to the result count — not detached in the area top bar.
  return (
    <>
      <div className="list-toolbar">
        <div className="search">
          <Search size={14} />
          <input placeholder={t("dbsettings.search")} value={query} onChange={(e) => onQuery(e.target.value)} />
        </div>
        <span className="list-toolbar-count">
          {t("dbsettings.count", { n: matched.length, total: settings.length })}
        </span>
      </div>
      {matched.length === 0 && matchedExt.length === 0 ? (
        <Notice
          icon={Search}
          color="slate"
          title={t("dbsettings.noMatch")}
          message={t("dbsettings.noMatch.hint", { query })}
        />
      ) : (
        <div className="db-settings">
          {(matchedExt.length > 0 || query.trim() === "") && (
            <div className="db-settings-group" data-db-extensions>
              <div className="db-settings-cat">{t("dbsettings.ext.title", { n: matchedExt.length })}</div>
              {matchedExt.length === 0 ? (
                <div className="db-setting">
                  <span className="muted">{t("dbsettings.ext.empty")}</span>
                </div>
              ) : (
                matchedExt.map((e) => (
                  <div className="db-setting" key={e.name} title={e.description || undefined}>
                    <span className="db-setting-name mono">{e.name}</span>
                    <span className="db-setting-val mono">{e.version}</span>
                    <span className="db-setting-desc muted">{e.description}</span>
                  </div>
                ))
              )}
            </div>
          )}
          {groups.map((g) => (
            <div className="db-settings-group" key={g.category}>
              <div className="db-settings-cat">{g.category}</div>
              {g.items.map((s) => (
                <Param key={s.name} s={s} />
              ))}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function Param({ s }: { s: DbSetting }) {
  return (
    <div className="db-setting" title={s.description || undefined}>
      <span className="db-setting-name mono">{s.name}</span>
      <span className="db-setting-val mono">
        {s.value || "—"}
        {s.unit && <span className="db-setting-unit"> {s.unit}</span>}
      </span>
      <span className="db-setting-desc muted">{s.description}</span>
    </div>
  );
}
