import { useState } from "react";
import { AlertTriangle, ChevronDown, ShieldAlert } from "lucide-react";
import { AREAS, SETTINGS_SCREEN, type Screen } from "./screens";
import { getConfig, getConfigProblems, visibleAreas, hasConfig, isTrusted, pendingActiveArea } from "./config";
import { request } from "./bridge";
import { t } from "./i18n";
import { ActivityBar, TabStrip, ScreenFrame, EmptyState, ConnSwitcher, ScreenBoundary } from "./ui";
import { ToolsManager } from "./screens/ToolsManager";
import { DatabaseManager } from "./screens/DatabaseManager";
import { DockerManager } from "./screens/DockerManager";
import { EnvManager } from "./screens/EnvManager";
import { ErdViewer } from "./screens/ErdViewer";
import { InfraDiagram } from "./screens/InfraDiagram";
import { ContainerLogs } from "./screens/ContainerLogs";
import { ConnectionInfo } from "./screens/ConnectionInfo";
import { DbSettings } from "./screens/DbSettings";
import { SqlLogView } from "./screens/SqlLogView";
import { DbUsers } from "./screens/DbUsers";
import { MigrationsManager } from "./screens/MigrationsManager";
import { DriftView } from "./screens/DriftView";
import { PackagesManager } from "./screens/PackagesManager";
import { ScriptsManager } from "./screens/ScriptsManager";
import { CicdManager } from "./screens/CicdManager";
import { ScheduleManager } from "./screens/ScheduleManager";
import { PlatformView } from "./screens/PlatformView";
import { PlatformGraph } from "./screens/PlatformGraph";
import { RoutesView } from "./screens/RoutesView";
import { I18nView } from "./screens/I18nView";
import { VersionsView } from "./screens/VersionsView";
import { CicdGraph } from "./screens/CicdGraph";
import { ClaudeHooks } from "./screens/ClaudeHooks";
import { ClaudeExtensions } from "./screens/ClaudeExtensions";
import { IacResources, IacIo } from "./screens/IacView";
import { IacArch } from "./screens/IacArch";
import { SettingsScreen } from "./screens/SettingsScreen";

const IMPLEMENTED = {
  database: DatabaseManager,
  docker: DockerManager,
  env: EnvManager,
  erd: ErdViewer,
  infra: InfraDiagram,
  clogs: ContainerLogs,
  connection: ConnectionInfo,
  dbusers: DbUsers,
  dbsettings: DbSettings,
  sqllog: SqlLogView,
  migration: MigrationsManager,
  drift: DriftView,
  packages: PackagesManager,
  scripts: ScriptsManager,
  cicd: CicdManager,
  schedule: ScheduleManager,
  platform: PlatformView,
  platformgraph: PlatformGraph,
  routes: RoutesView,
  i18n: I18nView,
  versions: VersionsView,
  cicdgraph: CicdGraph,
  agenthooks: ClaudeHooks,
  agentext: ClaudeExtensions,
  iacgraph: IacArch,
  iacresources: IacResources,
  iacio: IacIo,
} as const;

