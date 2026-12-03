import {
  Component,
  useState,
  type ReactNode,
  type MouseEvent as ReactMouseEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { LucideIcon } from "lucide-react";
import { Search, TriangleAlert, Database, ChevronDown, Wrench, Braces, RotateCcw } from "lucide-react";
import { ConnIcon } from "./logos";
import type { Area, Screen, Semantic } from "./screens";
import { DOMAINS } from "./screens";
import { t, screenLabel, areaLabel, tabLabel, domainLabel } from "./i18n";
import { SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, clampSidebarWidth, nextSidebarWidth } from "./sidebar-width";

export function IconWrap({
  icon: Icon,
  color,
  size = 40,
  iconSize = 18,
}: {
  icon: LucideIcon;
  color: Semantic;
  size?: number;
  iconSize?: number;
}) {
  return (
    <span
      className="icon-wrap"
      style={{ width: size, height: size, background: `var(--${color}-bg)`, color: `var(--${color})` }}
    >
      <Icon size={iconSize} />
    </span>
  );
}

export function StatCard({
  icon,
  color,
  value,
  label,
}: {
  icon: LucideIcon;
  color: Semantic;
  value: ReactNode;
  label: string;
}) {
  return (
    <div className="stat-card">
      <IconWrap icon={icon} color={color} />
      <div>
        <div className="stat-value">{value}</div>
        <div className="stat-label">{label}</div>
      </div>
    </div>
  );
}

export function StatusBadge({ color, label }: { color: Semantic; label: string }) {
  return (
    <span className="badge" style={{ background: `var(--${color}-bg)`, color: `var(--${color})` }}>
      <span className="dot" style={{ background: `var(--${color})` }} />
      {label}
    </span>
  );
}

/** Search input. Controlled when `value`/`onChange` are passed (real filtering);
 *  otherwise a plain decorative field. */
export function SearchBox({
  placeholder,
  value,
  onChange,
}: {
  placeholder: string;
  value?: string;
  onChange?: (v: string) => void;
}) {
  return (
    <div className="search">
      <Search size={14} />
      <input
        placeholder={placeholder}
        value={value}
        onChange={onChange ? (e) => onChange(e.target.value) : undefined}
      />
    </div>
  );
}

/** Vertical stack filling the content area, for screens that pin a ListFooter
 *  to the bottom: with short content the footer is pushed to the lower edge
 *  (margin-top:auto), with tall content it sticks while scrolling. */
export function ScreenStack({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={className ? `screen-stack ${className}` : "screen-stack"}>{children}</div>;
}

/** Sticky bottom bar spanning the content area — the lower-edge counterpart of
 *  `.list-toolbar`. Must be the last child of a ScreenStack. */
export function ListFooter({ children }: { children: ReactNode }) {
  return <div className="list-footer">{children}</div>;
}

/** Activity bar: a labeled nav of areas grouped under domain headers. */
export function ActivityBar({
  areas,
  activeId,
  onSelect,
  settings,
  settingsActive,
  onSettings,
  onManageTools,
  toolsActive,
}: {
  areas: Area[];
  activeId: string;
  onSelect: (id: string) => void;
  settings?: Screen;
  settingsActive?: boolean;
  onSettings?: () => void;
  onManageTools?: () => void;
  toolsActive?: boolean;
}) {
  // Variables (env) is always-on / foundational, so it's pinned to the bottom
  // with the utility actions (above manage-tools) rather than in a domain group.
  const envArea = areas.find((a) => a.id === "env");
  const groups = DOMAINS.map((d) => ({
    domain: d,
    items: areas.filter((a) => a.domain === d && a.id !== "env"),
  })).filter((g) => g.items.length);
  const SettingsIcon = settings?.icon;
  const EnvIcon = envArea?.icon;
  return (
    <nav className="activity-bar">
      {groups.map(({ domain, items }) => (
        <div className="activity-group" key={domain}>
          <div className="activity-cat">{domainLabel(domain)}</div>
          {items.map((a) => {
            const Icon = a.icon;
            const active = !settingsActive && a.id === activeId;
            return (
              <button
                type="button"
                key={a.id}
                data-area={a.id}
                className={active ? "activity-item active" : "activity-item"}
                onClick={() => onSelect(a.id)}
                style={active ? { color: `var(--${a.color})` } : undefined}
              >
                <Icon size={16} />
                <span>{areaLabel(a.id)}</span>
              </button>
            );
          })}
        </div>
      ))}
      {/* Bottom: Variables (always-on), then manage tools, then app settings. */}
      <div className="activity-group activity-bottom">
        {envArea && EnvIcon && (
          <button
            type="button"
            data-area={envArea.id}
            className={!settingsActive && envArea.id === activeId ? "activity-item active" : "activity-item"}
            onClick={() => onSelect(envArea.id)}
            style={!settingsActive && envArea.id === activeId ? { color: `var(--${envArea.color})` } : undefined}
          >
            <EnvIcon size={16} />
            <span>{areaLabel(envArea.id)}</span>
          </button>
        )}
        {onManageTools && (
          <button
            type="button"
            data-manage-tools
            className={toolsActive ? "activity-item active" : "activity-item"}
            onClick={onManageTools}
          >
            <Wrench size={16} />
            <span>{t("tool.manage")}</span>
          </button>
        )}
        {settings && onSettings && SettingsIcon && (
          <button
            type="button"
            data-settings
            className={settingsActive ? "activity-item active" : "activity-item"}
            onClick={onSettings}
            style={settingsActive ? { color: `var(--${settings.color})` } : undefined}
          >
            <SettingsIcon size={16} />
            <span>{areaLabel(settings.id)}</span>
          </button>
        )}
      </div>
    </nav>
  );
}

/** Tabs for a multi-facet area (e.g. Database: Data / Schema / Migrations). */
export function TabStrip({
  tabs,
  activeId,
  onSelect,
}: {
  tabs: Screen[];
  activeId: string;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="tab-strip">
      {tabs.map((tb) => {
        const Icon = tb.icon;
        const active = tb.id === activeId;
        return (
          <button
            type="button"
            key={tb.id}
            data-tab={tb.id}
            className={active ? "tab active" : "tab"}
            onClick={() => onSelect(tb.id)}
          >
            <Icon size={13} /> {tabLabel(tb.id)}
          </button>
        );
      })}
    </div>
  );
}

/** Area-level context shown in the top bar (e.g. the Database connection switcher).
 *  The leading badge shows the active connection's engine + hosting provider. */
export function ConnSwitcher({
  connections,
  value,
  onChange,
}: {
  connections: Array<{ name: string; kind?: string; provider?: string; live?: boolean }>;
  value?: string;
  onChange: (name: string) => void;
}) {
  const active = connections.find((c) => c.name === value) ?? connections[0];
  // The visible badge/name/chevron are static; a transparent <select> overlays the
  // whole control so a click anywhere (not just the text) opens the native dropdown
  // — a <label> doesn't open a <select> the way it toggles a checkbox.
  return (
    <div className="conn-switcher">
      {active ? <ConnIcon kind={active.kind} provider={active.provider} /> : <Database size={14} />}
      <span className="conn-switcher-name">{active?.name ?? value ?? ""}</span>
      {/* A connection that resolves to nothing connectable (its ${VAR} are unset)
          shows sample data, not this DB — flag it so the whole area isn't mistaken
          for real data (the same honesty as the Migrations tab's sample badge). */}
      {active?.live === false && (
        <span className="conn-sample" title={t("connection.sample.hint")}>
          {t("connection.sample")}
        </span>
      )}
      <ChevronDown size={13} />
      <select
        className="conn-switcher-select"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={tabLabel("connection")}
      >
        {connections.map((c) => (
          <option key={c.name} value={c.name}>
            {c.name}
          </option>
        ))}
      </select>
    </div>
  );
}

/** The list sidebar (table list etc.), with a drag handle on its right edge so the
 *  user can widen it for long table names. The width is per-screen and persisted
 *  to localStorage (`storageKey`) so it survives reloads. The handle is a sibling
 *  flex item overlaid on the sidebar's edge — it isn't inside the scrolling aside,
 *  so it stays full-height and isn't clipped by the list's overflow. */
function ResizableSidebar({ storageKey, children }: { storageKey: string; children: ReactNode }) {
  const lsKey = `bs.sidebar.${storageKey}`;
  const [width, setWidth] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem(lsKey));
      return v >= SIDEBAR_MIN && v <= SIDEBAR_MAX ? v : SIDEBAR_DEFAULT;
    } catch {
      return SIDEBAR_DEFAULT;
    }
  });
  const persist = (w: number) => {
    try {
      localStorage.setItem(lsKey, String(w));
    } catch {
      /* webview without storage */
    }
  };
  const onDown = (e: ReactMouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    let finalW = startW;
    const onMove = (me: MouseEvent) => {
      finalW = clampSidebarWidth(startW + (me.clientX - startX));
      setWidth(finalW);
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.classList.remove("resizing-col");
      persist(finalW);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    document.body.classList.add("resizing-col");
  };
  // Keyboard equivalent of the drag: arrows nudge the edge (Shift for a coarser
  // jump), Home/End go straight to the limits.
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const next = nextSidebarWidth(e.key, width, e.shiftKey);
    if (next === null) return;
    e.preventDefault();
    setWidth(next);
    persist(next);
  };
  return (
    <>
      <aside className="screen-sidebar" style={{ width }}>
        {children}
      </aside>
      {/* A separator that takes focus is a window splitter, so it reports its
       *  position with aria-value* and answers the arrow keys. <hr> is the
       *  element that carries role="separator" natively. */}
      <hr
        className="sidebar-resize"
        data-sidebar-resize
        aria-orientation="vertical"
        aria-label={t("shell.sidebar.resize")}
        aria-valuenow={width}
        aria-valuemin={SIDEBAR_MIN}
        aria-valuemax={SIDEBAR_MAX}
        tabIndex={0}
        onMouseDown={onDown}
        onKeyDown={onKeyDown}
      />
    </>
  );
}

