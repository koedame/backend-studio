import { useState } from "react";
import { ScrollText, RefreshCw } from "lucide-react";
import type { ScreenProps } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice } from "../ui";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";
import { formatTimestamp } from "../datetime";

/** One statement Backend Studio ran (mirrors the host's SqlLogEntry). */
interface SqlLogEntry {
  at: string;
  connection: string;
  sql: string;
  params: string[];
  ms: number;
  rows: number;
  error?: string;
}

/** SQL Log tab: every statement Backend Studio ran against the active
 *  connection (data pages, schema introspection, settings…), newest first.
 *  Read-only console view — the full SQL is shown, never truncated. */
export function SqlLogView({ screen, tabs, context, connection }: ScreenProps) {
  const [nonce, setNonce] = useState(0);
  const state = useAsync(() => request<{ entries: SqlLogEntry[] }>("db.sqlLog", { connection }), [connection, nonce], {
    keepPreviousData: true,
  });

  return (
    <ScreenFrame screen={screen} tabs={tabs} context={context}>
      {state.status === "loading" && <Skeleton variant="cards" />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && (
        <>
          <div className="list-toolbar">
            <span className="muted" style={{ fontSize: 12 }}>
              {t("sqllog.hint")}
            </span>
            <span className="list-toolbar-count">{t("sqllog.count", { n: state.data.entries.length })}</span>
            <button
              type="button"
              className="icon-btn"
              title={t("sqllog.refresh")}
              onClick={() => setNonce((n) => n + 1)}
              data-sqllog-refresh
            >
              <RefreshCw size={13} />
            </button>
          </div>
          {state.data.entries.length === 0 ? (
            <Notice icon={ScrollText} color="slate" title={t("sqllog.empty.title")} message={t("sqllog.empty.hint")} />
          ) : (
            state.data.entries.map((e, i) => <Entry key={`${e.at}-${i}`} entry={e} />)
          )}
        </>
      )}
    </ScreenFrame>
  );
}

function Entry({ entry }: { entry: SqlLogEntry }) {
  return (
    <div className={entry.error ? "sqllog-entry has-error" : "sqllog-entry"} data-sqllog-entry>
      <div className="sqllog-head">
        <span className="mono">{formatTimestamp(new Date(entry.at))}</span>
        <span className="sqllog-meta">{t("sqllog.ms", { n: entry.ms })}</span>
        {!entry.error && <span className="sqllog-meta">{t("sqllog.rows", { n: entry.rows })}</span>}
        {entry.error && <span className="sqllog-error-badge">{t("sqllog.error")}</span>}
      </div>
      <pre className="sqllog-sql">{entry.sql}</pre>
      {entry.params.length > 0 && (
        <div className="sqllog-params mono">{entry.params.map((p, i) => `$${i + 1} = ${p}`).join("  ·  ")}</div>
      )}
      {entry.error && <div className="sqllog-error">{entry.error}</div>}
    </div>
  );
}
