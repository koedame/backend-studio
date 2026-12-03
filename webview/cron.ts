// Cron expression utilities: turn a 5-field cron expression — the format GitHub
// Actions, Vercel, Cloudflare Workers and Kubernetes CronJobs all share — into a
// human description and the next fire times. Pure, so it unit-tests with
// `node --test`. We never fabricate a run we can't compute (an invalid expression
// or @reboot returns nothing) — the caller shows that honestly rather than a wrong
// time. The next run is computed in the source's zone ("utc" or "local"); display
// formatting (and any IANA conversion) is the caller's job.

export interface CronFields {
  minute: number[]; // 0-59
  hour: number[]; // 0-23
  dom: number[]; // 1-31 (day of month)
  month: number[]; // 1-12
  dow: number[]; // 0-6 (0 = Sunday)
  /** Whether the day-of-month / day-of-week fields were restricted (not "*"). When
   *  both are restricted, Vixie cron matches a day if EITHER matches. */
  domRestricted: boolean;
  dowRestricted: boolean;
}

const MACROS: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
};
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DOWS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function parseVal(s: string, names: string[] | undefined, base: number): number | null {
  const v = s.trim().toLowerCase();
  if (names) {
    const i = names.indexOf(v);
    if (i !== -1) return i + base;
  }
  if (!/^\d+$/.test(v)) return null;
  return Number(v);
}

/** Parse one cron field (`*`, `a`, `a-b`, `* /n`, `a-b/n`, `a/n`, comma lists, and
 *  month/weekday names) into the sorted set of values it matches, or null if it's
 *  malformed / out of range. */
function parseField(spec: string, min: number, max: number, names?: string[], base = 0): number[] | null {
  const out = new Set<number>();
  for (const part of spec.split(",")) {
    if (!part) return null;
    let step = 1;
    let range = part;
    const slash = part.indexOf("/");
    if (slash !== -1) {
      step = Number(part.slice(slash + 1));
      range = part.slice(0, slash);
      if (!Number.isInteger(step) || step <= 0) return null;
    }
    let lo: number;
    let hi: number;
    if (range === "*") {
      lo = min;
      hi = max;
    } else {
      const dash = range.indexOf("-");
      if (dash > 0) {
        const a = parseVal(range.slice(0, dash), names, base);
        const b = parseVal(range.slice(dash + 1), names, base);
        if (a == null || b == null) return null;
        lo = a;
        hi = b;
      } else {
        const v = parseVal(range, names, base);
        if (v == null) return null;
        lo = v;
        // A bare value with a step ("5/10") runs from the value to the field max.
        hi = slash !== -1 ? max : v;
      }
    }
    if (lo < min || hi > max || lo > hi) return null;
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

/** Parse a 5-field cron expression (or an @macro) into matchable fields, or null
 *  when it can't be computed (wrong field count, out of range, @reboot, unknown
 *  macro). */
export function parseCron(expr: string): CronFields | null {
  let e = expr.trim();
  if (!e) return null;
  if (e.startsWith("@")) {
    const m = MACROS[e.toLowerCase()];
    if (!m) return null; // @reboot / unknown — no computable schedule
    e = m;
  }
  const p = e.split(/\s+/);
  if (p.length !== 5) return null;
  const minute = parseField(p[0], 0, 59);
  const hour = parseField(p[1], 0, 23);
  const dom = parseField(p[2], 1, 31);
  const month = parseField(p[3], 1, 12, MONTHS, 1);
  const dow = parseField(p[4], 0, 7, DOWS, 0);
  if (!minute || !hour || !dom || !month || !dow) return null;
  // 7 and 0 both mean Sunday — fold 7 to 0.
  const dowN = [...new Set(dow.map((d) => (d === 7 ? 0 : d)))].sort((a, b) => a - b);
  return { minute, hour, dom, month, dow: dowN, domRestricted: p[2] !== "*", dowRestricted: p[4] !== "*" };
}

// "utc" / "local" cover almost everything (serverless crons are UTC, a crontab
// runs in system-local time). Any other value is an IANA zone (a Kubernetes
// CronJob `timeZone`, a crontab `CRON_TZ`), evaluated via Intl so we still compute
// a correct next run rather than showing nothing.
export type Zone = "utc" | "local" | (string & {});

interface Comps {
  y: number;
  mo: number; // 0-based (Date convention)
  d: number;
  h: number;
  mi: number;
  wd: number; // 0=Sun
}

const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 } as const;

/** Wall-clock components of an instant in an IANA zone, via Intl (throws on an
 *  unknown zone — the caller treats that as "not computable"). */
function ianaComps(d: Date, zone: string): Comps {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    weekday: "short",
  }).formatToParts(d);
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  let h = Number(g("hour"));
  if (h === 24) h = 0; // some engines emit hour 24 for midnight
  return {
    y: Number(g("year")),
    mo: Number(g("month")) - 1,
    d: Number(g("day")),
    h,
    mi: Number(g("minute")),
    wd: WD[g("weekday") as keyof typeof WD] ?? 0,
  };
}

