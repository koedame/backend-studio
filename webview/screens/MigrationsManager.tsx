import { useState, useEffect, useMemo } from "react";
import { ArrowUpDown, AlertTriangle, Wand2, FileCode, Check } from "lucide-react";
import type { ScreenProps } from "../screens";
import type { Semantic } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice, StatusBadge, Field, SelectField } from "../ui";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";
import { analyzeSchema, type SchemaDiagnostics, type Diagnostic, type Dialect } from "../schema-lint";

const MIGRATION_TOOLS = ["dbmate", "rails", "prisma", "drizzle", "alembic", "supabase", "flyway", "golang-migrate"];

type MigrationState = "applied" | "pending" | "missing";
interface MigrationWarning {
  code: string;
  messageKey: string;
  vars: Record<string, string>;
}
interface MigrationItem {
  version: string;
  name: string;
  file?: string;
  state: MigrationState;
  warnings?: MigrationWarning[];
}
interface MigrationStatus {
  configured: boolean;
  initialized?: boolean;
  /** false when the active connection isn't reachable — applied status is then
   *  sample data, flagged so it isn't mistaken for this DB's real state. */
  live?: boolean;
  tool: string;
  dir: string;
  table: string;
  migrations: MigrationItem[];
  applied: number;
  pending: number;
}

const STATE_COLOR: Record<MigrationState, Semantic> = { applied: "green", pending: "orange", missing: "red" };

export function MigrationsManager({ screen, tabs, context, connection }: ScreenProps) {
  const state = useAsync(() => request<MigrationStatus>("migration.status", { connection }), [connection]);
  const [selected, setSelected] = useState<MigrationItem | null>(null);

  const status = state.status === "ready" ? state.data : null;
  const showList = !!status && status.configured && status.initialized !== false && status.migrations.length > 0;
  // Re-resolve the selection against the (possibly refreshed) list so the docked
  // detail panel closes if its migration is gone, and keyed by version+state.
  const selectedItem =
    showList && selected
      ? (status!.migrations.find((m) => m.version === selected.version && m.state === selected.state) ?? null)
      : null;
  const detail = selectedItem ? (
    <MigrationDetailPanel item={selectedItem} tool={status!.tool} onClose={() => setSelected(null)} />
  ) : undefined;

  return (
    <ScreenFrame screen={screen} tabs={tabs} context={context} detail={detail}>
      {state.status === "loading" && <Skeleton variant="cards" rows={3} />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && !state.data.configured && <MigrationSetup />}
      {state.status === "ready" && state.data.configured && state.data.initialized === false && (
        <Notice
          icon={ArrowUpDown}
          color="orange"
          title={t("migration.uninitialized.title")}
          message={t("migration.uninitialized.hint", { table: state.data.table })}
        />
      )}
      {state.status === "ready" &&
        state.data.configured &&
        state.data.initialized !== false &&
        state.data.migrations.length === 0 && (
          <Notice
            icon={ArrowUpDown}
            color="slate"
            title={t("migration.none.title")}
            message={t("migration.none.hint", { dir: state.data.dir })}
          />
        )}
      {state.status === "ready" && state.data.configured && <SchemaWarnings connection={connection} />}
      {showList && (
        <Migrations
          status={status!}
          connection={connection}
          selectedKey={selectedItem ? `${selectedItem.state}:${selectedItem.version}` : null}
          onSelect={setSelected}
        />
      )}
    </ScreenFrame>
  );
}

/** Resulting-schema warnings reconstructed from the migration SQL — shown WITHOUT
 *  a live database (the host replays the migrations into a schema model). Uses the
 *  exact same `analyzeSchema` the live ERD uses, so the warnings match. Hidden when
 *  the tool's migrations can't be reconstructed (non-SQL formats) or while loading;
 *  a fetch error is shown as one line, not swallowed. Keyed on the connection
 *  because the lint dialect follows the selected connection's engine. */
type ReconResponse = {
  available: boolean;
  schema?: Parameters<typeof analyzeSchema>[0] & { dialect?: Dialect };
};

