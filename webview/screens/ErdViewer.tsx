import { useEffect, useMemo, useState } from "react";
import { Table2, GitFork, KeyRound, AlertTriangle, Check } from "lucide-react";
import type { ScreenProps } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice, SearchBox } from "../ui";
import { DiagramCanvas, DiagramNode, useDiagramSelection, type Edge } from "../diagram";
import { layoutErd, type ErdLayout } from "../erd-layout";
import { analyzeSchema, type SchemaDiagnostics, type Diagnostic, type Dialect } from "../schema-lint";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";

interface Column {
  name: string;
  type: string;
  pk: boolean;
  fk: boolean;
  nullable: boolean;
  comment: string;
  default?: string;
  enumValues?: string[];
}
interface Index {
  name: string;
  columns: string;
  unique: boolean;
  primary: boolean;
  partial?: boolean;
  scans?: number;
}
interface Relation {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  cardinality: "1:1" | "1:N";
  onDelete?: string;
  onUpdate?: string;
}
interface Table {
  name: string;
  columns: Column[];
  indexes: Index[];
  reads?: number;
}
interface Schema {
  tables: Table[];
  relations: Relation[];
  dialect?: Dialect;
}

// Display density (Liam-style): the user explicitly collapses the cards to scan a
// large schema — full detail stays one click away, so this isn't lossy truncation.
type Density = "full" | "keys" | "name";
/** Columns to render at a given density: all, key columns only, or none (header). */
function visibleColumns(tb: Table, density: Density): Column[] {
  if (density === "name") return [];
  if (density === "keys") return tb.columns.filter((c) => c.pk || c.fk);
  return tb.columns;
}

// Card-height constants, matched to the rendered CSS so the layout reserves the
// real height — an under-estimate makes stacked cards overlap (their bottoms hide
// behind the card below). Verified against actual offsetHeight via scripts/render.mjs
// (BS_ERD_STRESS + BS_MEASURE_ERD).
const HEAD = 38; // .erd-head box (height 38, border-box)
const ROW = 31; // .erd-col: 7+7 padding + 16 content + 1 border-bottom
const CARD_BORDER = 2; // .erd-table's own 1px top + 1px bottom border
const CHIP_ROW = 20; // "ON DELETE …" badge line under a FK column
const WARN_ROW = 24; // height per diagnostic line (single short line)
const INDEX_HEAD = 26;
const INDEX_ROW = 24;
// .erd-col-comment wraps (no nowrap), so a long comment is several lines — estimate
// the line count from the card's inner width, not a fixed single-line height.
const COMMENT_LINE = 12; // rendered line height of .erd-col-comment (10.5px font)
const COMMENT_MARGIN = 3; // its margin-top
const CH_COMMENT = 6; // px/char for wrap estimate (slightly generous = safe)

/** Rendered height of a column's comment block, accounting for wrapping within the
 *  card's inner width. 0 when there's no comment. */
function commentHeight(comment: string, innerW: number): number {
  if (!comment) return 0;
  const lines = Math.max(1, Math.ceil((comment.length * CH_COMMENT) / Math.max(innerW, 1)));
  return COMMENT_MARGIN + lines * COMMENT_LINE;
}

// Card width is sized to fit its widest row (name + full type + badges) so the
// ERD never truncates a type or column name — an ERD's whole job is to show the
// schema accurately. Widths are estimated from monospace character counts.
const W_MIN = 200;
const W_MAX = 480;
const CH_NAME = 7.5; // mono ~12px
const CH_TYPE = 6.8; // mono ~11px
const CH_HEAD = 8.2; // bold header
const COL_PAD = 24; // .erd-col left+right padding
const ROW_GAP = 10; // gap between the name group and the type/meta group
const W_KEYBADGE = 26; // PK / FK badge + gap
const W_WARNMARK = 16; // ⚠ mark + gap
const W_NULLBADGE = 50; // "NOT NULL"
const W_HEADCHROME = 60; // header icon + padding + room for a warn mark

const colKey = (table: string, col: string) => `${table}.${col}`;

