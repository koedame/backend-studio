// Format an estimated row count for the table list. The number comes from the
// planner statistics (it's an estimate, not an exact COUNT), so non-zero values
// carry a "~" prefix and large values are abbreviated (k / M / B) to stay short
// in the narrow sidebar. An exact 0 is shown plainly. Unknown counts (table
// never analyzed) aren't passed here — the caller omits the count entirely.

export function formatRowCount(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "";
  if (n === 0) return "0";
  if (n < 1000) return `~${n}`;
  const units: Array<[number, string]> = [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "k"],
  ];
  for (const [value, suffix] of units) {
    if (n >= value) {
      const scaled = n / value;
      const mantissa = scaled >= 100 ? String(Math.round(scaled)) : scaled.toFixed(1).replace(/\.0$/, "");
      return `~${mantissa}${suffix}`;
    }
  }
  return `~${n}`;
}
