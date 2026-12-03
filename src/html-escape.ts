// Pure helper for embedding host-side values into the webview's inline <script>.
// Kept out of extension.ts (which imports vscode) so it unit-tests directly — the
// render harness injects globals itself and never exercises renderHtml, so this
// is the only place the escaping is actually verified.

/** Serialize a value for embedding inside an inline <script>. JSON.stringify does
 *  not escape "<", so a string containing "</script>" (e.g. a crafted connection
 *  name in .backend.yml) could close the tag early and inject markup. We replace
 *  "<" with its < escape (built via String.fromCharCode(92) so the source
 *  has no literal backslash to misread). JSON.stringify(undefined) — and of
 *  functions/symbols — returns the *value* undefined rather than a string, so we
 *  fall back to the JS literal `undefined` to keep the assignment valid (e.g. the
 *  pending-area value is usually undefined). */
export function jsonForScript(value: unknown): string {
  const esc = `${String.fromCharCode(92)}u003c`; // the 6-char sequence <
  return (JSON.stringify(value) ?? "undefined").split("<").join(esc);
}