function SchemaWarnings({ connection }: { connection?: string }) {
  const st = useAsync(() => request<ReconResponse>("migration.schema", { connection }), [connection]);
  const schema = st.status === "ready" && st.data.available ? st.data.schema : undefined;
  // The lint walks the whole reconstructed schema — memoized so parent re-renders
  // (e.g. selecting a migration row) don't re-run it for an unchanged schema.
  const rows = useMemo(() => {
    if (!schema) return null;
    const diags: SchemaDiagnostics = analyzeSchema(schema, schema.dialect ?? "postgres");
    const rows: Array<{ loc: string; d: Diagnostic }> = [];
    for (const [key, ds] of diags.columns) for (const d of ds) rows.push({ loc: key, d });
    for (const [key, ds] of diags.tables) for (const d of ds) rows.push({ loc: key, d });
    for (const [key, ds] of diags.indexes) for (const d of ds) rows.push({ loc: key.replace("::", " › "), d });
    return rows;
  }, [schema]);
  if (st.status === "error") {
    return (
      <div className="mig-schemawarn">
        <p className="mig-schemawarn-hint">{t("migration.schemaWarn.error", { error: st.error })}</p>
      </div>
    );
  }
  if (!rows) return null;
  const n = rows.length;
  return (
    <div className="mig-schemawarn" data-schemawarn={n}>
      <div className={`mig-schemawarn-head ${n > 0 ? "has" : "none"}`}>
        {n > 0 ? <AlertTriangle size={13} color="var(--warn)" /> : <Check size={13} color="var(--green)" />}
        <span>{n > 0 ? t("migration.schemaWarn.title", { n: String(n) }) : t("migration.schemaWarn.none")}</span>
      </div>
      <p className="mig-schemawarn-hint">{t("migration.schemaWarn.hint")}</p>
      {n > 0 && (
        <ul className="mig-schemawarn-list">
          {rows.map((r, i) => (
            <li key={i} title={t(r.d.messageKey, r.d.vars)}>
              <span className="mono mig-schemawarn-loc">{r.loc}</span>
              <span className="mig-schemawarn-msg">{t(`${r.d.messageKey}.short`, r.d.vars)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Shown when there's no `migrations` section in .backend.yml: configure it
 *  (tool / dir / table) right here, with a Detect button that scans the project
 *  for a conventional migration directory. On submit the host writes the section
 *  and the file watcher reloads. */
function MigrationSetup() {
  const [v, setV] = useState({ tool: "dbmate", dir: "db/migrations", table: "schema_migrations" });
  const set = (k: keyof typeof v) => (val: string) => setV((s) => ({ ...s, [k]: val }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const detect = async () => {
    setError("");
    try {
      const r = await request<{ found: { tool: string; dir: string; table: string } | null }>("migration.detect");
      if (r.found) setV(r.found);
      else setError(t("migration.detect.none"));
    } catch (e) {
      setError(String(e));
    }
  };

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      await request("tool.add", { type: "migration", migration: v });
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return (
    <div className="mig-setup">
      <div className="mig-setup-head">
        <ArrowUpDown size={24} color="var(--orange)" />
        <div>
          <h3>{t("migration.empty.title")}</h3>
          <p>{t("migration.setup.hint")}</p>
        </div>
      </div>
      <div className="add-form">
        <div className="add-mode">
          <span className="spacer" />
          <button type="button" className="add-detect" onClick={detect}>
            <Wand2 size={13} /> {t("tool.detect")}
          </button>
        </div>
        <SelectField
          label={t("migration.field.tool")}
          value={v.tool}
          onChange={set("tool")}
          options={MIGRATION_TOOLS}
        />
        <Field label={t("migration.field.dir")} value={v.dir} onChange={set("dir")} placeholder="db/migrations" />
        <Field
          label={t("migration.field.table")}
          value={v.table}
          onChange={set("table")}
          placeholder="schema_migrations"
        />
        {error && <div className="add-error">{error}</div>}
        <div className="add-actions">
          <button type="button" className="btn primary" disabled={busy || !v.dir.trim()} onClick={submit}>
            {t("migration.setup.submit")}
          </button>
        </div>
      </div>
    </div>
  );
}

function Migrations({
  status,
  connection,
  selectedKey,
  onSelect,
}: {
  status: MigrationStatus;
  connection?: string;
  selectedKey: string | null;
  onSelect: (m: MigrationItem) => void;
}) {
  const pending = status.migrations.filter((m) => m.state === "pending");
  // Applied (and any "missing" anomalies) shown newest-first below the pending list.
  const done = status.migrations.filter((m) => m.state !== "pending").reverse();
  const sample = status.live === false;
  // Clicking a migration opens the docked detail sidebar (full SQL + lint
  // messages). Selection is owned by MigrationsManager so the panel can dock in
  // the ScreenFrame; here we just render rows and report clicks.
  return (
    <div className="mig-main">
      <div className="mig-head">
        <span className="mig-tool">{status.tool}</span>
        {connection && (
          <span className="mig-conn">
            {connection}
            {sample && (
              <span className="mig-sample" title={t("migration.sample.hint", { connection })}>
                {t("migration.sample")}
              </span>
            )}
          </span>
        )}
        <span className="mig-summary">
          {t("migration.summary", { applied: status.applied, pending: status.pending })}
        </span>
      </div>

      <Section
        title={t("migration.section.pending")}
        items={pending}
        empty={t("migration.upToDate")}
        selectedKey={selectedKey}
        onSelect={onSelect}
      />
      <Section title={t("migration.section.applied")} items={done} selectedKey={selectedKey} onSelect={onSelect} />
    </div>
  );
}

function Section({
  title,
  items,
  empty,
  selectedKey,
  onSelect,
}: {
  title: string;
  items: MigrationItem[];
  empty?: string;
  selectedKey?: string | null;
  onSelect: (m: MigrationItem) => void;
}) {
  return (
    <section className="mig-section">
      <div className="mig-section-head">
        {title} <span className="mig-count">{items.length}</span>
      </div>
      {items.length === 0 && empty && <div className="mig-empty">{empty}</div>}
      {items.map((m) => {
        const warnings = m.warnings ?? [];
        const key = `${m.state}:${m.version}`;
        return (
          <div className="mig-item" key={key}>
            <button
              type="button"
              className={`mig-row${selectedKey === key ? " selected" : ""}`}
              data-mig={m.version}
              aria-current={selectedKey === key || undefined}
              onClick={() => onSelect(m)}
            >
              <span className="mig-version mono">{m.version}</span>
              <span className="mig-name">{m.name}</span>
              {warnings.length > 0 && (
                <span className="mig-warn-mark" title={warnings.map((w) => t(w.messageKey, w.vars)).join("\n\n")}>
                  <AlertTriangle size={13} color="var(--warn)" />
                </span>
              )}
              <StatusBadge color={STATE_COLOR[m.state]} label={t(`migration.state.${m.state}`)} />
            </button>
            {warnings.map((w) => (
              <div className="mig-warn" key={w.code} title={t(w.messageKey, w.vars)}>
                <AlertTriangle size={10} />
                <span>{t(`${w.messageKey}.short`, w.vars)}</span>
              </div>
            ))}
          </div>
        );
      })}
    </section>
  );
}

interface MigrationFileSql {
  file: string;
  found: boolean;
  marked: boolean;
  up: string;
  down: string;
}

/** Side panel for the clicked migration: full lint messages plus the file's SQL
 *  split into up (apply) and down (rollback). The SQL is fetched on demand so the
 *  status list stays light; a "missing" migration has no file to read. */
function MigrationDetailPanel({ item, tool, onClose }: { item: MigrationItem; tool: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const file = item.file;
  const sql = useAsync(
    () => (file ? request<MigrationFileSql>("migration.file", { file }) : Promise.resolve(null)),
    [file],
  );
  const warnings = item.warnings ?? [];

  return (
    <aside className="mig-detail">
      <div className="mig-detail-head">
        <FileCode size={14} color="var(--purple)" />
        <span className="mono mig-detail-version">{item.version}</span>
        <span className="mig-detail-name">{item.name}</span>
        <StatusBadge color={STATE_COLOR[item.state]} label={t(`migration.state.${item.state}`)} />
        <button type="button" className="mig-detail-close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>
      <div className="mig-detail-body">
        <div className="mig-detail-file mono">{file ? `${tool} · ${file}` : tool}</div>
        {warnings.length > 0 && (
          <div className="mig-detail-warns">
            {warnings.map((w) => (
              <div className="mig-detail-warn" key={w.code}>
                <AlertTriangle size={11} color="var(--warn)" />
                <span>{t(w.messageKey, w.vars)}</span>
              </div>
            ))}
          </div>
        )}
        {!file && <div className="mig-detail-missing">{t("migration.detail.missing")}</div>}
        {file && sql.status === "loading" && <Skeleton variant="rows" rows={4} />}
        {file && sql.status === "error" && <ErrorState message={sql.error} />}
        {file && sql.status === "ready" && sql.data && !sql.data.found && (
          <div className="mig-detail-missing">{t("migration.detail.missing")}</div>
        )}
        {file && sql.status === "ready" && sql.data?.found && <SqlSections data={sql.data} />}
      </div>
    </aside>
  );
}

function SqlSections({ data }: { data: MigrationFileSql }) {
  if (!data.marked) {
    return (
      <div className="mig-detail-sql">
        <div className="mig-detail-sql-head">{t("migration.detail.sql")}</div>
        <pre className="mig-sql mono">{data.up}</pre>
      </div>
    );
  }
  return (
    <>
      <div className="mig-detail-sql">
        <div className="mig-detail-sql-head up">{t("migration.detail.up")}</div>
        <pre className="mig-sql mono">{data.up || "—"}</pre>
      </div>
      <div className="mig-detail-sql">
        <div className="mig-detail-sql-head down">{t("migration.detail.down")}</div>
        {data.down ? (
          <pre className="mig-sql mono">{data.down}</pre>
        ) : (
          <div className="mig-detail-nodown">
            <AlertTriangle size={11} color="var(--warn)" /> {t("migration.detail.noDown")}
          </div>
        )}
      </div>
    </>
  );
}
