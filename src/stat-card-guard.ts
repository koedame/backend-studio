// Guard against summary-card rows (`stats-row` / `StatCard`) appearing on
// screens. They are only built when the maintainer explicitly asks for one
// (see "do not add features nobody asked for"): a counter or stat strip looks
// like a harmless extra but adds a surface that has to be maintained.
//
// ALLOWED_FILES is the explicit list of files that may mention these names.
// To add a requested card row, add the file here: the diff to this list is the
// record that the row was asked for.

export const ALLOWED_FILES: readonly string[] = [
  "webview/ui.tsx", // defines StatCard
  "webview/styles.css", // defines .stats-row / .stat-card / .stat-value / .stat-label
  "webview/Catalog.tsx", // component catalog (shows every shared component)
];

const FORBIDDEN = /\b(?:StatCard|stats-row|stat-card|stat-value|stat-label)\b/;

export interface SourceFile {
  path: string;
  text: string;
}

export function findStatCardUsages(files: SourceFile[], allowed: readonly string[] = ALLOWED_FILES): string[] {
  const hits: string[] = [];
  for (const f of files) {
    if (allowed.includes(f.path)) continue;
    f.text.split("\n").forEach((line, i) => {
      if (FORBIDDEN.test(line)) hits.push(`${f.path}:${i + 1}`);
    });
  }
  return hits;
}
