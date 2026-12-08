import { useMemo } from "react";
import { Tag, Tags, CheckCircle2, TriangleAlert, GitFork } from "lucide-react";
import type { ScreenProps } from "../screens";
import { ScreenFrame, Skeleton, ErrorState, Notice } from "../ui";
import { buildVersionSurface, type VersionEntry, type VersionGroup, type PinMismatch } from "../version-surface";
import { request } from "../bridge";
import { useAsync } from "../useAsync";
import { t } from "../i18n";
import { ECOSYSTEM, type Manifest, type Ecosystem } from "./PackagesManager";

/** Versions tab: the self-declared version of every manifest, grouped by
 *  value. Mixed versions are a neutral observation by default — they become a
 *  warning only when the project declares lockstep intent
 *  (`packages.lockstep: true`), because independently-versioned monorepos are
 *  not wrong. Internal dependency pin mismatches are flagged regardless of
 *  policy (a literal pin the sibling's actual version no longer satisfies). */
export function VersionsView({ screen, tabs, context }: ScreenProps) {
  const state = useAsync(() => request<{ manifests: Manifest[]; lockstep?: boolean }>("packages.list"), []);
  const manifests = state.status === "ready" ? state.data.manifests : [];
  const lockstep = state.status === "ready" && state.data.lockstep === true;
  const surface = useMemo(() => buildVersionSurface(manifests), [manifests]);

  return (
    <ScreenFrame screen={screen} tabs={tabs} context={context}>
      {state.status === "loading" && <Skeleton variant="cards" rows={3} />}
      {state.status === "error" && <ErrorState message={state.error} />}
      {state.status === "ready" && manifests.length === 0 && (
        <Notice icon={Tags} color="purple" title={t("packages.empty.title")} message={t("packages.empty.hint")} />
      )}
      {state.status === "ready" && manifests.length > 0 && (
        <div className="ver-main" data-ver-groups={surface.groups.length}>
          <div className="list-toolbar">
            <span className="list-toolbar-count">
              {t("packages.ver.summary", { n: manifests.length, versions: surface.groups.length })}
            </span>
            {lockstep && (
              <span className="ver-lockstep-chip" title={t("packages.ver.lockstep.hint")}>
                {t("packages.ver.lockstep.on")}
              </span>
            )}
          </div>
          {surface.uniform && surface.groups.length === 1 && (
            <Notice
              icon={CheckCircle2}
              color="green"
              title={t("packages.ver.uniform.title")}
              message={t("packages.ver.uniform", { version: surface.groups[0].version })}
            />
          )}
          {!surface.uniform && lockstep && (
            <Notice
              icon={TriangleAlert}
              color="orange"
              title={t("packages.ver.skew.title")}
              message={t("packages.ver.skew.hint", { n: surface.groups.length })}
            />
          )}
          {!surface.uniform && !lockstep && (
            <div className="pkg-partial" title={t("packages.ver.lockstep.hint")}>
              <Tags size={13} />
              <span>{t("packages.ver.mixed", { n: surface.groups.length })}</span>
            </div>
          )}
          {surface.mismatches.length > 0 && <MismatchPanel mismatches={surface.mismatches} />}
          {surface.groups.map((g, i) => (
            <GroupPanel key={g.version} group={g} outlier={lockstep && i > 0} />
          ))}
          {surface.unversioned.length > 0 && <UnversionedPanel entries={surface.unversioned} />}
        </div>
      )}
    </ScreenFrame>
  );
}

function EntryRow({ entry }: { entry: VersionEntry }) {
  const eco = ECOSYSTEM[entry.ecosystem as Ecosystem];
  return (
    <div className="ver-row" data-ver-path={entry.path}>
      {eco && <eco.icon size={13} color={`var(--${eco.color})`} />}
      <span className="mono">{entry.name || entry.path}</span>
      {entry.name && <span className="mono muted ver-row-path">{entry.path}</span>}
      <span className="spacer" />
      {entry.inherited && (
        <span className="ver-inherited" title={t("packages.ver.inherited.hint")}>
          {t("packages.ver.inherited")}
        </span>
      )}
    </div>
  );
}

function GroupPanel({ group, outlier }: { group: VersionGroup; outlier: boolean }) {
  return (
    <div className={outlier ? "panel ver-outlier" : "panel"} data-ver-group={group.version}>
      <div className="panel-header">
        <Tag size={16} color={outlier ? "var(--orange)" : "var(--purple)"} />
        <span className="name mono">{group.version}</span>
        <span className="muted" style={{ fontSize: 11 }}>
          {t("packages.ver.group.count", { n: group.entries.length })}
        </span>
        <span className="spacer" />
        {outlier && (
          <span className="i18n-badge missing" title={t("packages.ver.outlier.hint")}>
            ⚠ {t("packages.ver.outlier")}
          </span>
        )}
      </div>
      {group.entries.map((e) => (
        <EntryRow key={e.path} entry={e} />
      ))}
    </div>
  );
}

function MismatchPanel({ mismatches }: { mismatches: PinMismatch[] }) {
  return (
    <div className="panel ver-mismatch" data-ver-mismatches={mismatches.length}>
      <div className="panel-header">
        <GitFork size={16} color="var(--red)" />
        <span className="name">{t("packages.ver.mismatch.title", { n: mismatches.length })}</span>
      </div>
      {mismatches.map((m) => (
        <div key={`${m.from}:${m.dep}`} className="ver-row" title={t("packages.ver.mismatch.hint")}>
          <TriangleAlert size={13} color="var(--red)" />
          <span>
            {t("packages.ver.mismatch.row", {
              from: m.from,
              dep: m.dep,
              pinned: m.pinned,
              actual: m.actual,
              sibling: m.sibling,
            })}
          </span>
        </div>
      ))}
    </div>
  );
}

function UnversionedPanel({ entries }: { entries: VersionEntry[] }) {
  return (
    <div className="panel ver-unversioned">
      <div className="panel-header" title={t("packages.ver.unversioned.hint")}>
        <Tags size={16} color="var(--text-secondary)" />
        <span className="name muted">{t("packages.ver.unversioned.title", { n: entries.length })}</span>
      </div>
      {entries.map((e) => (
        <EntryRow key={e.path} entry={e} />
      ))}
    </div>
  );
}