function comps(d: Date, zone: Zone): Comps {
  if (zone === "utc")
    return {
      y: d.getUTCFullYear(),
      mo: d.getUTCMonth(),
      d: d.getUTCDate(),
      h: d.getUTCHours(),
      mi: d.getUTCMinutes(),
      wd: d.getUTCDay(),
    };
  if (zone === "local")
    return {
      y: d.getFullYear(),
      mo: d.getMonth(),
      d: d.getDate(),
      h: d.getHours(),
      mi: d.getMinutes(),
      wd: d.getDay(),
    };
  return ianaComps(d, zone);
}

/** The instant whose wall-clock in `zone` is the given parts. Date normalizes
 *  overflow (day 32 → next month) so the field-advance rolls up cleanly; the IANA
 *  case corrects the guess by the zone's offset (two passes settle DST). */
function make(zone: Zone, y: number, mo: number, day: number, h: number, mi: number): Date {
  if (zone === "utc") return new Date(Date.UTC(y, mo, day, h, mi));
  if (zone === "local") return new Date(y, mo, day, h, mi);
  let ts = Date.UTC(y, mo, day, h, mi);
  const want = ts;
  for (let i = 0; i < 2; i++) {
    const c = ianaComps(new Date(ts), zone);
    const diff = want - Date.UTC(c.y, c.mo, c.d, c.h, c.mi);
    if (diff === 0) break;
    ts += diff;
  }
  return new Date(ts);
}

function dayMatches(f: CronFields, day: number, wd: number): boolean {
  if (f.domRestricted && f.dowRestricted) return f.dom.includes(day) || f.dow.includes(wd);
  if (f.domRestricted) return f.dom.includes(day);
  if (f.dowRestricted) return f.dow.includes(wd);
  return true;
}

/** The next `count` fire times at or after `from` (exclusive of `from`'s current
 *  minute), evaluated in `zone`. Empty when the expression isn't computable. Uses
 *  field-by-field advancement (reset lower fields when a higher one doesn't match)
 *  so it converges fast even for sparse schedules like "yearly". */
export function nextRuns(expr: string, from: Date, count: number, zone: Zone = "utc"): Date[] {
  const f = parseCron(expr);
  if (!f) return [];
  // An unknown IANA zone can't be evaluated — don't fabricate a run.
  if (zone !== "utc" && zone !== "local") {
    try {
      ianaComps(from, zone);
    } catch {
      return [];
    }
  }
  const out: Date[] = [];
  // Start at the next whole minute.
  let d = new Date(Math.floor(from.getTime() / 60000) * 60000 + 60000);
  let guard = 0;
  while (out.length < count && guard < 500000) {
    guard++;
    const c = comps(d, zone);
    if (!f.month.includes(c.mo + 1)) {
      d = make(zone, c.mo === 11 ? c.y + 1 : c.y, c.mo === 11 ? 0 : c.mo + 1, 1, 0, 0);
      continue;
    }
    if (!dayMatches(f, c.d, c.wd)) {
      d = make(zone, c.y, c.mo, c.d + 1, 0, 0);
      continue;
    }
    if (!f.hour.includes(c.h)) {
      d = make(zone, c.y, c.mo, c.d, c.h + 1, 0);
      continue;
    }
    if (!f.minute.includes(c.mi)) {
      d = make(zone, c.y, c.mo, c.d, c.h, c.mi + 1);
      continue;
    }
    out.push(new Date(d.getTime()));
    d = make(zone, c.y, c.mo, c.d, c.h, c.mi + 1);
  }
  return out;
}

