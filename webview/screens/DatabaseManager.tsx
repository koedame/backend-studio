import { useEffect, useRef, useState } from "react";
import { Table2, Database as DbIcon, ListFilter, X, ChevronLeft, ChevronRight } from "lucide-react";
import type { ScreenProps } from "../screens";
import { ScreenFrame, ScreenStack, ListFooter, SearchBox, Skeleton, ErrorState, Notice } from "../ui";
import { request } from "../bridge";
import { useAsync, type AsyncState } from "../useAsync";
import { t } from "../i18n";
import { formatRowCount } from "../table-counts";
import { formatTimestamp } from "../datetime";

interface TableData {
  columns: string[];
  rows: Array<Record<string, unknown>>;
  hasMore: boolean;
}

// Must match the host's ROWS_PAGE_SIZES allowlist (the host slices; the
// webview uses the value for the displayed row range and the limit select).
const PAGE_SIZES = [50, 100, 200, 500];
const DEFAULT_PAGE_SIZE = 100;

/** Header-click sort state: one column, cycling desc → asc → off. */
interface SortState {
  column: string;
  dir: "asc" | "desc";
}

// TablePlus-style filter rows: column / operator / value, ANDed. Operator ids
// match the host's allowlist (src/row-filter.ts); labels come from i18n.
const FILTER_OPS = [
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "contains",
  "ncontains",
  "begins",
  "ends",
  "isnull",
  "notnull",
] as const;
type FilterOp = (typeof FILTER_OPS)[number];
const NO_VALUE_OPS: ReadonlySet<string> = new Set(["isnull", "notnull"]);

interface FilterDraft {
  column: string;
  op: FilterOp;
  value: string;
}

const complete = (f: FilterDraft): boolean => f.column !== "" && (NO_VALUE_OPS.has(f.op) || f.value !== "");

export function DatabaseManager({ screen, tabs, context, connection }: ScreenProps) {
  const [picked, setPicked] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [limit, setLimit] = useState(DEFAULT_PAGE_SIZE);
  const [sort, setSort] = useState<SortState | null>(null);
  const [drafts, setDrafts] = useState<FilterDraft[]>([]);
  const [applied, setApplied] = useState<FilterDraft[]>([]);

  const tablesState = useAsync(() => request<{ tables: string[] }>("db.tables", { connection }), [connection]);
  const tables = tablesState.status === "ready" ? tablesState.data.tables : [];
  const active = picked && tables.includes(picked) ? picked : (tables[0] ?? null);

  // Filters, sort and page are per-table state — switching tables starts clean
  // (the page size is a user preference and survives the switch).
  // biome-ignore lint/correctness/useExhaustiveDependencies: active/connection are reset triggers, not captures
  useEffect(() => {
    setPage(0);
    setSort(null);
    setDrafts([]);
    setApplied([]);
  }, [active, connection]);

  // Estimated row counts overlaid onto the list — fetched separately so the table
  // names render immediately and the (cheap, stats-based) counts fill in after.
  const countsState = useAsync(
    () => request<{ counts: Record<string, number> }>("db.tableCounts", { connection }),
    [connection],
  );
  const counts = countsState.status === "ready" ? countsState.data.counts : {};

  const rowsState = useAsync<TableData | null>(
    () =>
      active
        ? request<TableData>("db.rows", {
            table: active,
            connection,
            page,
            limit,
            filters: applied,
            sort: sort ?? undefined,
          })
        : Promise.resolve(null),
    [active, connection, page, limit, applied, sort],
    { keepPreviousData: true }, // page/filter/sort changes update in place instead of flashing the skeleton
  );

  // Last known columns for the active table, so the filter selects stay usable
  // while a (possibly failing) filtered query is in flight. Only settled (not
  // refreshing) data is recorded — refreshing data may belong to the previous
  // table after a switch.
  const colsRef = useRef<{ table: string; cols: string[] }>({ table: "", cols: [] });
  if (rowsState.status === "ready" && rowsState.data && active && !rowsState.refreshing) {
    colsRef.current = { table: active, cols: rowsState.data.columns };
  }
  const columns = colsRef.current.table === active ? colsRef.current.cols : [];

  // keepPreviousData keeps in-place refreshes (paging, filters) from flashing,
  // but right after a table switch the held data is the *previous* table's —
  // show the skeleton then instead of mislabeled rows.
  const effState: AsyncState<TableData | null> =
    rowsState.status === "ready" && rowsState.refreshing && colsRef.current.table !== active
      ? { status: "loading" }
      : rowsState;

  const apply = () => {
    setPage(0);
    setApplied(drafts.filter(complete));
  };

  // Deleting a filter row is an explicit action: re-apply immediately so the
  // grid drops that filter (removing the last row returns to the unfiltered
  // view — there is no Apply press left to do it otherwise).
  const removeFilter = (i: number) => {
    const next = drafts.filter((_, j) => j !== i);
    setDrafts(next);
    setPage(0);
    setApplied(next.filter(complete));
  };

  // Header click cycles the sort on that column: desc → asc → off.
  const cycleSort = (column: string) => {
    setPage(0);
    setSort((s) => (s?.column !== column ? { column, dir: "desc" } : s.dir === "desc" ? { column, dir: "asc" } : null));
  };

  return (
    <ScreenFrame
      screen={screen}
      tabs={tabs}
      context={context}
      sidebar={
        <Sidebar tables={tables} counts={counts} active={active} onPick={setPicked} query={query} onQuery={setQuery} />
      }
    >
      {tablesState.status === "loading" && <Skeleton />}
      {tablesState.status === "error" && <ErrorState message={tablesState.error} />}
      {tablesState.status === "ready" && tables.length === 0 && (
        <Notice icon={DbIcon} color="slate" title={t("db.empty.title")} message={t("db.empty.hint")} />
      )}
      {tablesState.status === "ready" && active && (
        <ScreenStack className="data-stack">
          <div className="panel db-data-panel">
            <div className="panel-header">
              <Table2 size={16} color="var(--blue)" />
              <span className="name mono">{active}</span>
              {applied.length > 0 && (
                <span className="filter-active-chip" data-filter-active>
                  {t("db.filter.active", { n: applied.length })}
                </span>
              )}
            </div>
            <FilterBar
              drafts={drafts}
              columns={columns}
              appliedCount={applied.length}
              onChange={setDrafts}
              onDelete={removeFilter}
              onApply={apply}
            />
            <RowsView state={effState} filtered={applied.length > 0} sort={sort} onSort={cycleSort} />
          </div>
          <DataFooter
            state={effState}
            page={page}
            limit={limit}
            estimate={active in counts ? counts[active] : undefined}
            filtered={applied.length > 0}
            onPage={setPage}
            onLimit={(n) => {
              setLimit(n);
              setPage(0);
            }}
          />
        </ScreenStack>
      )}
    </ScreenFrame>
  );
}

