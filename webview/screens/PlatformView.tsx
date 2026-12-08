import { useState } from "react";
import type { ReactNode } from "react";
import { Cloud, Clock, Globe, KeyRound, Lock, Eye, EyeOff } from "lucide-react";
import type { ScreenProps, Semantic } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice } from "../ui";
import { request } from "../bridge";
import { isTrusted } from "../config";
import { useAsync } from "../useAsync";
import { t, cronHuman } from "../i18n";

import type { Platform, BindingKind, WorkerSecret, PlatformEnv, PlatformConfig } from "../platform-view";

const PLATFORM_COLOR: Record<Platform, Semantic> = { cloudflare: "orange", vercel: "slate", fly: "purple" };
// Teal/slate have no `--<color>-bg` token, so fall back to the neutral badge bg.
const badgeStyle = (color: Semantic) => ({
  background: `var(--${color}-bg, var(--bg-badge))`,
  color: `var(--${color})`,
});
const KIND_COLOR: Record<BindingKind, Semantic> = {
  database: "blue",
  hyperdrive: "blue",
  bucket: "purple",
  "durable-object": "purple",
  ai: "purple",
  vectorize: "purple",
  kv: "teal",
  mount: "teal",
  queue: "orange",
  "queue-consumer": "orange",
  service: "green",
  other: "slate",
};

export function PlatformView({ screen, tabs }: ScreenProps) {
  const state = useAsync(() => request<{ configs: PlatformConfig[] }>("platform.list"), []);
  const configs = state.status === "ready" ? state.data.configs : [];
  const [picked, setPicked] = useState<string | null>(null);
  const active = (picked && configs.find((c) => c.file === picked)) || configs[0] || null;

  const sidebar =
    configs.length > 1 ? (
      <>
        <div className="side-cat">{t("platform.configs")}</div>
        {configs.map((c) => (
          <button
            type="button"
            className={c.file === active?.file ? "side-item active" : "side-item"}
            data-config={c.file}
            key={c.file}
            onClick={() => setPicked(c.file)}
          >
            <Cloud
              size={14}
              color={c.file === active?.file ? `var(--${PLATFORM_COLOR[c.platform]})` : "var(--text-secondary)"}
            />
            <span className="stack">
              <span className="side-item-name">{c.service}</span>
              <span className="sub">{t(`platform.platform.${c.platform}`)}</span>
            </span>
          </button>
        ))}
      </>
    ) : undefined;

  return (
    <ScreenFrame screen={screen} tabs={tabs} sidebar={sidebar}>
      {state.status === "loading" && <Skeleton variant="cards" rows={3} />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && configs.length === 0 && (
        <Notice icon={Cloud} color="blue" title={t("platform.empty.title")} message={t("platform.empty.hint")} />
      )}
      {state.status === "ready" && active && <ConfigView config={active} />}
    </ScreenFrame>
  );
}

function ConfigView({ config }: { config: PlatformConfig }) {
  const multiEnv = config.environments.length > 1;
  return (
    <div className="plat-main">
      <div className="plat-head">
        <span className="plat-badge" style={badgeStyle(PLATFORM_COLOR[config.platform])}>
          {t(`platform.platform.${config.platform}`)}
        </span>
        <span className="plat-service">{config.service}</span>
        {config.runtime && (
          <span className="plat-runtime" title={t("platform.runtime")}>
            {config.runtime}
          </span>
        )}
        <span className="plat-file mono">{config.file}</span>
      </div>
      {config.environments.map((env) => (
        <EnvSection key={env.name} env={env} showHeader={multiEnv} platform={config.platform} />
      ))}
    </div>
  );
}

