import { parseDocument } from "yaml";

/** True for dotenv files we group in the Variables screen: `.env` and any
 *  `.env.<suffix>` (e.g. `.env.local`, `.env.production`). */
export function isEnvFileName(name: string): boolean {
  return name === ".env" || name.startsWith(".env.");
}

/** Sort env files for display: plain `.env` first, then the rest alphabetically. */
export function sortEnvFiles(names: string[]): string[] {
  return [...names].sort((a, b) => (a === ".env" ? -1 : b === ".env" ? 1 : a.localeCompare(b)));
}

/** Append env file paths to `env.files` in a .backend.yml body (deduped, order
 *  preserved), keeping the rest of the file and its comments. Empty body starts
 *  a fresh document. */
export function addEnvFiles(yamlText: string, relPaths: string[]): string {
  const doc = parseDocument(yamlText.trim() ? yamlText : "");
  const js = (doc.toJS() ?? {}) as { env?: { files?: unknown } };
  const current = Array.isArray(js.env?.files) ? js.env!.files.map(String) : [];
  const merged = [...current];
  for (const p of relPaths) if (!merged.includes(p)) merged.push(p);
  doc.setIn(["env", "files"], merged);
  return doc.toString();
}
