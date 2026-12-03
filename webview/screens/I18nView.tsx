import { useMemo, useState } from "react";
import { Languages, CheckCircle2, TriangleAlert, FileWarning } from "lucide-react";
import type { ScreenProps } from "../screens";
import { ScreenFrame, SearchBox, Skeleton, ErrorState, Notice } from "../ui";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";

// Shapes mirror src/i18n-catalog.ts (the host's pure catalog model).
interface CatalogLocale {
  locale: string;
  files: string[];
  keyCount: number;
  missing: string[];
  error?: string;
}
interface I18nCatalog {
  dir: string;
  locales: CatalogLocale[];
  totalKeys: number;
}

export function I18nView({ screen, tabs, context }: ScreenProps) {
  const state = useAsync(() => request<{ catalogs: I18nCatalog[]; truncated: boolean }>("i18n.list"), []);
  const catalogs = state.status === "ready" ? state.data.catalogs : [];
  const [picked, setPicked] = useState<string | null>(null);
  const active = catalogs.find((c) => c.dir === picked) ?? catalogs[0];

  const sidebar =
    catalogs.length > 1 ? (
      <>
        <div className="side-cat">{t("i18n.catalogs")}</div>
        {catalogs.map((c) => {
          const missing = c.locales.reduce((n, l) => n + l.missing.length, 0);
          const broken = c.locales.filter((l) => l.error).length;
          return (
            <button
              type="button"
              key={c.dir}
              className={active?.dir === c.dir ? "side-item active" : "side-item"}
              data-i18n-cat={c.dir}
              onClick={() => setPicked(c.dir)}
            >
              <span className="side-item-name mono">{c.dir}</span>
              <span className="side-meta">
                <span className="side-count">{t("i18n.locales.count", { n: c.locales.length })}</span>
                {(missing > 0 || broken > 0) && <span className="side-badge warn">⚠ {missing + broken}</span>}
              </span>
            </button>
          );
        })}
      </>
    ) : undefined;

  return (
    <ScreenFrame screen={screen} tabs={tabs} context={context} sidebar={sidebar}>
      {state.status === "loading" && <Skeleton variant="cards" rows={3} />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && catalogs.length === 0 && (
        <Notice icon={Languages} color="teal" title={t("i18n.empty.title")} message={t("i18n.empty.hint")} />
      )}
      {state.status === "ready" && active && (
        <CatalogView key={active.dir} catalog={active} truncated={state.data.truncated} />
      )}
    </ScreenFrame>
  );
}

function CatalogView({ catalog, truncated }: { catalog: I18nCatalog; truncated: boolean }) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  // The search narrows missing keys (the actionable list); locale panels with
  // no matching missing keys collapse to just their header.
  const locales = useMemo(
    () =>
      catalog.locales.map((l) => ({
        ...l,
        shown: q ? l.missing.filter((k) => k.toLowerCase().includes(q)) : l.missing,
      })),
    [catalog, q],
  );
  const totalMissing = catalog.locales.reduce((n, l) => n + l.missing.length, 0);
  const broken = catalog.locales.filter((l) => l.error);
  const clean = totalMissing === 0 && broken.length === 0;

  return (
    <div className="i18n-main">
      <div className="list-toolbar">
        <SearchBox placeholder={t("i18n.search")} value={query} onChange={setQuery} />
        <span className="list-toolbar-count">
          {t("i18n.summary", { keys: catalog.totalKeys, locales: catalog.locales.length })}
        </span>
        <span className="spacer" />
        <span className="mono muted">{catalog.dir}</span>
      </div>
      {truncated && (
        <div className="pkg-partial" title={t("i18n.truncated.hint")}>
          <TriangleAlert size={13} />
          <span>{t("i18n.truncated")}</span>
        </div>
      )}
      {clean && (
        <Notice
          icon={CheckCircle2}
          color="green"
          title={t("i18n.clean.title")}
          message={t("i18n.clean.hint", { keys: catalog.totalKeys, locales: catalog.locales.length })}
        />
      )}
      {locales.map((l) => (
        <LocalePanel key={l.locale} locale={l} query={q} />
      ))}
    </div>
  );
}

function LocalePanel({ locale, query }: { locale: CatalogLocale & { shown: string[] }; query: string }) {
  // Per-locale panel: header always shows the parity verdict; the body lists
  // the missing keys in full (no clamping — they are the actionable output).
  return (
    <div className="panel" data-i18n-locale={locale.locale}>
      <div className="panel-header">
        <Languages size={16} color="var(--teal)" />
        <span className="name mono">{locale.locale}</span>
        <span className="muted" style={{ fontSize: 11 }}>
          {t("i18n.keys.count", { n: locale.keyCount })}
        </span>
        <span className="spacer" />
        {locale.error ? (
          <span className="i18n-badge broken">
            <FileWarning size={12} /> {t("i18n.parse.badge")}
          </span>
        ) : locale.missing.length > 0 ? (
          <span className="i18n-badge missing">⚠ {t("i18n.missing.count", { n: locale.missing.length })}</span>
        ) : (
          <span className="i18n-badge ok">✓ {t("i18n.missing.none")}</span>
        )}
      </div>
      {locale.error && (
        <div className="i18n-error">
          <TriangleAlert size={13} />
          <span>{t("i18n.parse.error", { error: locale.error })}</span>
        </div>
      )}
      {!locale.error && locale.shown.length > 0 && (
        <div className="i18n-keys">
          {locale.shown.map((k) => (
            <div key={k} className="i18n-key mono">
              {k}
            </div>
          ))}
        </div>
      )}
      {!locale.error && query !== "" && locale.missing.length > 0 && locale.shown.length === 0 && (
        <div className="i18n-error muted-row">
          <span className="muted">{t("i18n.noMatch", { query })}</span>
        </div>
      )}
    </div>
  );
}
