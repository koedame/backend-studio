// Locale-catalog parity analysis for the i18n area. Pure module: the host
// globs candidate files and passes path+content; this builds catalogs and
// reports, per locale, the keys missing against the union of all locales
// (no privileged "base" locale — a key missing from any locale shows up).
//
// Two common layouts are recognized inside a catalog dir (locales/, i18n/, …):
//   flat:            locales/en.json, locales/ja.json
//   dir-per-locale:  locales/en/common.json, locales/ja/common.json (i18next)
// In the dir-per-locale layout the namespace (file basename) prefixes the key
// (`common.save`), matching how such catalogs are addressed at runtime.

/** A locale code as it appears in file/dir names: a 2-letter ISO 639-1 base
 *  with optional region/script subtags (en, en-US, pt_BR, zh-Hans). 3+ letter
 *  names are not treated as locales — catalog dirs often hold namespace files
 *  (app.json, common.json) that would otherwise be misread as locales. */
const LOCALE_RE = /^[a-z]{2}([_-][A-Za-z0-9]{2,8})*$/;

export function isLocaleName(name: string): boolean {
  return LOCALE_RE.test(name);
}

export interface LocaleFileInput {
  /** Project-relative path, "/"-separated. */
  path: string;
  content: string;
}

export interface CatalogLocale {
  locale: string;
  /** The locale's file(s) — one for flat layout, the namespaces for dir layout. */
  files: string[];
  keyCount: number;
  /** Keys present in the union of all locales but not in this one (sorted). */
  missing: string[];
  /** JSON parse / shape problem; such files contribute no keys (and the locale
   *  is reported, not silently dropped). */
  error?: string;
}

export interface I18nCatalog {
  /** The catalog directory, project-relative. */
  dir: string;
  locales: CatalogLocale[];
  /** Size of the key union across all parseable locales. */
  totalKeys: number;
}

/** Dot-notation leaf keys of a parsed catalog object. Only plain objects are
 *  descended into; strings, numbers, booleans, null and arrays are leaves. */
export function flattenKeys(value: unknown, prefix = ""): string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return prefix ? [prefix] : [];
  }
  const keys: string[] = [];
  for (const [k, v] of Object.entries(value)) {
    keys.push(...flattenKeys(v, prefix ? `${prefix}.${k}` : k));
  }
  return keys;
}

const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const dirName = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

interface LocaleAcc {
  files: string[];
  keys: Set<string>;
  error?: string;
}

/** Group candidate files into catalogs and compute per-locale missing keys.
 *  `files` come from globbing known catalog dir names; anything that doesn't
 *  fit either layout (non-locale flat file, non-locale subdir) is ignored.
 *  A catalog needs at least two locales — with one there is no parity to check. */
export function buildCatalogs(files: LocaleFileInput[]): I18nCatalog[] {
  // catalog dir -> locale -> accumulated keys/files
  const catalogs = new Map<string, Map<string, LocaleAcc>>();

  for (const f of files) {
    const name = baseName(f.path);
    if (!name.endsWith(".json")) continue;
    const stem = name.slice(0, -5);
    const parent = dirName(f.path);
    const parentName = baseName(parent);

    let catalogDir: string;
    let locale: string;
    let prefix: string;
    if (isLocaleName(stem)) {
      // flat: <dir>/<locale>.json
      catalogDir = parent;
      locale = stem;
      prefix = "";
    } else if (isLocaleName(parentName)) {
      // dir-per-locale: <dir>/<locale>/<namespace>.json
      catalogDir = dirName(parent);
      locale = parentName;
      prefix = stem;
    } else {
      continue;
    }

    const byLocale = catalogs.get(catalogDir) ?? new Map<string, LocaleAcc>();
    catalogs.set(catalogDir, byLocale);
    const acc = byLocale.get(locale) ?? { files: [], keys: new Set<string>() };
    byLocale.set(locale, acc);
    acc.files.push(f.path);

    try {
      const parsed: unknown = JSON.parse(f.content);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        acc.error = `${f.path}: not a JSON object`;
        continue;
      }
      for (const k of flattenKeys(parsed, prefix)) acc.keys.add(k);
    } catch (e) {
      acc.error = `${f.path}: ${(e as Error).message}`;
    }
  }

  const out: I18nCatalog[] = [];
  for (const [dir, byLocale] of catalogs) {
    if (byLocale.size < 2) continue;
    const union = new Set<string>();
    for (const acc of byLocale.values()) {
      if (acc.error) continue;
      for (const k of acc.keys) union.add(k);
    }
    const locales: CatalogLocale[] = [...byLocale.entries()]
      .map(([locale, acc]) => ({
        locale,
        files: acc.files.sort(),
        keyCount: acc.keys.size,
        missing: acc.error ? [] : [...union].filter((k) => !acc.keys.has(k)).sort(),
        ...(acc.error ? { error: acc.error } : {}),
      }))
      .sort((a, b) => a.locale.localeCompare(b.locale));
    out.push({ dir, locales, totalKeys: union.size });
  }
  return out.sort((a, b) => a.dir.localeCompare(b.dir));
}
