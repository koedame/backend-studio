import { createRoot } from "react-dom/client";
import { App } from "./App";
import { initBridge } from "./bridge";
import "./styles.css";

const vscode = acquireVsCodeApi();
initBridge(vscode);
const mode = window.__BACKEND_STUDIO_MODE__ ?? "panel";
document.documentElement.lang = window.__BACKEND_STUDIO_LOCALE__ ?? "en";

async function boot() {
  // react-grab: dev-only tool to grab a UI element's source context (hover +
  // ⌘/Ctrl+C). It self-initializes on import; we load it before the first render
  // so it can instrument from the start. Guarded by __DEV__ so production builds
  // strip it entirely (see esbuild.mjs and the build:prod script).
  if (__DEV__) {
    try {
      await import("react-grab");
    } catch {
      // dev-only tooling is optional — never block the app if it fails to load
    }
  }
  const container = document.getElementById("root");
  if (container) {
    createRoot(container).render(<App mode={mode} vscode={vscode} />);
    vscode.postMessage({ type: "ready" });
  }
}

void boot();
