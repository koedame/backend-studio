import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Maximize } from "lucide-react";
import { DEFAULT_TWO_FINGER_SCROLL, pinchZoomFactor, wheelAction, wheelZoomFactor } from "./wheel-input";
import { getSettings } from "./config";

// Shared diagram primitives (design-system §5.9): absolutely-positioned HTML
// nodes over an SVG that draws orthogonal (manhattan) edges with rounded corners.
// Edges fan out from distinct anchor points so they don't overlap, route through
// the gap between nodes (not behind them), and highlight when a node is selected.
// Used by ERD and Infrastructure.

export interface Placed {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

// Content-derived node sizing, shared by the diagram screens (Infra topology,
// IaC architecture): monospace px per char at 11px, and the wrapped line count
// for a string inside a node's inner width. Per-screen paddings/min-widths stay
// with each screen — they mirror that screen's CSS box.
export const NODE_CHAR_W = 6.7;
export const wrapLines = (text: string, innerW: number) => Math.max(1, Math.ceil((text.length * NODE_CHAR_W) / innerW));
export type EndMarker = "one" | "many";
export interface Edge {
  from: string;
  to: string;
  /** Crow's-foot markers at each end (ERD relations). Omit for plain edges. */
  fromMarker?: EndMarker;
  toMarker?: EndMarker;
  /** Minimum participation (crow's-foot inner symbol): true = optional, drawn as a
   *  circle (zero); false/omitted = mandatory, drawn as a bar (one). For the
   *  referenced (PK) end this is determinable from the FK column's nullability
   *  (nullable → zero-or-one, NOT NULL → exactly one); the FK (child) end is always
   *  optional, since the schema can't assert a parent has at least one child. */
  fromOptional?: boolean;
  toOptional?: boolean;
  /** Short cardinality label drawn at the midpoint, e.g. "1:N". */
  label?: string;
  /** Draw the line dashed — used for inferred/indirect relationships. */
  dashed?: boolean;
  /** Absolute canvas Y to anchor the endpoint at — ERD points these at the FK
   *  and referenced column rows. When set, overrides the auto-distributed
   *  center anchor for that end (the other end can still auto-distribute). */
  fromAnchorY?: number;
  toAnchorY?: number;
  /** Force which side of each node the edge attaches to. ERD pins the FK end to
   *  the right ("r") and the referenced/PK end to the left ("l") so relations
   *  always read left←right; when that's the far side the edge wraps around the
   *  outside instead of taking the near side. Omit for position-based routing. */
  fromSide?: "l" | "r";
  toSide?: "l" | "r";
}

const ANCHOR_GAP = 16; // vertical spacing between edges sharing a node side
const ANCHOR_PAD = 12; // keep anchors away from the node's corners
const CORNER_R = 12;

const AROUND_GAP = 30; // clearance for a channel routed past a node's side
const CHANNEL_STEP = 18; // fan parallel around/wrap routes apart so they don't merge
const EDGE_MARGIN = 12; // keep a wrap's left channel on-canvas

type Side = "l" | "r";
type Mode = "simple" | "around" | "wrap";
interface Geom {
  pts: number[][]; // orthogonal waypoints, source → target
  sx: number;
  sy: number;
  tx: number;
  ty: number; // endpoints (for crow's-foot markers)
  sOut: number;
  tOut: number;
  labelX: number;
  labelY: number;
}

const sideX = (n: Placed, side: Side) => (side === "r" ? n.x + n.w : n.x);

/** Which side of each node an edge attaches to, plus the routing mode.
 *  - Forced sides (ERD: FK→right, PK→left): "simple" when the target's entry
 *    side faces the source's exit side, else "wrap" (route around the outside
 *    rather than taking the near side).
 *  - Auto (position-based): nearest sides; x-overlap loops out to the right. */
function classify(s: Placed, t: Placed, e: Edge): { sSide: Side; tSide: Side; mode: Mode } {
  if (e.fromSide && e.toSide) {
    const sSide = e.fromSide,
      tSide = e.toSide;
    const sx = sideX(s, sSide),
      tx = sideX(t, tSide);
    const facing = sSide === "r" ? tx >= sx + 24 : tx <= sx - 24;
    return { sSide, tSide, mode: facing ? "simple" : "wrap" };
  }
  if (t.x >= s.x + s.w + 8) return { sSide: "r", tSide: "l", mode: "simple" };
  if (s.x >= t.x + t.w + 8) return { sSide: "l", tSide: "r", mode: "simple" };
  return { sSide: "r", tSide: "r", mode: "around" }; // x-overlap → loop out right
}

/** Resolve every edge to concrete geometry: distinct anchor points per node side
 *  (so parallel edges fan out) and orthogonal waypoints for the chosen route. */
function computeGeoms(edges: Edge[], placed: Map<string, Placed>): Array<Geom | null> {
  const parts = edges.map((e) => {
    const s = placed.get(e.from);
    const t = placed.get(e.to);
    if (!s || !t) return null;
    return { e, s, t, ...classify(s, t, e) };
  });

  // Group every non-pinned endpoint by (node, side); assign each a vertical slot
  // so edges sharing a side spread out instead of stacking on one point.
  const groups = new Map<string, Array<{ i: number; end: "s" | "t"; otherY: number }>>();
  const push = (key: string, v: { i: number; end: "s" | "t"; otherY: number }) => {
    const arr = groups.get(key);
    if (arr) arr.push(v);
    else groups.set(key, [v]);
  };
  // Endpoints with an explicit anchor (ERD column rows) are pinned and excluded
  // from slot distribution — only auto endpoints fan out across a node side.
  // Order each side's slots by where the OTHER end actually sits (its pinned
  // column row when set, else node center) so the bundle fans out without
  // crossing. A wrapped edge reaches the PK side from the bottom, so bias it
  // below the straight edges sharing that side — it then takes a lower slot and
  // doesn't cross up over them.
  const WRAP_BIAS = 1e6;
  parts.forEach((p, i) => {
    if (!p) return;
    const e = edges[i];
    const sAnchor = e.fromAnchorY ?? p.s.y + p.s.h / 2;
    const tAnchor = e.toAnchorY ?? p.t.y + p.t.h / 2;
    if (e.fromAnchorY == null) push(`${p.s.id}|${p.sSide}`, { i, end: "s", otherY: tAnchor });
    if (e.toAnchorY == null)
      push(`${p.t.id}|${p.tSide}`, { i, end: "t", otherY: (p.mode === "wrap" ? WRAP_BIAS : 0) + sAnchor });
  });
  const anchorY = new Map<string, number>();
  for (const [key, members] of groups) {
    const node = placed.get(key.slice(0, key.lastIndexOf("|")))!;
    members.sort((a, b) => a.otherY - b.otherY);
    const maxOff = Math.max(0, node.h / 2 - ANCHOR_PAD);
    members.forEach((m, slot) => {
      const raw = (slot - (members.length - 1) / 2) * ANCHOR_GAP;
      const off = Math.max(-maxOff, Math.min(maxOff, raw));
      anchorY.set(`${m.i}:${m.end}`, node.y + node.h / 2 + off);
    });
  }
  const pin = (n: Placed, y: number) => Math.max(n.y + ANCHOR_PAD, Math.min(n.y + n.h - ANCHOR_PAD, y));

  let aroundK = 0,
    wrapK = 0;
  return parts.map((p, i) => {
    if (!p) return null;
    const { e, s, t, sSide, tSide, mode } = p;
    const sx = sideX(s, sSide),
      tx = sideX(t, tSide);
    const sy = e.fromAnchorY != null ? pin(s, e.fromAnchorY) : (anchorY.get(`${i}:s`) ?? s.y + s.h / 2);
    const ty = e.toAnchorY != null ? pin(t, e.toAnchorY) : (anchorY.get(`${i}:t`) ?? t.y + t.h / 2);
    const sOut = sSide === "r" ? 1 : -1;
    const tOut = tSide === "r" ? 1 : -1;
    let pts: number[][];
    let labelX: number, labelY: number;
    if (mode === "wrap") {
      // Out the source's right, down below both nodes, back to the target's left.
      const k = wrapK++;
      const xR = Math.max(s.x + s.w, t.x + t.w) + AROUND_GAP + k * CHANNEL_STEP;
      const xL = Math.max(EDGE_MARGIN, Math.min(s.x, t.x) - AROUND_GAP - k * CHANNEL_STEP);
      const yB = Math.max(s.y + s.h, t.y + t.h) + AROUND_GAP + k * CHANNEL_STEP;
      pts = [
        [sx, sy],
        [xR, sy],
        [xR, yB],
        [xL, yB],
        [xL, ty],
        [tx, ty],
      ];
      labelX = (xL + xR) / 2;
      labelY = yB;
    } else if (mode === "around") {
      const k = aroundK++;
      const midX = Math.max(s.x + s.w, t.x + t.w) + AROUND_GAP + k * CHANNEL_STEP;
      pts = [
        [sx, sy],
        [midX, sy],
        [midX, ty],
        [tx, ty],
      ];
      labelX = midX;
      labelY = (sy + ty) / 2;
    } else {
      const midX = (sx + tx) / 2;
      pts = [
        [sx, sy],
        [midX, sy],
        [midX, ty],
        [tx, ty],
      ];
      labelX = midX;
      labelY = (sy + ty) / 2;
    }
    return { pts: simplify(pts), sx, sy, tx, ty, sOut, tOut, labelX, labelY };
  });
}

/** Drop duplicate and collinear waypoints so the corner builder never sees a
 *  zero-length segment (e.g. a straight horizontal connector). */
function simplify(pts: number[][]): number[][] {
  const dedup: number[][] = [];
  for (const p of pts) {
    const last = dedup[dedup.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) dedup.push(p);
  }
  if (dedup.length <= 2) return dedup;
  const out = [dedup[0]];
  for (let i = 1; i < dedup.length - 1; i++) {
    const a = out[out.length - 1],
      b = dedup[i],
      c = dedup[i + 1];
    const collinear = (a[0] === b[0] && b[0] === c[0]) || (a[1] === b[1] && b[1] === c[1]);
    if (!collinear) out.push(b);
  }
  out.push(dedup[dedup.length - 1]);
  return out;
}

/** SVG path through axis-aligned waypoints with rounded corners. */
function roundedPath(pts: number[][]): string {
  if (pts.length < 2) return "";
  if (pts.length === 2) return `M ${pts[0][0]} ${pts[0][1]} L ${pts[1][0]} ${pts[1][1]}`;
  let d = `M ${pts[0][0]} ${pts[0][1]}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i - 1],
      [cx, cy] = pts[i],
      [nx, ny] = pts[i + 1];
    const r = Math.max(
      0,
      Math.min(CORNER_R, (Math.abs(cx - px) + Math.abs(cy - py)) / 2, (Math.abs(nx - cx) + Math.abs(ny - cy)) / 2),
    );
    const bx = cx - Math.sign(cx - px) * r,
      by = cy - Math.sign(cy - py) * r;
    const ax = cx + Math.sign(nx - cx) * r,
      ay = cy + Math.sign(ny - cy) * r;
    d += ` L ${bx} ${by} Q ${cx} ${cy} ${ax} ${ay}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${last[0]} ${last[1]}`;
  return d;
}

/** Crow's-foot end marker, drawn at (x,y) opening back toward the node along `dir`.
 *  The symbol nearest the entity is the MAX cardinality: a perpendicular bar for
 *  "one", a three-prong fan for "many". A second symbol further out along the line
 *  is the MIN cardinality (participation): an open circle for optional (zero) or a
 *  short bar for mandatory (one). So a referenced end reads "exactly one" (bar+bar)
 *  when the FK is NOT NULL and "zero or one" (bar+circle) when it's nullable. The
 *  router guarantees the segment at the endpoint is horizontal, so both symbols sit
 *  cleanly along `dir`. */
function CrowsFoot({
  x,
  y,
  dir,
  kind,
  optional,
  color,
}: {
  x: number;
  y: number;
  dir: number;
  kind: EndMarker;
  optional?: boolean;
  color: string;
}) {
  const r = 7;
  const minX = x + dir * (kind === "one" ? 17 : 21); // min symbol sits beyond the max one
  return (
    <g stroke={color} strokeWidth={1.5} fill="none">
      {kind === "one" ? (
        <line x1={x + dir * 9} y1={y - r} x2={x + dir * 9} y2={y + r} />
      ) : (
        <>
          <line x1={x + dir * 13} y1={y} x2={x} y2={y - r} />
          <line x1={x + dir * 13} y1={y} x2={x} y2={y + r} />
          <line x1={x + dir * 13} y1={y} x2={x} y2={y} />
        </>
      )}
      {optional ? (
        <circle cx={minX} cy={y} r={3.4} fill="var(--bg-card)" />
      ) : (
        <line x1={minX} y1={y - r * 0.7} x2={minX} y2={y + r * 0.7} />
      )}
    </g>
  );
}

interface SelectionCtx {
  /** Persistent selection (outline + detail panel). */
  sel: string | null;
  /** Effective highlight = hovered node ?? selection. Drives column/edge
   *  highlighting so a hover previews relations without a click. */
  hl: string | null;
  /** Search matches: dim everything outside the set. Null when not searching. */
  matchIds: Set<string> | null;
  toggle: (id: string) => void;
  activate: (id: string) => void;
  setHover: (id: string | null) => void;
}
const SelectionContext = createContext<SelectionCtx>({
  sel: null,
  hl: null,
  matchIds: null,
  toggle: () => {},
  activate: () => {},
  setHover: () => {},
});

/** Selection/highlight state for nodes that react to it — e.g. ERD highlighting
 *  the FK columns of the active relations (use `hl`, which follows hover). */
export function useDiagramSelection() {
  return useContext(SelectionContext);
}

// Floor is very low so a very large schema/diagram can be zoomed all the way out
// to see the whole thing (1%). It only bounds manual zoom-out — fit-on-mount still
// clamps to ≤100%, so the default view is unchanged.
const MIN_SCALE = 0.01;
const MAX_SCALE = 2.5;
const clampScale = (s: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));

export function DiagramCanvas({
  width,
  height,
  edges,
  placed,
  children,
  selected,
  onSelectedChange,
  onActivate,
  matchIds,
  focus,
  clickMode,
  fitOnMount,
  routes,
}: {
  width: number;
  height: number;
  edges: Edge[];
  placed: Map<string, Placed>;
  children: ReactNode;
  /** Precomputed orthogonal polylines keyed "from->to" (routes found by the layout, which
   *  avoid nodes AND compound boxes). An edge with a route draws it instead of
   *  the local router's path — used by the box-heavy IaC architecture view.
   *  Marker/label edges always use the local router (its anchors carry them). */
  routes?: Map<string, Array<[number, number]>> | null;
  /** Controlled selection (ERD lifts it to highlight the active table + columns).
   *  Omit to keep it internal. */
  selected?: string | null;
  onSelectedChange?: (id: string | null) => void;
  /** Double-click a node — ERD uses it to open the detail panel (distinct from the
   *  single-click highlight above). */
  onActivate?: (id: string) => void;
  /** Search matches: nodes/edges outside the set are dimmed. Omit to disable. */
  matchIds?: Set<string> | null;
  /** Pan request: center this node, keeping the current zoom. A fresh object
   *  re-fires even for the same node (ERD centers on every click, including
   *  re-clicks of the already-active table — a plain id string couldn't). */
  focus?: { id: string } | null;
  /** Single-click behavior: "toggle" (default) deselects on re-click; "select"
   *  keeps the node selected — for screens that center the clicked node (ERD),
   *  where a re-click must re-center rather than deselect. Deselect stays
   *  available via background click / Escape. */
  clickMode?: "toggle" | "select";
  /** Fit the whole diagram into view once on first mount (ERD: layered layouts
   *  run wide, so 1:1 would cut off the rightmost tables). */
  fitOnMount?: boolean;
}) {
  const [internalSel, setInternalSel] = useState<string | null>(null);
  const sel = selected !== undefined ? selected : internalSel;
  const setSel = (next: string | null) => {
    if (selected === undefined) setInternalSel(next);
    onSelectedChange?.(next);
  };
  const toggle = (id: string) => setSel(clickMode === "select" ? id : sel === id ? null : id);
  // Double-click also selects (so the highlight matches what the panel shows).
  const activate = (id: string) => {
    setSel(id);
    onActivate?.(id);
  };
  const [hover, setHover] = useState<string | null>(null);
  // Highlight follows the hovered node when present, else the persistent
  // selection — hovering previews a table's relations without committing a click.
  const hl = hover ?? sel;
  const geoms = computeGeoms(edges, placed);
  const routeOf = (e: Edge) => (e.fromMarker || e.toMarker || e.label ? undefined : routes?.get(`${e.from}->${e.to}`));

  // Routing channels (esp. the around-the-side loops) can extend past the node
  // bounds — grow the canvas so edges are never clipped at the SVG edge.
  let w = width;
  let h = height;
  for (const [i, g] of geoms.entries()) {
    const pts = routeOf(edges[i]) ?? g?.pts;
    if (!pts) continue;
    for (const [x, y] of pts) {
      w = Math.max(w, x);
      h = Math.max(h, y);
    }
  }
  w += 16;
  h += 8;

  // Whiteboard pan/zoom: drag the background to pan, wheel/buttons to zoom.
  const vpRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState({ x: 24, y: 16 });
  const view = useRef({ scale, pan });
  view.current = { scale, pan };

  // Several wheel events can land before React renders, so the latest view is
  // written to the ref here instead of waiting for the next render.
  const setView = (nextScale: number, nextPan: { x: number; y: number }) => {
    view.current = { scale: nextScale, pan: nextPan };
    setScale(nextScale);
    setPan(nextPan);
  };
  // Zoom by `f` toward the point (clientX, clientY), or the middle when it is unknown.
  const zoomAt = (f: number, clientX?: number, clientY?: number) => {
    const el = vpRef.current;
    if (!el) return;
    const { scale: s, pan: p } = view.current;
    const rect = el.getBoundingClientRect();
    const mx = clientX === undefined ? rect.width / 2 : clientX - rect.left;
    const my = clientY === undefined ? rect.height / 2 : clientY - rect.top;
    const ns = clampScale(s * f);
    setView(ns, { x: mx - ((mx - p.x) * ns) / s, y: my - ((my - p.y) * ns) / s });
  };
  const zoomAtRef = useRef(zoomAt);
  zoomAtRef.current = zoomAt;
  const setViewRef = useRef(setView);
  setViewRef.current = setView;

  // Non-passive wheel listener. A mouse wheel zooms toward the cursor by a fixed
  // ratio per notch; a trackpad two-finger scroll pans, or zooms when the user set
  // `backendStudio.twoFingerScroll` to zoom; a pinch (a wheel event with ctrlKey
  // set) zooms by how far the fingers moved. The two kinds of wheel event are told
  // apart by the shape of their values (see wheel-input.ts).
  // Safari on macOS sends the pinch as gesture* events instead.
  useEffect(() => {
    const el = vpRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      // Read per event: the setting is injected before the webview loads and a change reloads it.
      const action = wheelAction(e, getSettings().twoFingerScroll ?? DEFAULT_TWO_FINGER_SCROLL);
      if (action === "pinch") {
        zoomAtRef.current(pinchZoomFactor(e), e.clientX, e.clientY);
      } else if (action === "pan") {
        const { scale: s, pan: p } = view.current;
        setViewRef.current(s, { x: p.x - e.deltaX, y: p.y - e.deltaY });
      } else {
        zoomAtRef.current(wheelZoomFactor(e), e.clientX, e.clientY);
      }
    };
    // GestureEvent is Safari-only; `scale` is the ratio since the fingers touched down.
    type GestureLike = Event & { scale: number; clientX?: number; clientY?: number };
    let pinched = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      pinched = 1;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const g = e as GestureLike;
      zoomAtRef.current(g.scale / pinched, g.clientX, g.clientY);
      pinched = g.scale;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", onGestureStart);
    el.addEventListener("gesturechange", onGestureChange);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
    };
  }, []);

  // Escape clears the current selection (defocus the highlighted node/relations).
  // `setSel` is re-created every render and a pan re-renders on every pointermove,
  // so the listener reads it through a ref (the same latest-value idiom as `view`)
  // instead of re-subscribing a window listener at frame rate.
  const setSelRef = useRef(setSel);
  setSelRef.current = setSel;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelRef.current(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Pan: on a background press, track move/up on window (robust against the
  // pointer leaving the start element). A press without movement clears selection.
  const onPointerDown = (e: ReactPointerEvent) => {
    if ((e.target as HTMLElement).closest(".diagram-node, .diagram-controls")) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const p0 = view.current.pan;
    let moved = false;
    const move = (ev: globalThis.PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
      setPan({ x: p0.x + dx, y: p0.y + dy });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (!moved) setSel(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  // Pan so the node sits in the middle of the viewport at scale `s`.
  const centerOn = (id: string, s: number): boolean => {
    const n = placed.get(id);
    const el = vpRef.current;
    if (!n || !el) return false;
    setPan({ x: el.clientWidth / 2 - (n.x + n.w / 2) * s, y: el.clientHeight / 2 - (n.y + n.h / 2) * s });
    return true;
  };
  // Reset to 1:1 — centered on the selected node when there is one (so "100%"
  // zooms into what the user is focused on, not the diagram origin).
  const reset = () => {
    setScale(1);
    if (sel != null && centerOn(sel, 1)) return;
    setPan({ x: 24, y: 16 });
  };
  // Fit the whole diagram into the viewport; never upscale past 1:1 so a small
  // schema isn't blown up to fill the space.
  const fit = () => {
    const el = vpRef.current;
    if (!el) return;
    const pad = 40;
    const ns = clampScale(Math.min((el.clientWidth - pad * 2) / w, (el.clientHeight - pad * 2) / h, 1));
    setScale(ns);
    setPan({ x: (el.clientWidth - w * ns) / 2, y: (el.clientHeight - h * ns) / 2 });
  };

  // Pan to center a requested node (ERD search jump / table click), keeping the
  // current zoom so it's a pan rather than a jarring zoom change. Keyed on the
  // request object, so repeating the same node re-centers. `centerOn` is re-created
  // every render, so depending on it would re-center on every state change (a pan
  // included) and fight the user.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new focus request may re-center
  useEffect(() => {
    if (focus != null) centerOn(focus.id, view.current.scale);
  }, [focus]);

  // Fit once on first mount so the whole diagram is visible on open; a density
  // change keeps the canvas mounted (positions update in place), so it does not
  // refit and the user's zoom/pan is preserved.
  // biome-ignore lint/correctness/useExhaustiveDependencies: fit is intentionally mount-only
  useEffect(() => {
    if (fitOnMount) fit();
  }, []);

  return (
    <div className="diagram-viewport" ref={vpRef} onPointerDown={onPointerDown}>
      <div
        className="diagram"
        style={{
          width: w,
          height: h,
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
          transformOrigin: "0 0",
        }}
      >
        {/* Decorative: the connections are lines with no text of their own, and
         *  both endpoints are readable DOM nodes rendered over this layer. */}
        <svg className="diagram-edges" width={w} height={Math.max(h, 1)} aria-hidden="true">
          {edges.map((e, i) => {
            const route = routeOf(e);
            const rel = Boolean(e.fromMarker || e.toMarker);
            const onMatch = matchIds == null || matchIds.has(e.from) || matchIds.has(e.to);
            const connected = hl != null && (e.from === hl || e.to === hl) && onMatch;
            const dim = !onMatch || (hl != null && !connected);
            const color = connected ? "var(--blue)" : rel ? "var(--purple)" : "var(--text-secondary)";
            const opacity = connected ? 1 : dim ? 0.1 : rel ? 0.7 : 0.4;
            const dash = e.dashed ? "5 4" : undefined;
            if (route) {
              return (
                <g key={i} opacity={opacity}>
                  <path
                    d={roundedPath(route)}
                    fill="none"
                    stroke={color}
                    strokeWidth={connected ? 2.2 : 1.5}
                    strokeDasharray={dash}
                  />
                </g>
              );
            }
            const g = geoms[i];
            if (!g) return null;
            return (
              <g key={i} opacity={opacity}>
                <path
                  d={roundedPath(g.pts)}
                  fill="none"
                  stroke={color}
                  strokeWidth={connected ? 2.2 : 1.5}
                  strokeDasharray={dash}
                />
                {e.fromMarker && (
                  <CrowsFoot
                    x={g.sx}
                    y={g.sy}
                    dir={g.sOut}
                    kind={e.fromMarker}
                    optional={e.fromOptional}
                    color={color}
                  />
                )}
                {e.toMarker && (
                  <CrowsFoot x={g.tx} y={g.ty} dir={g.tOut} kind={e.toMarker} optional={e.toOptional} color={color} />
                )}
                {e.label && (
                  <>
                    <rect
                      x={g.labelX - e.label.length * 3.6 - 4}
                      y={g.labelY - 8}
                      width={e.label.length * 7.2 + 8}
                      height={16}
                      rx={4}
                      fill="var(--bg-card)"
                      stroke={color}
                      strokeOpacity={0.5}
                    />
                    <text
                      x={g.labelX}
                      y={g.labelY + 4}
                      textAnchor="middle"
                      fontSize={10}
                      fill={connected ? "var(--blue)" : "var(--text-secondary)"}
                    >
                      {e.label}
                    </text>
                  </>
                )}
              </g>
            );
          })}
        </svg>
        <SelectionContext.Provider value={{ sel, hl, matchIds: matchIds ?? null, toggle, activate, setHover }}>
          {children}
        </SelectionContext.Provider>
      </div>
      <div className="diagram-controls">
        <button type="button" title="Fit to screen" onClick={fit}>
          <Maximize size={13} />
        </button>
        <button type="button" title="Zoom out" onClick={() => zoomAt(1 / 1.2)}>
          −
        </button>
        <button type="button" className="zoom-label" title="Reset view" onClick={reset}>
          {Math.round(scale * 100)}%
        </button>
        <button type="button" title="Zoom in" onClick={() => zoomAt(1.2)}>
          +
        </button>
      </div>
    </div>
  );
}

/** A node on the canvas. It is a real <button> so it can be tabbed to and the
 *  selection reads out; the two pointer gestures keep their keyboard twins —
 *  Space selects (the button's own activation) and Enter opens, the way a
 *  double-click does. */
export function DiagramNode({ place, children }: { place: Placed; children: ReactNode }) {
  const { sel, matchIds, toggle, activate, setHover } = useContext(SelectionContext);
  const cls = ["diagram-node"];
  if (sel === place.id) cls.push("sel");
  if (matchIds != null) cls.push(matchIds.has(place.id) ? "match" : "dim");
  return (
    <button
      type="button"
      data-node={place.id}
      className={cls.join(" ")}
      style={{ left: place.x, top: place.y, width: place.w }}
      aria-pressed={sel === place.id}
      onClick={(e) => {
        e.stopPropagation();
        toggle(place.id);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        activate(place.id);
      }}
      onKeyDown={(e) => {
        if (e.key !== "Enter") return;
        // Enter opens instead of falling through to the button's click.
        e.preventDefault();
        e.stopPropagation();
        activate(place.id);
      }}
      onMouseEnter={() => setHover(place.id)}
      onMouseLeave={() => setHover(null)}
    >
      {children}
    </button>
  );
}