/** Shared chrome for every screen (design-system §4.1): top bar + optional sidebar + main.
 *  In a multi-tab area `tabs` is a <TabStrip> that replaces the title; `context`
 *  is area-level chrome (e.g. the connection switcher). No leading icon — the
 *  active area is already shown in the activity bar. */
export function ScreenFrame({
  screen,
  context,
  tabs,
  actions,
  sidebar,
  detail,
  children,
}: {
  screen: Screen;
  context?: ReactNode;
  tabs?: ReactNode;
  actions?: ReactNode;
  sidebar?: ReactNode;
  detail?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="workbench">
      <div className="topbar">
        {context}
        {tabs ?? <span className="title">{screenLabel(screen.id)}</span>}
        <span className="spacer" />
        <div className="actions">{actions}</div>
      </div>
      <div className="body">
        {sidebar && <ResizableSidebar storageKey={screen.id}>{sidebar}</ResizableSidebar>}
        <main className="main">{children}</main>
        {detail && <aside className="detail-sidebar">{detail}</aside>}
      </div>
    </div>
  );
}

/** Centered icon + title + message — the base for empty/error/unbuilt states.
 *  `children` is an optional slot under the message for a state's own detail and
 *  actions (the crash state puts its cause line and reload button there). */
export function Notice({
  icon: Icon,
  color,
  title,
  message,
  children,
}: {
  icon: LucideIcon;
  color: Semantic;
  title: string;
  message?: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      <span className="empty-icon" style={{ background: `var(--${color}-bg)`, color: `var(--${color})` }}>
        <Icon size={28} />
      </span>
      <h3>{title}</h3>
      {message && <p>{message}</p>}
      {children}
    </div>
  );
}