function EnvSection({ env, showHeader, platform }: { env: PlatformEnv; showHeader: boolean; platform: Platform }) {
  const secrets = env.secrets ?? [];
  const empty =
    env.bindings.length === 0 &&
    env.routes.length === 0 &&
    env.crons.length === 0 &&
    env.vars.length === 0 &&
    secrets.length === 0;
  return (
    <div className="plat-env">
      {showHeader && <div className="plat-env-head">{env.name}</div>}
      {empty && <div className="plat-env-empty">{t("platform.env.empty")}</div>}
      {env.bindings.length > 0 && (
        <Panel title={t("platform.bindings")}>
          {env.bindings.map((b, i) => (
            <div className="plat-row" key={`${b.kind}-${b.name}-${i}`}>
              <span className="plat-kind" style={badgeStyle(KIND_COLOR[b.kind])}>
                {t(`platform.kind.${b.kind}`)}
              </span>
              <span className="plat-name mono">{b.name}</span>
              {b.target && <span className="plat-arrow">→</span>}
              {b.target && <span className="plat-target mono">{b.target}</span>}
            </div>
          ))}
        </Panel>
      )}
      {env.routes.length > 0 && (
        <Panel title={t("platform.routes")}>
          {env.routes.map((r, i) => (
            <div className="plat-row" key={i}>
              <Globe size={12} color="var(--green)" />
              <span className="plat-name mono">{r.pattern}</span>
              {r.detail && <span className="plat-target">{r.detail}</span>}
            </div>
          ))}
        </Panel>
      )}
      {env.crons.length > 0 && (
        <Panel title={t("platform.crons")}>
          {env.crons.map((c, i) => {
            // Show the human phrase ("Daily at 03:00") + the raw expression; when
            // it matches no common shape cronHuman returns the raw expr unchanged,
            // so don't repeat it. Platform cron triggers run in UTC.
            const human = cronHuman(c);
            const pretty = human !== c;
            return (
              <div className="plat-row" key={i}>
                <Clock size={12} color="var(--teal)" />
                <span className={pretty ? "plat-name" : "plat-name mono"}>{human}</span>
                {pretty && <span className="plat-target mono">{c}</span>}
                <span className="plat-cron-utc" title={t("platform.crons.utcHint")}>
                  {t("platform.crons.utc")}
                </span>
              </div>
            );
          })}
        </Panel>
      )}
      {env.vars.length > 0 && (
        <Panel title={t("platform.vars")}>
          {env.vars.map(([k, v]) => (
            <div className="plat-row" key={k}>
              <KeyRound size={12} color="var(--text-secondary)" />
              <span className="plat-name mono">{k}</span>
              <span className="plat-arrow">=</span>
              <span className="plat-target mono">{v}</span>
            </div>
          ))}
        </Panel>
      )}
      {secrets.length > 0 && (
        <div className="panel plat-group">
          <div className="panel-header">
            <span className="name">{t("platform.secrets")}</span>
          </div>
          <table className="plat-secrets">
            <thead>
              <tr>
                <th>{t("platform.secrets.col.name")}</th>
                <th>{t("platform.secrets.col.template")}</th>
                <th>{t("platform.secrets.col.local")}</th>
                <th>{t("platform.secrets.col.remote")}</th>
              </tr>
            </thead>
            <tbody>
              {secrets.map((s) => (
                <SecretRow key={s.name} secret={s} platform={platform} />
              ))}
            </tbody>
          </table>
          <div className="plat-hint">
            {t("platform.secrets.hint", { platform: t(`platform.platform.${platform}`) })}
          </div>
        </div>
      )}
    </div>
  );
}

// One secret = where its value lives (template declaration / local dev value /
// remote production store) and which of those is readable here. The remote/production
// value is always unreadable — encrypted on the deploy target, no auth here — so that
// column is a constant honest "not shown", never a checkmark.
function SecretRow({ secret, platform }: { secret: WorkerSecret; platform: Platform }) {
  const [shown, setShown] = useState(false);
  const platformName = t(`platform.platform.${platform}`);
  return (
    <tr>
      <td className="mono plat-secret-name">{secret.name}</td>
      <td className="plat-cell">
        {secret.inTemplate ? <span className="plat-yes">✓</span> : <span className="plat-no">—</span>}
      </td>
      <td className="plat-cell">
        {secret.inLocal && !isTrusted() ? (
          // Untrusted: the host sends the name only, so there is nothing to reveal.
          <span className="plat-secret-val mono" title={t("platform.secrets.local.untrusted")}>
            •••••••• <Lock size={11} />
          </span>
        ) : secret.inLocal ? (
          <span className="plat-secret-val mono">
            {shown ? secret.value || "—" : "••••••••"}
            <button
              type="button"
              className="icon-btn"
              title={shown ? t("env.hide") : t("env.reveal")}
              onClick={() => setShown((s) => !s)}
            >
              {shown ? <EyeOff size={12} /> : <Eye size={12} />}
            </button>
          </span>
        ) : (
          <span className="plat-no">—</span>
        )}
      </td>
      <td className="plat-cell plat-remote" title={t("platform.secrets.remote.hint", { platform: platformName })}>
        <Lock size={11} /> {t("platform.secrets.remote.hidden")}
      </td>
    </tr>
  );
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="panel plat-group">
      <div className="panel-header">
        <span className="name">{title}</span>
      </div>
      <div className="plat-rows">{children}</div>
    </div>
  );
}
