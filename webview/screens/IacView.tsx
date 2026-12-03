import { useState, type ReactNode } from "react";
import { Layers, Boxes, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ScreenProps, Semantic } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice, SearchBox } from "../ui";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";

// Mirrors src/iac.ts. Read-only view over declared Infrastructure-as-Code.
type IacTool = "terraform" | "cloudformation";
type IacMode = "managed" | "data" | "module";
interface IacResource {
  id: string;
  type: string;
  name: string;
  provider: string;
  mode: IacMode;
  dependsOn: string[];
}
interface IacVariable {
  name: string;
  type?: string;
  default?: string;
  description?: string;
}
interface IacOutput {
  name: string;
  value?: string;
  description?: string;
}
interface IacStack {
  tool: IacTool;
  name: string;
  file: string;
  resources: IacResource[];
  variables: IacVariable[];
  outputs: IacOutput[];
}

const PROVIDER_COLOR: Record<string, Semantic> = {
  aws: "orange",
  google: "blue",
  azure: "teal",
  kubernetes: "blue",
  helm: "blue",
  module: "purple",
  custom: "purple",
  cloudflare: "orange",
  github: "slate",
  datadog: "purple",
  docker: "blue",
};
export const providerColor = (p: string): Semantic => PROVIDER_COLOR[p] ?? "slate";
const PROVIDER_LABEL: Record<string, string> = {
  aws: "AWS",
  google: "Google Cloud",
  azure: "Azure",
  kubernetes: "Kubernetes",
  module: "Module",
  custom: "Custom",
  cloudflare: "Cloudflare",
  github: "GitHub",
};
export const providerLabel = (p: string): string => PROVIDER_LABEL[p] ?? (p ? p[0].toUpperCase() + p.slice(1) : p);
// Teal/slate have no `--<color>-bg` token, so fall back to the neutral badge bg.
const badgeStyle = (color: Semantic) => ({
  background: `var(--${color}-bg, var(--bg-badge))`,
  color: `var(--${color})`,
});

/* --------------------------------------------------------- shared scaffolding */

/** Load all IaC stacks once and resolve the active one (the area-level `stack`,
 *  falling back to the first). Shared by the three tabs so switching tabs keeps
 *  the same stack selected (selection is lifted to the Shell via `onStack`). */
function useActiveStack(stack?: string) {
  const state = useAsync(() => request<{ stacks: IacStack[] }>("iac.list"), []);
  const stacks = state.status === "ready" ? state.data.stacks : [];
  const active = stacks.find((s) => s.file === stack) ?? stacks[0] ?? null;
  return { state, stacks, active };
}

/** Stack switcher in the area sidebar (shown only with more than one stack), with
 *  the tool badge and resource count — the IaC analog of Platform's config list. */
function StackSidebar({
  stacks,
  active,
  onStack,
}: {
  stacks: IacStack[];
  active: IacStack | null;
  onStack?: (f: string) => void;
}) {
  if (stacks.length <= 1) return null;
  return (
    <>
      <div className="side-cat">{t("iac.stacks")}</div>
      {stacks.map((s) => (
        <button
          type="button"
          className={s.file === active?.file ? "side-item active" : "side-item"}
          data-stack={s.file}
          key={s.file}
          onClick={() => onStack?.(s.file)}
        >
          <Layers size={14} color={s.file === active?.file ? "var(--purple)" : "var(--text-secondary)"} />
          <span className="stack">
            <span className="side-item-name">{s.name}</span>
            <span className="sub">
              {t(`iac.tool.${s.tool}`)} · {t("iac.resourceCount", { n: s.resources.length })}
            </span>
          </span>
        </button>
      ))}
    </>
  );
}

/** Stack header (tool + name + file + read-only) shown above each tab's content. */
function StackHead({ stack }: { stack: IacStack }) {
  return (
    <div className="iac-head">
      <span className="iac-tool-badge" style={badgeStyle("purple")}>
        {t(`iac.tool.${stack.tool}`)}
      </span>
      <span className="iac-stack-name">{stack.name}</span>
      <span className="iac-file mono">{stack.file}</span>
    </div>
  );
}