// Strip ::type casts so a default reads "'active'" not "'active'::text" and
// "nextval('users_id_seq')" not "nextval('users_id_seq'::regclass)".
const cleanDefault = (d: string) => d.replace(/::[\w" .[\]]+/g, "").trim();
const defaultLabel = (d?: string) => (d ? `= ${cleanDefault(d)}` : "");

/** Width a table card needs so its widest row shows in full (no truncation).
 *  Density-aware: compact modes only size to the columns they actually show. */
function estimateTableWidth(tb: Table, diags: SchemaDiagnostics, density: Density): number {
  let w = Math.max(W_MIN, W_HEADCHROME + tb.name.length * CH_HEAD);
  for (const c of visibleColumns(tb, density)) {
    const mark = density === "full" && diags.columns.has(colKey(tb.name, c.name)) ? W_WARNMARK : 0;
    const nameW = mark + (c.pk ? W_KEYBADGE : 0) + (c.fk ? W_KEYBADGE : 0) + c.name.length * CH_NAME;
    const def = density === "full" && c.default ? (defaultLabel(c.default).length + 1) * CH_TYPE + 6 : 0;
    const enumChip = c.enumValues ? 38 : 0; // the small "enum" chip next to the type
    const typeW = c.type.length * CH_TYPE + def + enumChip + W_NULLBADGE;
    w = Math.max(w, COL_PAD + nameW + ROW_GAP + typeW);
  }
  if (density === "full") {
    for (const ix of tb.indexes) {
      w = Math.max(w, COL_PAD + 22 + ix.columns.length * CH_TYPE + 54); // icon + columns + kind badge
    }
  }
  return Math.min(W_MAX, Math.ceil(w));
}
// Referential actions that mutate child rows — worth showing on the diagram.
const NOTABLE_DELETE = new Set(["CASCADE", "SET NULL", "SET DEFAULT"]);
const isNotableDelete = (a?: string) => a != null && NOTABLE_DELETE.has(a.toUpperCase());

interface TableLayout {
  headerDiags: number;
  center: Map<string, number>; // column name → row-center Y relative to card top
  totalH: number;
}

/** Compute the card height and each column's row-center Y, accounting for the
 *  header warnings, per-column comment / ON DELETE / warning rows, and the index
 *  section — so relation edges anchor at the right Y after all the extra rows. */
function layoutTable(
  tb: Table,
  diags: SchemaDiagnostics,
  withDeleteChip: Set<string>,
  density: Density,
  width: number,
): TableLayout {
  const full = density === "full";
  const innerW = width - COL_PAD; // .erd-col content width (where a comment wraps)
  const headerDiags = full ? (diags.tables.get(tb.name)?.length ?? 0) : 0;
  let y = HEAD + headerDiags * WARN_ROW;
  const center = new Map<string, number>();
  for (const c of visibleColumns(tb, density)) {
    center.set(c.name, y + ROW / 2);
    if (full) {
      const warns = diags.columns.get(colKey(tb.name, c.name))?.length ?? 0;
      const chip = withDeleteChip.has(colKey(tb.name, c.name)) ? CHIP_ROW : 0;
      y += ROW + commentHeight(c.comment, innerW) + chip + warns * WARN_ROW;
    } else {
      y += ROW;
    }
  }
  if (full && tb.indexes.length) {
    y += INDEX_HEAD;
    for (const ix of tb.indexes) y += INDEX_ROW + (diags.indexes.get(`${tb.name}::${ix.name}`)?.length ?? 0) * WARN_ROW;
  }
  return { headerDiags, center, totalH: y + CARD_BORDER };
}

export function ErdViewer({ screen, tabs, context, connection }: ScreenProps) {
  const state = useAsync(() => request<Schema>("db.schema", { connection }), [connection]);

  // When there's a schema, Erd renders its own ScreenFrame (it adds a table-list
  // sidebar); the other states share a plain frame.
  if (state.status === "ready" && state.data.tables.length > 0) {
    return <Erd schema={state.data} screen={screen} tabs={tabs} context={context} />;
  }
  return (
    <ScreenFrame screen={screen} tabs={tabs} context={context}>
      {state.status === "loading" && <Skeleton variant="diagram" />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && (
        <Notice icon={GitFork} color="slate" title={t("erd.empty.title")} message={t("erd.empty.hint")} />
      )}
    </ScreenFrame>
  );
}

function Erd({ schema, screen, tabs, context }: { schema: Schema } & Pick<ScreenProps, "screen" | "tabs" | "context">) {
  // Density (full / keys / name) and table search are ERD-content controls, kept
  // here so layout, edge anchoring and highlighting all react to them.
  const [density, setDensity] = useState<Density>("full");
  const [query, setQuery] = useState("");

  // Mechanical schema warnings (DB-aware), split into column / table / index.
  const diags = useMemo(() => analyzeSchema(schema, schema.dialect ?? "postgres"), [schema]);
  // Total across all three buckets — surfaced as a count in the toolbar so the
  // schema's overall health is visible without hunting for inline ⚠ marks.
  const warnCount = useMemo(() => {
    let n = 0;
    for (const arr of diags.columns.values()) n += arr.length;
    for (const arr of diags.tables.values()) n += arr.length;
    for (const arr of diags.indexes.values()) n += arr.length;
    return n;
  }, [diags]);
  const relByCol = useMemo(
    () => new Map(schema.relations.map((r) => [colKey(r.fromTable, r.fromColumn), r])),
    [schema],
  );
  const withDeleteChip = useMemo(
    () => new Set([...relByCol].filter(([, r]) => isNotableDelete(r.onDelete)).map(([k]) => k)),
    [relByCol],
  );
  // Widths first — the card width sets where a column comment wraps, so the height
  // estimate (layoutTable) needs it to reserve the right number of comment lines.
  const widths = useMemo(
    () => new Map(schema.tables.map((tb) => [tb.name, estimateTableWidth(tb, diags, density)])),
    [schema, diags, density],
  );
  const layouts = useMemo(
    () =>
      new Map(
        schema.tables.map((tb) => [tb.name, layoutTable(tb, diags, withDeleteChip, density, widths.get(tb.name)!)]),
      ),
    [schema, diags, withDeleteChip, density, widths],
  );

  // Node sizes feed the layout engine: it needs each table's box, which is
  // density-dependent (full shows every column + indexes, name only the header).
  const nodeDims = useMemo(
    () => schema.tables.map((tb) => ({ id: tb.name, w: widths.get(tb.name)!, h: layouts.get(tb.name)!.totalH })),
    [schema, widths, layouts],
  );
  // The relation graph drives the layered placement (topology only — the router
  // still draws every relation). Recomputed only when the schema changes.
  const relEdges = useMemo(() => schema.relations.map((r) => ({ from: r.fromTable, to: r.toTable })), [schema]);

  // The layout runs async (main thread, off the React render path). Keep the previous
  // positions on screen while a re-layout (e.g. density change) is in flight so
  // the diagram doesn't flash back to a skeleton on every toggle.
  const [layout, setLayout] = useState<ErdLayout | null>(null);
  useEffect(() => {
    let alive = true;
    layoutErd(nodeDims, relEdges).then((res) => alive && setLayout(res));
    return () => {
      alive = false;
    };
  }, [nodeDims, relEdges]);

  // The layout puts the leftmost table at x≈0; a left gutter gives wrap routes (a PK that
  // lands left of its FK, e.g. in a cycle) room to loop around the outside.
  const LEFT_GUTTER = 72;
  const placed = useMemo(
    () => (layout ? new Map([...layout.placed].map(([id, p]) => [id, { ...p, x: p.x + LEFT_GUTTER }])) : null),
    [layout],
  );
  const width = layout ? layout.width + LEFT_GUTTER : 0;
  const height = layout ? layout.height : 0;
  // FK-column nullability decides the referenced (PK) end's participation: a
  // NOT NULL FK means each child references exactly one parent (mandatory, bar+bar),
  // a nullable FK means zero-or-one (optional, bar+circle). This is the "0 or 1"
  // the markers express — determinable from the schema, unlike the child side's
  // minimum (which we can't assert, so it's always optional).
  const fkNullable = useMemo(() => {
    const m = new Map<string, boolean>();
    for (const tb of schema.tables) for (const c of tb.columns) m.set(colKey(tb.name, c.name), c.nullable);
    return m;
  }, [schema]);

  // The FK end is anchored at its column row and always exits the right side; the
  // PK end always enters the left side (wrapping when that's the far side) and is
  // left to auto-distribute so several FKs to one table don't stack on its PK row.
  const edges: Edge[] = useMemo(() => {
    if (!placed) return [];
    return schema.relations.map((r) => {
      const fromPlace = placed.get(r.fromTable);
      const fy = layouts.get(r.fromTable)?.center.get(r.fromColumn);
      return {
        from: r.fromTable,
        to: r.toTable,
        fromMarker: r.cardinality === "1:1" ? ("one" as const) : ("many" as const),
        // The child side's minimum is not knowable from the schema (a parent may
        // have zero children), so the FK end is always optional → "zero or …".
        fromOptional: true,
        toMarker: "one" as const,
        // The referenced side: nullable FK → zero-or-one, NOT NULL → exactly one.
        toOptional: fkNullable.get(colKey(r.fromTable, r.fromColumn)) ?? false,
        label: r.cardinality,
        fromSide: "r" as const,
        toSide: "l" as const,
        fromAnchorY: fy != null && fromPlace ? fromPlace.y + fy : undefined,
      };
    });
  }, [placed, layouts, schema, fkNullable]);

  // Two gestures, lifted here: single-click highlights a table + its relation
  // columns (selectedId); double-click opens the detail panel below the canvas
  // (detailId) — where text is selectable and warnings show in full (the cards
  // can't, since the canvas disables selection for panning). Deselecting (Escape
  // / background click) also closes the panel.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const detailTable = schema.tables.find((t) => t.name === detailId) ?? null;
  // The toolbar's warning-count chip toggles a bottom-dock list of every schema
  // warning; it shares the dock with the entity detail (mutually exclusive).
  const [showWarns, setShowWarns] = useState(false);

  // Search: dim everything but the tables whose name matches (in the diagram) and
  // narrow the sidebar table list — the same query drives both.
  const q = query.trim().toLowerCase();
  const matchIds = useMemo(
    () => (q ? new Set(schema.tables.filter((t) => t.name.toLowerCase().includes(q)).map((t) => t.name)) : null),
    [q, schema],
  );
  // Pan target: the search jumps to the first match; clicking a table (sidebar
  // or canvas) centers it. A fresh request object per click means re-clicking
  // the already-active table still re-centers.
  const [focus, setFocus] = useState<{ id: string } | null>(null);
  useEffect(() => {
    if (matchIds && matchIds.size > 0) setFocus({ id: [...matchIds][0] });
  }, [matchIds]);
  const selectTable = (name: string) => {
    setSelectedId(name);
    setFocus({ id: name });
  };

  return (
    <ScreenFrame
      screen={screen}
      tabs={tabs}
      context={context}
      sidebar={
        <ErdTableList
          tables={schema.tables}
          query={query}
          onQuery={setQuery}
          matchIds={matchIds}
          selectedId={selectedId}
          onSelect={selectTable}
        />
      }
    >
      <div className="erd-layout">
        <div className="erd-toolbar">
          {/* One choice out of three, so the group carries a name and each button
           *  reports whether it is the active one. */}
          <fieldset className="erd-density" aria-label={t("erd.density.label")}>
            <button
              type="button"
              data-density="full"
              className={density === "full" ? "active" : ""}
              aria-pressed={density === "full"}
              title={t("erd.density.full.hint")}
              onClick={() => setDensity("full")}
            >
              {t("erd.density.full")}
            </button>
            <button
              type="button"
              data-density="keys"
              className={density === "keys" ? "active" : ""}
              aria-pressed={density === "keys"}
              title={t("erd.density.keys.hint")}
              onClick={() => setDensity("keys")}
            >
              {t("erd.density.keys")}
            </button>
            <button
              type="button"
              data-density="name"
              className={density === "name" ? "active" : ""}
              aria-pressed={density === "name"}
              title={t("erd.density.name.hint")}
              onClick={() => setDensity("name")}
            >
              {t("erd.density.name")}
            </button>
          </fieldset>
          {warnCount > 0 ? (
            <button
              type="button"
              className={`erd-warn-total has${showWarns ? " open" : ""}`}
              data-warn-total={warnCount}
              title={t("erd.warn.total.hint")}
              onClick={() => {
                setShowWarns((v) => !v);
                setDetailId(null);
              }}
            >
              <AlertTriangle size={12} color="var(--warn)" />
              {t("erd.warn.total", { n: warnCount })}
            </button>
          ) : (
            <span className="erd-warn-total none" data-warn-total={0}>
              <Check size={12} color="var(--green)" />
              {t("erd.warn.none")}
            </span>
          )}
        </div>
        <div className="erd-diagram-area">
          {placed ? (
            <DiagramCanvas
              width={width}
              height={height}
              edges={edges}
              placed={placed}
              selected={selectedId}
              onSelectedChange={(id) => {
                setSelectedId(id);
                if (id === null) setDetailId(null);
                else setFocus({ id }); // canvas clicks center too, every time
              }}
              onActivate={(id) => {
                setDetailId(id);
                setShowWarns(false);
              }}
              matchIds={matchIds}
              focus={focus}
              clickMode="select"
              fitOnMount
            >
              {schema.tables.map((tb) => {
                const place = placed.get(tb.name);
                if (!place) return null;
                return (
                  <DiagramNode key={tb.name} place={place}>
                    <TableCard
                      table={tb}
                      relations={schema.relations}
                      diags={diags}
                      relByCol={relByCol}
                      density={density}
                    />
                  </DiagramNode>
                );
              })}
            </DiagramCanvas>
          ) : (
            <Skeleton variant="diagram" />
          )}
        </div>
        {detailTable ? (
          <ErdDetailPanel table={detailTable} diags={diags} relByCol={relByCol} onClose={() => setDetailId(null)} />
        ) : showWarns ? (
          <ErdWarningsPanel schema={schema} diags={diags} onJump={selectTable} onClose={() => setShowWarns(false)} />
        ) : null}
      </div>
    </ScreenFrame>
  );
}

/** Sidebar table list for the ERD. The search narrows this list and (via the same
 *  query) dims/pans the diagram; clicking a table highlights it and pans to it. */
function ErdTableList({
  tables,
  query,
  onQuery,
  matchIds,
  selectedId,
  onSelect,
}: {
  tables: Table[];
  query: string;
  onQuery: (v: string) => void;
  matchIds: Set<string> | null;
  selectedId: string | null;
  onSelect: (name: string) => void;
}) {
  const shown = matchIds ? tables.filter((t) => matchIds.has(t.name)) : tables;
  return (
    <>
      <div className="side-search">
        <SearchBox placeholder={t("erd.search.placeholder")} value={query} onChange={onQuery} />
      </div>
      <div className="side-cat">{t("erd.tables", { n: tables.length })}</div>
      {shown.length === 0 ? (
        <div className="side-empty">{t("erd.search.noMatch")}</div>
      ) : (
        shown.map((tb) => (
          <button
            type="button"
            key={tb.name}
            data-erd-table={tb.name}
            className={tb.name === selectedId ? "side-item active" : "side-item"}
            onClick={() => onSelect(tb.name)}
          >
            <Table2 size={14} color={tb.name === selectedId ? "var(--purple)" : "var(--text-secondary)"} />
            <span className="side-item-name">{tb.name}</span>
            <span className="side-count">{t("erd.colCount", { n: tb.columns.length })}</span>
          </button>
        ))
      )}
    </>
  );
}

/** Full messages for a list of diagnostics — not truncated, text selectable. */
function DetailWarns({ diags }: { diags: Diagnostic[] }) {
  return (
    <>
      {diags.map((d) => (
        <div className="erd-detail-warn" key={d.code}>
          <AlertTriangle size={11} color="var(--warn)" />
          <span>{t(d.messageKey, d.vars)}</span>
        </div>
      ))}
    </>
  );
}

/** Detail panel for the clicked table: full, selectable column / index / relation
 *  info and the complete warning messages (the cards only show short hints). */
function ErdDetailPanel({
  table,
  diags,
  relByCol,
  onClose,
}: {
  table: Table;
  diags: SchemaDiagnostics;
  relByCol: Map<string, Relation>;
  onClose: () => void;
}) {
  const tableDiags = diags.tables.get(table.name) ?? [];
  return (
    <div className="erd-detail">
      <div className="erd-detail-head">
        <Table2 size={14} color="var(--purple)" />
        <span className="mono erd-detail-title">{table.name}</span>
        <button type="button" className="erd-detail-close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>
      <div className="erd-detail-body">
        {tableDiags.length > 0 && <DetailWarns diags={tableDiags} />}
        <div className="erd-detail-section">{t("erd.detail.columns")}</div>
        {table.columns.map((c) => {
          const colDiags = diags.columns.get(colKey(table.name, c.name)) ?? [];
          const rel = relByCol.get(colKey(table.name, c.name));
          return (
            <div className="erd-detail-col" key={c.name}>
              <div className="erd-detail-col-main">
                <span className="erd-detail-col-name mono">
                  {c.pk && <span className="erd-key pk">PK</span>}
                  {c.fk && <span className="erd-key fk">FK</span>}
                  {c.name}
                </span>
                <span className="erd-detail-col-type mono">
                  {c.type}
                  {c.enumValues && <span className="erd-enum-chip">{t("erd.enum.chip")}</span>}
                  {c.default && <span className="erd-col-default mono">{defaultLabel(c.default)}</span>}
                  <span className={c.nullable ? "erd-null" : "erd-notnull"}>{c.nullable ? "NULL" : "NOT NULL"}</span>
                </span>
              </div>
              {c.enumValues && (
                <div className="erd-detail-enum">
                  <span className="erd-detail-enum-label">{t("erd.detail.enumValues")}</span>
                  <span className="mono">{c.enumValues.map((v) => `'${v}'`).join(" | ")}</span>
                </div>
              )}
              {rel && (
                <div className="erd-detail-ref mono">
                  → {rel.toTable}.{rel.toColumn}
                  {rel.onDelete && rel.onDelete.toUpperCase() !== "NO ACTION" ? ` (ON DELETE ${rel.onDelete})` : ""}
                </div>
              )}
              {c.comment && <div className="erd-detail-comment">{c.comment}</div>}
              {colDiags.length > 0 && <DetailWarns diags={colDiags} />}
            </div>
          );
        })}
        {table.indexes.length > 0 && (
          <>
            <div className="erd-detail-section">{t("erd.indexes")}</div>
            {table.indexes.map((ix) => {
              const ixDiags = diags.indexes.get(`${table.name}::${ix.name}`) ?? [];
              return (
                <div className="erd-detail-idx" key={ix.name}>
                  <span className="mono">
                    {ix.columns}
                    {ix.primary ? " · PRIMARY" : ix.unique ? " · UNIQUE" : ""}
                  </span>
                  {ixDiags.length > 0 && <DetailWarns diags={ixDiags} />}
                </div>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}

/** Bottom-dock list of every mechanical schema warning — the same analyzeSchema
 *  results that mark the cards inline, gathered in one place and opened from the
 *  toolbar's warning-count chip. Grouped by table in diagram order (table-level,
 *  then columns, then indexes); each row's location jumps to (pans + highlights)
 *  the offending table. Full messages, selectable (the dock allows selection), so
 *  the reasons read without hovering each inline ⚠. */
function ErdWarningsPanel({
  schema,
  diags,
  onJump,
  onClose,
}: {
  schema: Schema;
  diags: SchemaDiagnostics;
  onJump: (table: string) => void;
  onClose: () => void;
}) {
  const rows = useMemo(() => {
    const out: Array<{ table: string; loc: string; d: Diagnostic }> = [];
    for (const tb of schema.tables) {
      for (const d of diags.tables.get(tb.name) ?? []) out.push({ table: tb.name, loc: tb.name, d });
      for (const c of tb.columns)
        for (const d of diags.columns.get(colKey(tb.name, c.name)) ?? [])
          out.push({ table: tb.name, loc: colKey(tb.name, c.name), d });
      for (const ix of tb.indexes)
        for (const d of diags.indexes.get(`${tb.name}::${ix.name}`) ?? [])
          out.push({ table: tb.name, loc: `${tb.name} › ${ix.name}`, d });
    }
    return out;
  }, [schema, diags]);

  return (
    <div className="erd-detail">
      <div className="erd-detail-head">
        <AlertTriangle size={14} color="var(--warn)" />
        <span className="erd-detail-title">{t("erd.warn.panel.title", { n: rows.length })}</span>
        <button type="button" className="erd-detail-close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>
      <div className="erd-detail-body">
        {rows.map((r) => (
          <div className="erd-warn-item" key={`${r.loc}:${r.d.code}`}>
            <button
              type="button"
              className="erd-warn-loc mono"
              onClick={() => onJump(r.table)}
              title={t("erd.warn.jump.hint")}
            >
              {r.loc}
            </button>
            <div className="erd-detail-warn">
              <AlertTriangle size={11} color="var(--warn)" />
              <span>{t(r.d.messageKey, r.d.vars)}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Amber ⚠ + a short one-line label per diagnostic; the full message is on hover
 *  (title). Used under columns, tables and indexes alike. */
function WarnLines({ diags }: { diags: Diagnostic[] }) {
  return (
    <>
      {diags.map((d) => (
        <div className="erd-col-warn" key={d.code} title={t(d.messageKey, d.vars)}>
          <AlertTriangle size={10} />
          <span>{t(`${d.messageKey}.short`, d.vars)}</span>
        </div>
      ))}
    </>
  );
}

/** One table card. When a table is selected, the columns participating in its
 *  relations (the FK column and the referenced column) are highlighted. Columns,
 *  the table header and indexes show a ⚠ mark + message for mechanical warnings;
 *  FK columns with a destructive referential action show an ON DELETE badge. */
function TableCard({
  table,
  relations,
  diags,
  relByCol,
  density,
}: {
  table: Table;
  relations: Relation[];
  diags: SchemaDiagnostics;
  relByCol: Map<string, Relation>;
  density: Density;
}) {
  const { hl } = useDiagramSelection();
  const activeCols = useMemo(() => {
    const s = new Set<string>();
    if (hl == null) return s;
    for (const r of relations) {
      if (r.fromTable === hl || r.toTable === hl) {
        s.add(colKey(r.fromTable, r.fromColumn));
        s.add(colKey(r.toTable, r.toColumn));
      }
    }
    return s;
  }, [hl, relations]);

  const full = density === "full";
  const tableDiags = full ? (diags.tables.get(table.name) ?? []) : [];

  return (
    <div className={`erd-table density-${density}`}>
      <div className="erd-head">
        <Table2 size={13} color="var(--purple)" />
        <span className="mono">{table.name}</span>
      </div>
      {tableDiags.length > 0 && (
        <div className="erd-head-warn">
          <WarnLines diags={tableDiags} />
        </div>
      )}
      {visibleColumns(table, density).map((c) => {
        const colDiags = full ? (diags.columns.get(colKey(table.name, c.name)) ?? []) : [];
        const rel = relByCol.get(colKey(table.name, c.name));
        const onDelete = full && isNotableDelete(rel?.onDelete) ? rel!.onDelete! : null;
        return (
          <div className={activeCols.has(colKey(table.name, c.name)) ? "erd-col rel" : "erd-col"} key={c.name}>
            <div className="erd-col-row">
              <span className="erd-col-name">
                {c.pk && <span className="erd-key pk">PK</span>}
                {c.fk && <span className="erd-key fk">FK</span>}
                <span className="mono">{c.name}</span>
              </span>
              <span className="erd-col-meta">
                <span className="erd-col-type mono" title={c.type}>
                  {c.type}
                </span>
                {c.enumValues && (
                  <span className="erd-enum-chip" title={t("erd.enum.hint", { values: c.enumValues.join(", ") })}>
                    {t("erd.enum.chip")}
                  </span>
                )}
                {full && c.default && (
                  <span className="erd-col-default mono" title={c.default}>
                    {defaultLabel(c.default)}
                  </span>
                )}
                <span className={c.nullable ? "erd-null" : "erd-notnull"}>{c.nullable ? "NULL" : "NOT NULL"}</span>
              </span>
            </div>
            {full && c.comment && <div className="erd-col-comment">{c.comment}</div>}
            {onDelete && (
              <div className="erd-ondelete">
                <span
                  className="erd-ondelete-chip"
                  style={{ color: `var(--${onDelete.toUpperCase() === "CASCADE" ? "red" : "warn"})` }}
                >
                  ON DELETE {onDelete}
                </span>
              </div>
            )}
            {colDiags.length > 0 && <WarnLines diags={colDiags} />}
          </div>
        );
      })}
      {full && table.indexes.length > 0 && (
        <div className="erd-indexes">
          <div className="erd-idx-head">{t("erd.indexes")}</div>
          {table.indexes.map((ix) => {
            const ixDiags = diags.indexes.get(`${table.name}::${ix.name}`) ?? [];
            return (
              <div key={ix.name}>
                <div className="erd-idx">
                  <span className="erd-idx-name">
                    <KeyRound
                      size={10}
                      color={ix.primary ? "var(--orange)" : ix.unique ? "var(--purple)" : "var(--text-secondary)"}
                    />
                    <span className="mono">{ix.columns}</span>
                  </span>
                  {(ix.primary || ix.unique) && (
                    <span className="erd-idx-kind">{ix.primary ? "PRIMARY" : "UNIQUE"}</span>
                  )}
                </div>
                {ixDiags.length > 0 && (
                  <div className="erd-idx-warn">
                    <WarnLines diags={ixDiags} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
