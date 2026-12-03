import type { Area } from "./screens";

/** Config from the open project's .backend.yml (injected by the extension). */
export function getConfig(): BackendConfig {
  return window.__BACKEND_STUDIO_CONFIG__ ?? {};
}

/** Whether a .backend.yml exists. When false the sidebar starts empty (only the
 *  always-on Env area) and tools are added via the Tools screen — we don't fall
 *  back to "show all", which only applies to a configured project. */
export function hasConfig(): boolean {
  return Boolean(window.__BACKEND_STUDIO_HAS_CONFIG__);
}

/** Whether the open workspace is trusted. Untrusted: the host refuses database
 *  connections, docker and env values, and the shell says so. Absent → trusted
 *  (hosts that predate the flag). */
export function isTrusted(): boolean {
  return window.__BACKEND_STUDIO_TRUSTED__ !== false;
}

/** Backend Studio's own extension settings (UI language, …) — injected by the
 *  host, distinct from the project's .backend.yml. */
export function getSettings(): ExtensionSettings {
  return window.__BACKEND_STUDIO_SETTINGS__ ?? {};
}

/** .backend.yml validation findings, computed by the host. */
export function getConfigProblems(): ConfigProblem[] {
  return window.__BACKEND_STUDIO_CONFIG_PROBLEMS__ ?? [];
}

/** The area to open on this render, if the host just added a tool — so the UI
 *  lands on the new tool rather than resetting to the first area after reload. */
export function pendingActiveArea(): string | undefined {
  return window.__BACKEND_STUDIO_ACTIVE_AREA__ || undefined;
}

/** Areas listed in `tools` (in config order). Omitting `tools` shows all areas;
 *  an explicit (even empty) `tools` shows exactly what's listed — so removing the
 *  last tool yields an empty list rather than falling back to "show all". Entries
 *  are area ids; legacy tab ids (e.g. "erd") still resolve to their owning area.
 *  Unknown ids are ignored. */
export function enabledAreas(all: Area[], config: BackendConfig): Area[] {
  if (!config.tools) return all;
  const areaOf = new Map<string, Area>();
  for (const area of all) {
    areaOf.set(area.id, area);
    for (const t of area.tabs) areaOf.set(t.id, area);
  }
  const ordered: Area[] = [];
  const seen = new Set<string>();
  for (const id of config.tools) {
    const area = areaOf.get(id);
    if (area && !seen.has(area.id)) {
      seen.add(area.id);
      ordered.push(area);
    }
  }
  return ordered;
}

/** The areas to actually show: the configured tools (none until a .backend.yml
 *  exists) plus the always-on Variables (env) area, which is foundational and
 *  shown whether or not it's listed in `tools`. */
export function visibleAreas(all: Area[], config: BackendConfig, configured: boolean): Area[] {
  const base = configured ? enabledAreas(all, config) : [];
  if (base.some((a) => a.id === "env")) return base;
  const env = all.find((a) => a.id === "env");
  return env ? [...base, env] : base;
}