const ProviderBadge = ({ provider }: { provider: string }) => (
  <span className="iac-provider" style={badgeStyle(providerColor(provider))}>
    {providerLabel(provider)}
  </span>
);
const ModeTag = ({ mode }: { mode: IacMode }) =>
  mode === "managed" ? null : <span className="iac-mode-tag">{t(`iac.mode.${mode}`)}</span>;

/* ----------------------------------------------------------- Resources tab */

export function IacResources({ screen, tabs, stack, onStack }: ScreenProps) {
  const { state, stacks, active } = useActiveStack(stack);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const sidebar = stacks.length > 1 ? <StackSidebar stacks={stacks} active={active} onStack={onStack} /> : undefined;
  const detail =
    selected && active ? <ResourceDetail stack={active} id={selected} onClose={() => setSelected(null)} /> : undefined;

  return (
    <ScreenFrame screen={screen} tabs={tabs} sidebar={sidebar} detail={detail}>
      {state.status === "loading" && <Skeleton variant="cards" rows={3} />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && stacks.length === 0 && (
        <Notice icon={Layers} color="purple" title={t("iac.empty.title")} message={t("iac.empty.hint")} />
      )}
      {state.status === "ready" && active && (
        <ResourcesBody stack={active} query={query} setQuery={setQuery} selected={selected} onSelect={setSelected} />
      )}
    </ScreenFrame>
  );
}