/** The single next fire time, or null when not computable. */
export function nextRun(expr: string, from: Date, zone: Zone = "utc"): Date | null {
  return nextRuns(expr, from, 1, zone)[0] ?? null;
}

/** A human description as an i18n key + vars, or null when the expression doesn't
 *  match a common shape (the caller then shows the raw expression rather than a
 *  fabricated phrase). For the weekly case `vars.dow` is the numeric weekday; the
 *  caller localizes it before substituting. */
export function describeCron(expr: string): { key: string; vars: Record<string, string> } | null {
  // Only describe expressions that actually parse — otherwise we'd format nonsense
  // like "Daily at 25:00" for an out-of-range field.
  if (parseCron(expr) == null) return null;
  let e = expr.trim();
  if (e.startsWith("@")) {
    const m = MACROS[e.toLowerCase()];
    if (!m) return null;
    e = m;
  }
  const p = e.split(/\s+/);
  if (p.length !== 5) return null;
  const [mi, h, dom, mon, dow] = p;
  const star = (s: string) => s === "*";
  const single = (s: string) => (/^\d+$/.test(s) ? Number(s) : null);
  const pad = (n: number) => String(n).padStart(2, "0");

  if ([mi, h, dom, mon, dow].every(star)) return { key: "schedule.desc.everyMinute", vars: {} };

  const stepM = /^\*\/(\d+)$/.exec(mi);
  if (stepM && star(h) && star(dom) && star(mon) && star(dow)) {
    return { key: "schedule.desc.everyNMinutes", vars: { n: stepM[1] } };
  }

  const m = single(mi);
  if (m != null && star(h) && star(dom) && star(mon) && star(dow)) {
    return { key: "schedule.desc.hourlyAt", vars: { m: pad(m) } };
  }

  const hh = single(h);
  if (m != null && hh != null) {
    const time = `${pad(hh)}:${pad(m)}`;
    if (star(dom) && star(mon) && star(dow)) return { key: "schedule.desc.dailyAt", vars: { time } };
    const wd = single(dow);
    if (star(dom) && star(mon) && wd != null && wd <= 7) {
      return { key: "schedule.desc.weeklyAt", vars: { time, dow: String(wd === 7 ? 0 : wd) } };
    }
    const dd = single(dom);
    if (dd != null && star(mon) && star(dow))
      return { key: "schedule.desc.monthlyAt", vars: { time, day: String(dd) } };
  }
  return null;
}

/** Like describeCron, but re-expresses the schedule in `displayZone` so the human
 *  phrase ("Daily at 12:00") matches the absolute next-run times shown to the user
 *  — which are also converted to the display zone. The period shape (daily / weekly
 *  / hourly …) is zone-invariant, so only the anchor (time-of-day, weekday,
 *  day-of-month) is recomputed, by reading a representative fire time in the
 *  display zone. `cronZone` is where the cron is *defined* (so the instant is
 *  computed correctly); `displayZone` is a concrete IANA name. Returns the same
 *  literal description as describeCron when the schedule can't be re-anchored
 *  (not computable, or shapes with no time anchor). */
export function describeCronInZone(
  expr: string,
  from: Date,
  cronZone: Zone,
  displayZone: string,
): { key: string; vars: Record<string, string> } | null {
  const base = describeCron(expr);
  if (!base) return null;
  // No time-of-day anchor → identical in every zone (a :30 zone shifts the minute,
  // but "every minute"/"every N minutes" stay the same period).
  if (base.key === "schedule.desc.everyMinute" || base.key === "schedule.desc.everyNMinutes") return base;
  const run = nextRuns(expr, from, 1, cronZone)[0];
  if (!run) return base;
  let c: Comps;
  try {
    c = ianaComps(run, displayZone);
  } catch {
    return base; // unknown display zone — keep the literal description
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  const vars = { ...base.vars };
  if (base.key === "schedule.desc.hourlyAt") {
    vars.m = pad(c.mi);
  } else {
    vars.time = `${pad(c.h)}:${pad(c.mi)}`;
    if (base.key === "schedule.desc.weeklyAt") vars.dow = String(c.wd);
    if (base.key === "schedule.desc.monthlyAt") vars.day = String(c.d);
  }
  return { key: base.key, vars };
}
