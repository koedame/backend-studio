import { LayoutDashboard, Settings } from "lucide-react";
import { AREAS } from "./screens";
import { getConfig, enabledAreas } from "./config";
import { t, areaLabel } from "./i18n";
import { Shell } from "./Shell";
import { Catalog } from "./Catalog";

type Mode = "sidebar" | "panel" | "catalog";

export function App({ mode, vscode }: { mode: Mode; vscode: VsCodeApi }) {
  if (mode === "catalog") return <Catalog />;
  if (mode === "panel") return <Shell />;
  return <Launcher vscode={vscode} />;
}

/** Compact launcher shown in the Activity Bar sidebar view. */
function Launcher({ vscode }: { vscode: VsCodeApi }) {
  const areas = enabledAreas(AREAS, getConfig());

  return (
    <div className="launcher">
      <h2>Backend Studio</h2>
      <p>{t("app.tagline")}</p>
      <button type="button" className="open-btn" onClick={() => vscode.postMessage({ type: "openStudio" })}>
        <LayoutDashboard size={16} /> {t("launcher.open")}
      </button>
      <ul className="screen-links">
        {areas.map((a) => {
          const Icon = a.icon;
          return (
            <li key={a.id}>
              <Icon size={14} color={`var(--${a.color})`} /> {areaLabel(a.id)}
            </li>
          );
        })}
      </ul>
      <button type="button" className="config-link" onClick={() => vscode.postMessage({ type: "openConfig" })}>
        <Settings size={13} /> {t("launcher.editConfig")}
      </button>
    </div>
  );
}
