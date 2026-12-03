interface VsCodeApi {
  postMessage(message: unknown): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

/** Build-time flag injected by esbuild: true for dev builds, false for
 *  production. Used to strip dev-only tooling from the published bundle. */
declare const __DEV__: boolean;

/** Parsed .backend.yml (non-secret shape), injected by the extension host. Kept in
 *  sync with publicConfig in src/extension.ts. */
interface BackendConfig {
  tools?: string[];
  database?: {
    connections?: Array<{ name: string; kind?: string; provider?: string; live?: boolean }>;
    migrations?: { tool?: string; dir?: string; table?: string };
  };
  containers?: { project?: string; compose?: string };
}

/** Backend Studio's own extension settings (not the project's .backend.yml),
 *  injected by the host. Mirrors contributes.configuration in package.json. */
interface ExtensionSettings {
  language?: string;
  /** IANA time zone for displaying dates/times, or "auto" for the system zone. */
  timezone?: string;
  /** What a two-finger scroll (trackpad, Magic Mouse) does on a diagram. Absent → "pan". */
  twoFingerScroll?: "pan" | "zoom";
  /** Whether lookups on public services (vulnerabilities, newer versions) run. */
  onlineChecks?: boolean;
}

/** A .backend.yml validation finding, computed by the host. */
interface ConfigProblem {
  severity: "error" | "warning";
  path: string;
  messageKey: string;
  vars: Record<string, string>;
}

interface Window {
  __BACKEND_STUDIO_MODE__?: "sidebar" | "panel" | "catalog";
  __BACKEND_STUDIO_LOCALE__?: string;
  __BACKEND_STUDIO_HAS_CONFIG__?: boolean;
  __BACKEND_STUDIO_CONFIG__?: BackendConfig;
  __BACKEND_STUDIO_SETTINGS__?: ExtensionSettings;
  __BACKEND_STUDIO_CONFIG_PROBLEMS__?: ConfigProblem[];
  __BACKEND_STUDIO_TRUSTED__?: boolean;
  /** One-shot: the area to open on this render (set by the host after a tool is
   *  added, so the UI lands on the new tool instead of resetting to the first). */
  __BACKEND_STUDIO_ACTIVE_AREA__?: string;
}