/** Placeholder for screens that follow the design but aren't built yet. */
export function EmptyState({ screen }: { screen: Screen }) {
  return (
    <Notice icon={screen.icon} color={screen.color} title={screenLabel(screen.id)} message={t("empty.unimplemented")} />
  );
}

/** Error state — never silent; always shows the cause and stays recoverable. */
export function ErrorState({ message }: { message: string }) {
  return <Notice icon={TriangleAlert} color="red" title={t("state.error")} message={message} />;
}

/** Keeps one screen's bugs inside that screen. A screen that throws while
 *  rendering is replaced by the Error state of the UI Stack — what happened, that
 *  the other screens are unaffected, the one-line cause, and a way to try again —
 *  while the activity bar and every other screen stay usable.
 *
 *  Give it a `key` that identifies the screen: navigating away then remounts it,
 *  so the next screen to occupy the slot renders fresh instead of inheriting the
 *  error. React only catches what a component throws while rendering; a callback
 *  or a rejected promise still has to handle its own failure (`ErrorState`).
 *
 *  `screen`/`tabs`/`context` are the crashed screen's framing. Passing them keeps
 *  the top bar and the area's tab strip up, so the user can move to a sibling tab
 *  from the error itself; leave them out for a screen that frames itself (Tools). */
export class ScreenBoundary extends Component<
  { screen?: Screen; tabs?: ReactNode; context?: ReactNode; children: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    const { error } = this.state;
    const { screen, tabs, context, children } = this.props;
    if (!error) return children;
    // The message names what broke; the stack stays in the console, where React
    // already logged it with the component that threw.
    const body = (
      <div className="screen-error" data-screen-error>
        <Notice icon={TriangleAlert} color="red" title={t("state.crashed.title")} message={t("state.crashed.hint")}>
          {error.message && <code>{error.message}</code>}
          <button type="button" className="btn" onClick={() => this.setState({ error: null })}>
            <RotateCcw size={13} /> {t("state.crashed.retry")}
          </button>
        </Notice>
      </div>
    );
    return screen ? (
      <ScreenFrame screen={screen} tabs={tabs} context={context}>
        {body}
      </ScreenFrame>
    ) : (
      <div className="workbench">
        <div className="body">
          <main className="main">{body}</main>
        </div>
      </div>
    );
  }
}