export function Shell() {
  const configured = hasConfig();
  // The configured tools plus the always-on Variables area (shown even before any
  // .backend.yml exists). The activity-bar "Tools" entry adds/removes them.
  const areas = visibleAreas(AREAS, getConfig(), configured);
  // After adding a tool the host asks us to open that tool's area (it survives the
  // post-write reload); otherwise start on the first area.
  const justAdded = pendingActiveArea();
  const initialArea = justAdded && areas.some((a) => a.id === justAdded) ? justAdded : (areas[0]?.id ?? "");
  const [activeAreaId, setActiveAreaId] = useState(initialArea);
  // Backend Studio's own settings (extension preferences) live outside the tool
  // areas — opened from the activity-bar gear, closed by picking any area.
  const [settingsOpen, setSettingsOpen] = useState(false);
  // The Tools screen (open it from the activity-bar gear-stack). With no tools yet
  // it's the main call to action; a just-added tool opens its area instead.
  const [toolsOpen, setToolsOpen] = useState(!configured && !justAdded);
  // Remember the chosen tab per area so switching areas doesn't reset it.
  const [tabByArea, setTabByArea] = useState<Record<string, string>>({});
  // The active DB connection is area-level context shared by every Database tab
  // (Data / Schema / Migrations / Connection), switched from the top bar.
  const dbConnections = getConfig().database?.connections ?? [];
  const [dbConn, setDbConn] = useState<string | undefined>(dbConnections[0]?.name);
  // The active IaC stack is area-level context shared by the Infrastructure tabs
  // (Graph / Resources / Inputs & Outputs), so switching tabs keeps the same stack.
  const [iacStack, setIacStack] = useState<string | undefined>();
  const area = areas.find((a) => a.id === activeAreaId) ?? areas[0];

  const bar = (
    <ActivityBar
      areas={areas}
      activeId={toolsOpen || settingsOpen ? "" : (area?.id ?? "")}
      onSelect={(id) => {
        setSettingsOpen(false);
        setToolsOpen(false);
        setActiveAreaId(id);
      }}
      settings={SETTINGS_SCREEN}
      settingsActive={settingsOpen}
      onSettings={() => {
        setToolsOpen(false);
        setSettingsOpen(true);
      }}
      onManageTools={() => {
        setSettingsOpen(false);
        setToolsOpen(true);
      }}
      toolsActive={toolsOpen}
    />
  );

  const problems = getConfigProblems();
  return (
    <div className="shell">
      {!isTrusted() && <TrustBanner />}
      {problems.length > 0 && <ConfigBanner problems={problems} />}
      <div className="app">
        {bar}
        {/* One error boundary per screen, so a screen that throws while rendering
            shows its Error state instead of taking the webview down with it. The
            activity bar sits outside every boundary and always survives. The keys
            name the screen in the slot: switching screens remounts the boundary,
            so a fresh screen never inherits the previous one's error. */}
        {toolsOpen ? (
          <ScreenBoundary key="tools">
            <ToolsManager areas={areas} />
          </ScreenBoundary>
        ) : settingsOpen ? (
          <ScreenBoundary key="settings" screen={SETTINGS_SCREEN}>
            <SettingsScreen screen={SETTINGS_SCREEN} />
          </ScreenBoundary>
        ) : (
          renderMain()
        )}
      </div>
    </div>
  );

  function renderMain() {
    if (!area) {
      return (
        <div className="empty">
          <h3>{t("shell.noTools.title")}</h3>
          <p>{t("shell.noTools.hint")}</p>
        </div>
      );
    }
    const activeTab = area.tabs.find((tb) => tb.id === (tabByArea[area.id] ?? area.tabs[0].id)) ?? area.tabs[0];
    const multi = area.tabs.length > 1;
    // Multi-tab areas frame with the area identity + a tab strip; single-tab
    // areas frame with the tab (screen) itself and show its title.
    const framing: Screen = multi ? area : activeTab;
    const tabs = multi ? (
      <TabStrip
        tabs={area.tabs}
        activeId={activeTab.id}
        onSelect={(id) => setTabByArea((m) => ({ ...m, [area.id]: id }))}
      />
    ) : undefined;

    const isDb = area.id === "database";
    const context =
      isDb && dbConnections.length > 0 ? (
        <ConnSwitcher connections={dbConnections} value={dbConn} onChange={setDbConn} />
      ) : undefined;
    const dbProps = isDb ? { connection: dbConn, context } : {};
    // Lift the IaC stack selection to the area so all three tabs share it.
    const iacProps = area.id === "iac" ? { stack: iacStack, onStack: setIacStack } : {};

    const Impl = IMPLEMENTED[activeTab.id as keyof typeof IMPLEMENTED];
    // The fallback re-draws this screen's framing, so a crashed screen keeps its
    // top bar and tab strip and the user can step to a sibling tab from the error.
    return (
      <ScreenBoundary key={`${area.id}#${activeTab.id}`} screen={framing} tabs={tabs} context={context}>
        {Impl ? (
          <Impl screen={framing} tabs={tabs} {...dbProps} {...iacProps} />
        ) : (
          <ScreenFrame screen={framing} tabs={tabs} context={context}>
            <EmptyState screen={activeTab} />
          </ScreenFrame>
        )}
      </ScreenBoundary>
    );
  }
}

/** Shown while the workspace is untrusted: the host refuses database connections,
 *  docker and env values, so say why and where to change it. */
function TrustBanner() {
  return (
    <div className="trust-banner" role="status">
      <ShieldAlert size={14} />
      <span>{t("trust.banner")}</span>
      <button type="button" className="btn-ghost" onClick={() => void request("trust.manage")}>
        {t("trust.manage")}
      </button>
    </div>
  );
}

/** Banner listing .backend.yml validation problems (errors / warnings). */
function ConfigBanner({ problems }: { problems: ConfigProblem[] }) {
  const [open, setOpen] = useState(true);
  const errors = problems.filter((p) => p.severity === "error").length;
  const warnings = problems.length - errors;
  return (
    <div className={errors > 0 ? "config-banner error" : "config-banner warn"}>
      <button type="button" className="config-banner-head" onClick={() => setOpen((o) => !o)}>
        <AlertTriangle size={14} />
        <span>{t("config.problems.summary", { errors, warnings })}</span>
        <ChevronDown size={14} style={{ transform: open ? "rotate(180deg)" : undefined }} />
      </button>
      {open && (
        <div className="config-banner-list">
          {problems.map((p, i) => (
            <div className={`config-problem ${p.severity}`} key={i}>
              <span className="config-problem-sev">{t(`config.problems.${p.severity}`)}</span>
              {p.path && <span className="config-problem-path mono">{p.path}</span>}
              <span className="config-problem-msg">{t(p.messageKey, p.vars)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
