// Pure filtering/grouping for the Database "Settings" tab (db.settings channel).
// Kept out of the React component so the matching and grouping logic is unit
// tested (per the project's testing rule).

export interface DbSetting {
  name: string;
  value: string;
  unit: string;
  category: string;
  description: string;
}

export interface SettingGroup {
  category: string;
  items: DbSetting[];
}

/** One installed extension (a row of pg_extension). Extensions are
 *  per-database objects, which is why they live on the Settings tab
 *  (server/database configuration) rather than the Connection tab. */
export interface DbExtension {
  name: string;
  version: string;
  description: string;
}

/** Same matching semantics as filterSettings, so the one search box on the
 *  Settings tab behaves uniformly across both sections. */
export function filterExtensions(extensions: DbExtension[], query: string): DbExtension[] {
  const q = query.trim().toLowerCase();
  if (!q) return extensions;
  return extensions.filter((e) => e.name.toLowerCase().includes(q) || e.description.toLowerCase().includes(q));
}

/** Case-insensitive match on parameter name or description, so users can find a
 *  setting either by its exact name (`work_mem`) or by what it does (`memory`). */
export function filterSettings(settings: DbSetting[], query: string): DbSetting[] {
  const q = query.trim().toLowerCase();
  if (!q) return settings;
  return settings.filter((s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q));
}

/** Group settings by category, preserving the order in which each category first
 *  appears (the host already sorts by category, then name). An empty category
 *  falls under "Other" so nothing is dropped. */
export function groupSettings(settings: DbSetting[], otherLabel: string): SettingGroup[] {
  const order: string[] = [];
  const byCategory = new Map<string, DbSetting[]>();
  for (const s of settings) {
    const cat = s.category || otherLabel;
    if (!byCategory.has(cat)) {
      byCategory.set(cat, []);
      order.push(cat);
    }
    byCategory.get(cat)!.push(s);
  }
  return order.map((category) => ({ category, items: byCategory.get(category)! }));
}