function ResourcesBody({
  stack,
  query,
  setQuery,
  selected,
  onSelect,
}: {
  stack: IacStack;
  query: string;
  setQuery: (v: string) => void;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const q = query.trim().toLowerCase();
  const matches = stack.resources.filter(
    (r) =>
      !q ||
      r.name.toLowerCase().includes(q) ||
      r.type.toLowerCase().includes(q) ||
      r.provider.toLowerCase().includes(q),
  );
  // Group by provider, then by type (the IA grouping axis).
  const byProvider = new Map<string, IacResource[]>();
  for (const r of matches) byProvider.set(r.provider, [...(byProvider.get(r.provider) ?? []), r]);

  return (
    <div className="iac-resources">
      <StackHead stack={stack} />
      <div className="list-toolbar">
        <SearchBox placeholder={t("iac.resources.search")} value={query} onChange={setQuery} />
        <span className="list-count">
          {t("iac.resources.count", { n: matches.length, total: stack.resources.length })}
        </span>
      </div>
      {matches.length === 0 ? (
        <div className="iac-empty-row">{t("iac.resources.noMatch", { query })}</div>
      ) : (
        [...byProvider.entries()].map(([provider, list]) => (
          <div className="panel iac-group" key={provider}>
            <div className="panel-header">
              <ProviderBadge provider={provider} />
              <span className="muted" style={{ fontSize: 11 }}>
                {t("iac.resourceCount", { n: list.length })}
              </span>
            </div>
            <div className="iac-rows">
              {groupByType(list).map(([type, rs]) => (
                <div className="iac-type-group" key={type}>
                  <div className="iac-type-head mono">
                    {type} <ModeTag mode={rs[0].mode} />
                  </div>
                  {rs.map((r) => (
                    <button
                      type="button"
                      className={selected === r.id ? "iac-res-row active" : "iac-res-row"}
                      data-res={r.id}
                      key={r.id}
                      onClick={() => onSelect(r.id)}
                    >
                      <span className="iac-res-name mono">{r.name}</span>
                      {r.dependsOn.length > 0 && (
                        <span className="iac-dep-count">{t("iac.dependsCount", { n: r.dependsOn.length })}</span>
                      )}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

function groupByType(list: IacResource[]): [string, IacResource[]][] {
  const m = new Map<string, IacResource[]>();
  for (const r of list) m.set(r.type, [...(m.get(r.type) ?? []), r]);
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

/* ----------------------------------------------------- shared resource detail */

/** Full facts for one resource: type/provider/mode, what it depends on, and what
 *  depends on it. Right-docked in the Resources tab. */
function ResourceDetail({ stack, id, onClose }: { stack: IacStack; id: string; onClose: () => void }) {
  const r = stack.resources.find((x) => x.id === id);
  if (!r) return null;
  const usedBy = stack.resources.filter((x) => x.dependsOn.includes(id)).map((x) => x.id);
  const body = (
    <>
      <DetailRow k={t("iac.detail.address")} mono>
        {r.id}
      </DetailRow>
      <DetailRow k={t("iac.detail.type")} mono>
        {r.type}
      </DetailRow>
      <DetailRow k={t("iac.detail.provider")}>
        <ProviderBadge provider={r.provider} />
      </DetailRow>
      <DetailRow k={t("iac.detail.mode")}>{t(`iac.mode.${r.mode}`)}</DetailRow>
      <DetailRow k={t("iac.detail.dependsOn")} mono>
        {r.dependsOn.length ? r.dependsOn.join(", ") : "—"}
      </DetailRow>
      <DetailRow k={t("iac.detail.usedBy")} mono>
        {usedBy.length ? usedBy.join(", ") : "—"}
      </DetailRow>
    </>
  );
  return (
    <div className="iac-detail-dock">
      <IacDetailHead icon={Boxes} color={`var(--${providerColor(r.provider)})`} title={r.name} onClose={onClose} />
      <dl className="iac-detail-body">{body}</dl>
    </div>
  );
}

/** Shared scaffolding for the IaC detail panels (Resources dock + Architecture
 *  below-panel) so the head/row markup can't drift between the two screens. */
export function IacDetailHead({
  icon: Icon,
  color,
  title,
  onClose,
}: {
  icon: LucideIcon;
  color: string;
  title: string;
  onClose: () => void;
}) {
  return (
    <div className="iac-detail-head">
      <Icon size={14} color={color} />
      <span className="iac-detail-title mono">{title}</span>
      <button type="button" className="iac-detail-close" onClick={onClose} aria-label="Close">
        <X size={14} />
      </button>
    </div>
  );
}

export function DetailRow({ k, mono, children }: { k: string; mono?: boolean; children: ReactNode }) {
  return (
    <div className="iac-detail-row">
      <dt>{k}</dt>
      <dd className={mono ? "mono" : ""}>{children}</dd>
    </div>
  );
}

/* --------------------------------------------------- Inputs & Outputs tab */

export function IacIo({ screen, tabs, stack, onStack }: ScreenProps) {
  const { state, stacks, active } = useActiveStack(stack);
  const sidebar = stacks.length > 1 ? <StackSidebar stacks={stacks} active={active} onStack={onStack} /> : undefined;
  return (
    <ScreenFrame screen={screen} tabs={tabs} sidebar={sidebar}>
      {state.status === "loading" && <Skeleton variant="cards" rows={3} />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && stacks.length === 0 && (
        <Notice icon={Layers} color="purple" title={t("iac.empty.title")} message={t("iac.empty.hint")} />
      )}
      {state.status === "ready" && active && <IoBody stack={active} />}
    </ScreenFrame>
  );
}

function IoBody({ stack }: { stack: IacStack }) {
  const varLabel = stack.tool === "cloudformation" ? "iac.io.parameters" : "iac.io.variables";
  return (
    <div className="iac-io">
      <StackHead stack={stack} />
      <div className="panel iac-group">
        <div className="panel-header">
          <span className="name">{t(varLabel)}</span>
          <span className="muted" style={{ fontSize: 11 }}>
            {stack.variables.length}
          </span>
        </div>
        {stack.variables.length === 0 ? (
          <div className="iac-empty-row">{t("iac.io.noInputs")}</div>
        ) : (
          <div className="iac-io-rows">
            {stack.variables.map((v) => (
              <div className="iac-io-row" key={v.name}>
                <span className="iac-io-name mono">{v.name}</span>
                {v.type && <span className="iac-io-type mono">{v.type}</span>}
                {v.default !== undefined && <span className="iac-io-default mono">= {v.default}</span>}
                {v.description && <span className="iac-io-desc">{v.description}</span>}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="panel iac-group">
        <div className="panel-header">
          <span className="name">{t("iac.io.outputs")}</span>
          <span className="muted" style={{ fontSize: 11 }}>
            {stack.outputs.length}
          </span>
        </div>
        {stack.outputs.length === 0 ? (
          <div className="iac-empty-row">{t("iac.io.noOutputs")}</div>
        ) : (
          <div className="iac-io-rows">
            {stack.outputs.map((o) => (
              <div className="iac-io-row" key={o.name}>
                <span className="iac-io-name mono">{o.name}</span>
                {o.value !== undefined && <span className="iac-io-value mono">{o.value}</span>}
                {o.description && <span className="iac-io-desc">{o.description}</span>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
