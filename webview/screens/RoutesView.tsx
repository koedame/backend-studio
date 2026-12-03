import { useEffect, useMemo, useState } from "react";
import { Route as RouteIcon, FileCode, Globe, TriangleAlert } from "lucide-react";
import type { ScreenProps } from "../screens";
import { ScreenFrame, SearchBox, Skeleton, ErrorState, Notice, StatusBadge } from "../ui";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";

// Shapes mirror src/routes.ts (the host's pure route model).
interface RenderDecl {
  mode: "static" | "dynamic" | "isr" | "default";
  revalidate?: number;
  client?: boolean;
  edge?: boolean;
  source: string;
}
interface RouteWarning {
  code: string;
  vars: Record<string, string>;
}
interface RouteItem {
  path: string;
  kind: "page" | "api";
  file: string;
  methods: string[];
  methodsKnown: boolean;
  render?: RenderDecl;
  warnings: RouteWarning[];
}
interface RouterInstance {
  router: string;
  framework: string;
  dir: string;
  routes: RouteItem[];
  truncated: boolean;
}

/** Human router name — product names, identical across locales. */
const ROUTER_LABEL: Record<string, string> = {
  "next-app": "Next.js · App Router",
  "next-pages": "Next.js · Pages Router",
  sveltekit: "SvelteKit",
  nuxt: "Nuxt",
  astro: "Astro",
  remix: "Remix",
  "react-router": "React Router",
  hono: "Hono",
  openapi: "OpenAPI",
};

function routerLabel(inst: RouterInstance): string {
  return ROUTER_LABEL[inst.router] ?? inst.router;
}

export function RoutesView({ screen, tabs, context }: ScreenProps) {
  const state = useAsync(() => request<{ routers: RouterInstance[] }>("routes.list"), []);
  const routers = state.status === "ready" ? state.data.routers : [];
  const [picked, setPicked] = useState<string | null>(null);
  const active = routers.find((r) => `${r.router}:${r.dir}` === picked) ?? routers[0];

  // Selection docks the detail panel in the ScreenFrame's right slot; reset it
  // when the active router changes.
  const [selected, setSelected] = useState<RouteItem | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the active router is the reset trigger, not a capture
  useEffect(() => {
    setSelected(null);
  }, [active?.router, active?.dir]);

  const sidebar =
    routers.length > 1 ? (
      <>
        <div className="side-cat">{t("routes.routers")}</div>
        {routers.map((r) => {
          const key = `${r.router}:${r.dir}`;
          const isActive = active != null && `${active.router}:${active.dir}` === key;
          return (
            <button
              type="button"
              key={key}
              className={isActive ? "side-item active" : "side-item"}
              data-router={key}
              onClick={() => setPicked(key)}
            >
              <span className="side-item-name">{routerLabel(r)}</span>
              <span className="side-meta">
                <span className="side-count mono">{r.dir}</span>
                <span className="side-count">{t("routes.count", { n: r.routes.length })}</span>
              </span>
            </button>
          );
        })}
      </>
    ) : undefined;

  const detail =
    active && selected ? (
      <RouteDetailPanel route={selected} inst={active} onClose={() => setSelected(null)} />
    ) : undefined;

  return (
    <ScreenFrame screen={screen} tabs={tabs} context={context} sidebar={sidebar} detail={detail}>
      {state.status === "loading" && <Skeleton variant="cards" rows={4} />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && routers.length === 0 && (
        <Notice icon={RouteIcon} color="green" title={t("routes.empty.title")} message={t("routes.empty.hint")} />
      )}
      {state.status === "ready" && active && (
        <RouterView key={`${active.router}:${active.dir}`} inst={active} selected={selected} onSelect={setSelected} />
      )}
    </ScreenFrame>
  );
}

