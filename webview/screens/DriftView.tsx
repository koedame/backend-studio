import { GitCompare, CircleCheck, Database, TriangleAlert } from "lucide-react";
import type { ScreenProps, Semantic } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice } from "../ui";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";

type DriftKind =
  | "missing-table"
  | "extra-table"
  | "missing-column"
  | "extra-column"
  | "type-mismatch"
  | "nullable-mismatch";
interface Drift {
  kind: DriftKind;
  table: string;
  column?: string;
  declared?: string;
  actual?: string;
}
interface DriftResult {
  supported: boolean;
  live?: boolean;
  tool?: string;
  connection?: string;
  declaredTables?: number;
  drifts?: Drift[];
}

const KIND_COLOR: Record<DriftKind, Semantic> = {
  "missing-table": "red",
  "missing-column": "red",
  "extra-table": "orange",
  "extra-column": "orange",
  "type-mismatch": "orange",
  "nullable-mismatch": "orange",
};

export function DriftView({ screen, tabs, connection, context }: ScreenProps) {
  const state = useAsync(() => request<DriftResult>("schema.drift", { connection }), [connection]);

  return (
    <ScreenFrame screen={screen} tabs={tabs} context={context}>
      {state.status === "loading" && <Skeleton variant="cards" rows={3} />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && <DriftBody data={state.data} />}
    </ScreenFrame>
  );
}

function DriftBody({ data }: { data: DriftResult }) {
  // No recognized schema-as-code source → explain how to enable.
  if (!data.supported) {
    return (
      <Notice
        icon={GitCompare}
        color="slate"
        title={t("drift.unsupported.title")}
        message={t("drift.unsupported.hint")}
      />
    );
  }
  // Not a live connection → don't compare against demo data and report fake drift.
  if (!data.live) {
    return <Notice icon={Database} color="teal" title={t("drift.notlive.title")} message={t("drift.notlive.hint")} />;
  }
  const drifts = data.drifts ?? [];
  if (drifts.length === 0) {
    return (
      <Notice
        icon={CircleCheck}
        color="green"
        title={t("drift.insync.title")}
        message={t("drift.insync.hint", { n: data.declaredTables ?? 0 })}
      />
    );
  }

  const tableDrifts = drifts.filter((d) => d.kind === "missing-table" || d.kind === "extra-table");
  const columnDrifts = drifts.filter((d) => !!d.column);
  // Group column drifts by table, preserving order.
  const byTable: { table: string; items: Drift[] }[] = [];
  const idx = new Map<string, number>();
  for (const d of columnDrifts) {
    let i = idx.get(d.table);
    if (i === undefined) {
      i = byTable.length;
      idx.set(d.table, i);
      byTable.push({ table: d.table, items: [] });
    }
    byTable[i].items.push(d);
  }

  return (
    <div className="drift-main">
      <div className="drift-head">
        <GitCompare size={15} color="var(--orange)" />
        <span className="drift-summary">{t("drift.summary", { n: drifts.length })}</span>
        {data.tool && <span className="drift-tool">{t("drift.declaredBy", { tool: data.tool })}</span>}
      </div>

      {tableDrifts.length > 0 && (
        <div className="panel drift-group">
          <div className="panel-header">
            <span className="name">{t("drift.tables")}</span>
          </div>
          <div className="drift-rows">
            {tableDrifts.map((d) => (
              <div className="drift-row" key={`${d.kind}-${d.table}`}>
                <KindBadge kind={d.kind} />
                <span className="drift-target mono">{d.table}</span>
                <span className="drift-desc">{t(`drift.kind.${d.kind}`)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {byTable.map((g) => (
        <div className="panel drift-group" key={g.table}>
          <div className="panel-header">
            <span className="name mono">{g.table}</span>
            <span className="muted" style={{ fontSize: 11 }}>
              {t("drift.count", { n: g.items.length })}
            </span>
          </div>
          <div className="drift-rows">
            {g.items.map((d) => (
              <div className="drift-row" key={`${d.kind}-${d.column}`}>
                <KindBadge kind={d.kind} />
                <span className="drift-target mono">{d.column}</span>
                <span className="drift-desc">{t(`drift.kind.${d.kind}`)}</span>
                {(d.declared || d.actual) && (
                  <span className="drift-diff">
                    <span className="drift-declared mono">{d.declared}</span>
                    <span className="drift-arrow">→</span>
                    <span className="drift-actual mono">{d.actual}</span>
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function KindBadge({ kind }: { kind: DriftKind }) {
  const color = KIND_COLOR[kind];
  return (
    <span className={`drift-badge drift-badge-${color}`} title={t(`drift.kind.${kind}`)}>
      {kind === "missing-table" || kind === "missing-column" ? <TriangleAlert size={10} /> : null}
      {t(`drift.kind.${kind}.short`)}
    </span>
  );
}