/** Labeled text input for the Add/config forms (Database, Containers, Migrations). */
/** Env var names grouped by file, for the connection form's `${file::VAR}` picker. */
export interface VarGroup {
  file: string;
  names: string[];
}

/** Labeled text input. When `vars` is given, a `{}` button opens a picker that
 *  inserts a file-scoped reference `${file::VAR}` (grouped by env file), so a
 *  field can hold a plaintext value or point at a specific dotenv variable —
 *  the secret stays in the env file, never in .backend.yml. */
export function Field({
  label,
  value,
  onChange,
  placeholder,
  hint,
  vars,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  hint?: string;
  vars?: VarGroup[];
}) {
  const [open, setOpen] = useState(false);
  const pick = (file: string, name: string) => {
    onChange(`\${${file}::${name}}`);
    setOpen(false);
  };
  return (
    // Escape dismisses the picker. The backdrop below only catches pointers, so
    // without this a keyboard user could open the picker and not get out of it.
    <label
      className="add-field"
      onKeyDown={(e) => {
        if (open && e.key === "Escape") {
          e.preventDefault();
          setOpen(false);
        }
      }}
    >
      <span className="add-field-label">{label}</span>
      <div className="add-field-input">
        <input
          className={vars ? "has-var" : undefined}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          spellCheck={false}
        />
        {vars && (
          <button
            type="button"
            className={`add-field-var${open ? " active" : ""}`}
            title={t("tool.db.varPicker")}
            aria-label={t("tool.db.varPicker")}
            data-var-toggle
            onClick={() => setOpen((o) => !o)}
          >
            <Braces size={13} />
          </button>
        )}
        {open && vars && (
          <>
            <button
              type="button"
              className="add-field-backdrop"
              aria-hidden="true"
              tabIndex={-1}
              onClick={() => setOpen(false)}
            />
            <div className="var-pop" data-var-pop>
              {vars.length > 0 ? (
                vars.map((g) => (
                  <div className="var-pop-group" key={g.file}>
                    <div className="var-pop-file mono">{g.file}</div>
                    {g.names.length > 0 ? (
                      g.names.map((n) => (
                        <button type="button" className="var-pop-item mono" key={n} onClick={() => pick(g.file, n)}>
                          {n}
                        </button>
                      ))
                    ) : (
                      <div className="var-pop-empty">{t("tool.db.varPicker.noVars")}</div>
                    )}
                  </div>
                ))
              ) : (
                <div className="var-pop-empty">{t("tool.db.varPicker.empty")}</div>
              )}
            </div>
          </>
        )}
      </div>
      {hint && <span className="add-field-hint">{hint}</span>}
    </label>
  );
}

/** Labeled select for the Add/config forms. */
export function SelectField({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: string[];
}) {
  return (
    <label className="add-field">
      <span className="add-field-label">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Loading skeleton (design-system §UI Stack) for table-shaped content. */
/** Loading placeholder whose shape matches the content it stands in for, so the
 *  wait reads as "this view is coming" rather than a generic table everywhere:
 *  - `rows`    flat bars (tables / lists)
 *  - `panel`   one card with a header + key/value lines (Connection)
 *  - `cards`   several grouped cards (Settings / Env / Migrations)
 *  - `diagram` node blocks on a canvas (ERD / Infra) */
export function Skeleton({
  variant = "rows",
  rows = 6,
}: {
  variant?: "rows" | "panel" | "cards" | "diagram";
  rows?: number;
}) {
  if (variant === "diagram") {
    return (
      <div className="skeleton skeleton-diagram" aria-busy="true">
        {Array.from({ length: 4 }).map((_, i) => (
          <div className="skeleton-node" key={i} />
        ))}
      </div>
    );
  }
  if (variant === "panel" || variant === "cards") {
    const cards = variant === "cards" ? 2 : 1;
    return (
      <div className="skeleton skeleton-panels" aria-busy="true">
        {Array.from({ length: cards }).map((_, c) => (
          <div className="skeleton-card" key={c}>
            <div className="skeleton-card-head" />
            <div className="skeleton-card-body">
              {Array.from({ length: rows }).map((_, i) => (
                <div className="skeleton-line" key={i} />
              ))}
            </div>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="skeleton" aria-busy="true">
      {Array.from({ length: rows }).map((_, i) => (
        <div className="skeleton-row" key={i} />
      ))}
    </div>
  );
}
