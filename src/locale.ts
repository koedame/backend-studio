/** Resolve the UI locale by precedence: an explicit `backendStudio.language`
 *  setting (anything but "auto") wins — it's the user's deliberate choice — then
 *  the VS Code display language, then English. UI language is a per-user
 *  preference, not a project setting, so .backend.yml does not carry it. Pure so it
 *  can be unit-tested. */
export function resolveLocale(sources: { fromSetting?: string; fromEditor?: string }): string {
  const setting = sources.fromSetting?.trim();
  if (setting && setting !== "auto") return setting;

  const editor = sources.fromEditor?.trim();
  if (editor) return editor;

  return "en";
}