/** The filter editor above the grid. Collapsed to a single "Add filter" button
 *  until a row exists; Apply re-queries (filters are not applied per keystroke). */
function FilterBar({
  drafts,
  columns,
  appliedCount,
  onChange,
  onDelete,
  onApply,
}: {
  drafts: FilterDraft[];
  columns: string[];
  appliedCount: number;
  onChange: (next: FilterDraft[]) => void;
  onDelete: (i: number) => void;
  onApply: () => void;
}) {
  const update = (i: number, patch: Partial<FilterDraft>) =>
    onChange(drafts.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  const add = () => onChange([...drafts, { column: columns[0] ?? "", op: "eq", value: "" }]);

  return (
    <div className="filter-bar">
      <div className="filter-bar-head">
        <button type="button" className="btn" onClick={add} data-filter-add>
          <ListFilter size={13} />
          {t("db.filter.add")}
        </button>
        {(drafts.length > 0 || appliedCount > 0) && (
          // Applying with no complete drafts clears the filters, so the button
          // stays usable while anything is applied (e.g. after blanking a value).
          <button
            type="button"
            className="btn primary"
            onClick={onApply}
            disabled={!drafts.some(complete) && appliedCount === 0}
            data-filter-apply
          >
            {t("db.filter.apply")}
          </button>
        )}
      </div>
      {drafts.map((d, i) => (
        <div className="filter-row" key={i}>
          <select value={d.column} onChange={(e) => update(i, { column: e.target.value })} data-filter-col={i}>
            {columns.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <select value={d.op} onChange={(e) => update(i, { op: e.target.value as FilterOp })} data-filter-op={i}>
            {FILTER_OPS.map((op) => (
              <option key={op} value={op}>
                {t(`db.filter.op.${op}`)}
              </option>
            ))}
          </select>
          {!NO_VALUE_OPS.has(d.op) && (
            <input
              value={d.value}
              placeholder={t("db.filter.value")}
              onChange={(e) => update(i, { value: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter") onApply();
              }}
              data-filter-val={i}
            />
          )}
          <button
            type="button"
            className="icon-btn"
            title={t("db.filter.remove")}
            onClick={() => onDelete(i)}
            data-filter-del={i}
          >
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

function RowsView({
  state,
  filtered,
  sort,
  onSort,
}: {
  state: AsyncState<TableData | null>;
  filtered: boolean;
  sort: SortState | null;
  onSort: (column: string) => void;
}) {
  if (state.status === "loading")
    return (
      <div style={{ padding: 16 }}>
        <Skeleton />
      </div>
    );
  if (state.status === "error") return <ErrorState message={state.error} />;
  if (!state.data || state.data.rows.length === 0) {
    return (
      <div style={{ padding: 32 }} className="muted">
        {filtered ? t("db.rows.noMatch") : t("db.rows.empty")}
      </div>
    );
  }
  const { columns, rows } = state.data;
  return (
    <div className={state.refreshing ? "rows-scroll rows-refreshing" : "rows-scroll"}>
      <table className="data-grid">
        <thead>
          <tr>
            {columns.map((c) => (
              <th
                key={c}
                className={sort?.column === c ? "th-sort sorted" : "th-sort"}
                title={t("db.sort.cycle")}
                onClick={() => onSort(c)}
                data-sort-col={c}
              >
                {c}
                {sort?.column === c && <span className="sort-mark">{sort.dir === "desc" ? "▼" : "▲"}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {/* A long value is capped + ellipsized (so one giant cell can't push the
                  rest off-screen); the full text stays reachable via the title tooltip. */}
              {columns.map((c) => {
                const v = cell(row[c]);
                return (
                  <td key={c} className="muted" title={v}>
                    {v}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Always-visible paging footer pinned to the bottom of the content area:
 *  row count, page position, page-size select, go-to-page, prev/next. */
function DataFooter({
  state,
  page,
  limit,
  estimate,
  filtered,
  onPage,
  onLimit,
}: {
  state: AsyncState<TableData | null>;
  page: number;
  limit: number;
  estimate: number | undefined;
  filtered: boolean;
  onPage: (p: number) => void;
  onLimit: (n: number) => void;
}) {
  const [goto, setGoto] = useState("");
  if (state.status !== "ready" || !state.data) return null;
  const { rows, hasMore } = state.data;
  const from = page * limit + 1;
  const to = page * limit + rows.length;

  // Row count, without ever running COUNT(*): exact once the last page has
  // been reached; the planner estimate while unfiltered; otherwise an honest
  // lower bound ("N+") — a filtered count would need a real scan.
  const count = !hasMore ? (
    <span className="pager-count" data-row-count>
      {t("db.page.total", { n: to })}
    </span>
  ) : !filtered && estimate !== undefined && estimate >= 0 ? (
    <span className="pager-count" title={t("db.count.estimate")} data-row-count>
      {t("db.page.estTotal", { n: formatRowCount(estimate) })}
    </span>
  ) : (
    <span className="pager-count" data-row-count>
      {t("db.page.atLeast", { n: to })}
    </span>
  );

  const jump = () => {
    const n = Math.floor(Number(goto));
    if (Number.isFinite(n) && n >= 1) {
      onPage(n - 1);
      setGoto("");
    }
  };

  return (
    <ListFooter>
      {count}
      <span className="pager-label">{t("db.page.label", { n: page + 1 })}</span>
      {rows.length > 0 && <span className="pager-range">{t("db.page.range", { from, to })}</span>}
      <span className="pager-spacer" />
      <label className="pager-limit">
        {t("db.page.limit")}
        <select value={limit} onChange={(e) => onLimit(Number(e.target.value))} data-page-limit>
          {PAGE_SIZES.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <span className="pager-goto">
        <input
          type="number"
          min={1}
          value={goto}
          placeholder={t("db.page.gotoPh")}
          onChange={(e) => setGoto(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") jump();
          }}
          data-page-goto
        />
        <button type="button" className="btn" onClick={jump} disabled={goto === ""} data-page-goto-btn>
          {t("db.page.goto")}
        </button>
      </span>
      <button
        type="button"
        className="icon-btn"
        disabled={page === 0}
        onClick={() => onPage(page - 1)}
        title={t("db.page.prev")}
        data-page-prev
      >
        <ChevronLeft size={14} />
      </button>
      <button
        type="button"
        className="icon-btn"
        disabled={!hasMore}
        onClick={() => onPage(page + 1)}
        title={t("db.page.next")}
        data-page-next
      >
        <ChevronRight size={14} />
      </button>
    </ListFooter>
  );
}

function cell(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (value instanceof Date) return formatTimestamp(value);
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function Sidebar({
  tables,
  counts,
  active,
  onPick,
  query,
  onQuery,
}: {
  tables: string[];
  counts: Record<string, number>;
  active: string | null;
  onPick: (t: string) => void;
  query: string;
  onQuery: (v: string) => void;
}) {
  const q = query.trim().toLowerCase();
  const shown = q ? tables.filter((name) => name.toLowerCase().includes(q)) : tables;
  return (
    <>
      <div className="side-search">
        <SearchBox placeholder={t("db.search")} value={query} onChange={onQuery} />
      </div>
      <div className="side-cat">{t("db.tables")}</div>
      {shown.length === 0 ? (
        <div className="side-empty">{t("db.search.noMatch")}</div>
      ) : (
        shown.map((name) => {
          // undefined = counts still loading; a negative value = the table was
          // never ANALYZEd (no planner stats). Show "?" for the latter so every
          // table consistently shows something, rather than silently omitting it
          // (which read as a bug). We never fake a 0 for unknown counts.
          const c = name in counts ? counts[name] : undefined;
          const known = c !== undefined && c >= 0;
          return (
            <button
              type="button"
              className={name === active ? "side-item active" : "side-item"}
              key={name}
              onClick={() => onPick(name)}
            >
              <Table2 size={14} color={name === active ? "var(--blue)" : "var(--text-secondary)"} />
              <span className="side-item-name">{name}</span>
              {known && (
                <span className="side-count" title={t("db.count.estimate")}>
                  {t("db.recordCount", { n: formatRowCount(c) })}
                </span>
              )}
              {c !== undefined && c < 0 && (
                <span className="side-count" title={t("db.count.unknown")}>
                  ?
                </span>
              )}
            </button>
          );
        })
      )}
    </>
  );
}