function RouterView({
  inst,
  selected,
  onSelect,
}: {
  inst: RouterInstance;
  selected: RouteItem | null;
  onSelect: (r: RouteItem) => void;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const routes = useMemo(
    () => (q ? inst.routes.filter((r) => r.path.toLowerCase().includes(q)) : inst.routes),
    [inst, q],
  );
  const pages = routes.filter((r) => r.kind === "page");
  const apis = routes.filter((r) => r.kind === "api");

  return (
    <div className="routes-main">
      <div className="list-toolbar">
        <SearchBox placeholder={t("routes.search")} value={query} onChange={setQuery} />
        <span className="list-toolbar-count">{t("routes.shown", { n: routes.length, total: inst.routes.length })}</span>
        <span className="spacer" />
        <span className="routes-fw">
          {routerLabel(inst)} <span className="mono muted">{inst.dir}</span>
        </span>
      </div>
      {inst.truncated && (
        <div className="pkg-partial" title={t("routes.truncated.hint")}>
          <TriangleAlert size={13} />
          <span>{t("routes.truncated")}</span>
        </div>
      )}
      {routes.length === 0 &&
        (q ? (
          <Notice
            icon={RouteIcon}
            color="slate"
            title={t("routes.noMatch")}
            message={t("routes.noMatch.hint", { query })}
          />
        ) : (
          <Notice icon={RouteIcon} color="slate" title={t("routes.none.title")} message={t("routes.none.hint")} />
        ))}
      {pages.length > 0 && (
        <RoutePanel icon={FileCode} title={t("routes.pages")} items={pages} selected={selected} onSelect={onSelect} />
      )}
      {apis.length > 0 && (
        <RoutePanel icon={Globe} title={t("routes.api")} items={apis} selected={selected} onSelect={onSelect} />
      )}
    </div>
  );
}

function RoutePanel({
  icon: Icon,
  title,
  items,
  selected,
  onSelect,
}: {
  icon: typeof FileCode;
  title: string;
  items: RouteItem[];
  selected: RouteItem | null;
  onSelect: (r: RouteItem) => void;
}) {
  return (
    <div className="panel">
      <div className="panel-header">
        <Icon size={16} color="var(--green)" />
        <span className="name">{title}</span>
        <span className="spacer" />
        <span className="muted" style={{ fontSize: 11 }}>
          {t("routes.count", { n: items.length })}
        </span>
      </div>
      <table>
        <thead>
          <tr>
            <th>{t("routes.col.path")}</th>
            <th>{t("routes.col.info")}</th>
            <th>{t("routes.col.file")}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((r) => (
            // Code-defined routers register several routes from one file, so the
            // identity is file+path, not the file alone.
            <tr
              key={`${r.file} ${r.path}`}
              className={selected?.file === r.file && selected?.path === r.path ? "route-row selected" : "route-row"}
              data-route={r.path}
              onClick={() => onSelect(r)}
            >
              <td className="mono route-path">{r.path}</td>
              <td>
                <RouteChips route={r} />
              </td>
              <td className="mono muted route-file">{r.file}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Inline chips: methods (API) / render declaration (pages) / warnings. */
function RouteChips({ route }: { route: RouteItem }) {
  return (
    <span className="route-chips">
      {route.kind === "api" &&
        route.methods.map((m) => (
          <span key={m} className={`route-method m-${m.toLowerCase()}`}>
            {m}
          </span>
        ))}
      {route.kind === "api" && route.methods.length === 0 && !route.methodsKnown && (
        <span className="route-method unknown" title={t("routes.methods.unknown.hint")}>
          {t("routes.methods.unknown")}
        </span>
      )}
      {route.render && <RenderChip decl={route.render} />}
      {route.warnings.map((w, i) => (
        <span key={i} className="route-warn" title={t(`routes.warn.${w.code}`, w.vars)}>
          ⚠ {t(`routes.warn.${w.code}.short`)}
        </span>
      ))}
    </span>
  );
}

function RenderChip({ decl }: { decl: RenderDecl }) {
  const label =
    decl.mode === "isr" && decl.revalidate != null
      ? t("routes.render.isr.n", { n: decl.revalidate })
      : t(`routes.render.${decl.mode}`);
  const title = (decl.source ? `${decl.source} — ` : "") + t("routes.render.hint");
  return (
    <>
      <span className={`route-render rm-${decl.mode}`} title={title}>
        {label}
      </span>
      {decl.client && (
        <span className="route-render rm-client" title={t("routes.render.client.hint")}>
          {t("routes.render.client")}
        </span>
      )}
      {decl.edge && <span className="route-render rm-edge">Edge</span>}
    </>
  );
}

function RouteDetailPanel({ route, inst, onClose }: { route: RouteItem; inst: RouterInstance; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="pkg-detail">
      <div className="pkg-detail-head">
        <RouteIcon size={14} color="var(--green)" />
        <span className="pkg-detail-name mono">{route.path}</span>
        <StatusBadge color={route.kind === "api" ? "blue" : "green"} label={t(`routes.kind.${route.kind}`)} />
        <button type="button" className="pkg-detail-close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>
      <div className="pkg-detail-body">
        <dl className="pkg-detail-kv">
          <Kv k={t("routes.detail.file")} v={route.file} mono />
          <Kv k={t("routes.detail.framework")} v={routerLabel(inst)} />
          {route.kind === "api" && (
            <Kv
              k={t("routes.detail.methods")}
              v={
                route.methods.length ? route.methods.join(", ") : route.methodsKnown ? "—" : t("routes.methods.unknown")
              }
              mono={route.methods.length > 0}
            />
          )}
        </dl>
        {route.render && (
          <div className="route-detail-section">
            <h4>{t("routes.detail.render")}</h4>
            <div className="route-detail-render">
              <RenderChip decl={route.render} />
            </div>
            <p className="muted route-detail-note">
              {route.render.source
                ? t("routes.render.source", { source: route.render.source })
                : t("routes.render.none")}
            </p>
            <p className="muted route-detail-note">{t("routes.render.hint")}</p>
          </div>
        )}
        {route.warnings.length > 0 && (
          <div className="route-detail-section">
            <h4>{t("routes.detail.warnings")}</h4>
            {route.warnings.map((w, i) => (
              <div key={i} className="route-detail-warn">
                <TriangleAlert size={13} />
                <span>{t(`routes.warn.${w.code}`, w.vars)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Kv({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <>
      <dt>{k}</dt>
      <dd className={mono ? "mono" : undefined}>{v}</dd>
    </>
  );
}
