// Date/time formatting honoring the user's chosen display time zone
// (backendStudio.timezone, injected via ExtensionSettings). The host stores
// instants in UTC / a daemon zone; every user-facing date is rendered through
// here so a single setting controls the whole UI.
//
// The formatters take locale + tz as parameters so they unit-test without a
// `window` (the component-facing defaults resolve from the injected settings).

import { getSettings } from "./config.ts";
import { uiLocale } from "./i18n.ts";

/** Whether a string is an IANA zone Intl accepts (e.g. "Asia/Tokyo"). */
export function isValidTimeZone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The display zone from settings, or undefined to use the host's local zone.
 *  "auto"/empty/invalid all fall back to the system zone (undefined). */
export function displayTimeZone(): string | undefined {
  const tz = getSettings().timezone;
  if (!tz || tz === "auto") return undefined;
  return isValidTimeZone(tz) ? tz : undefined;
}

/** The concrete IANA zone used for display — the setting if set, otherwise this
 *  machine's zone (never undefined). For callers that must *name* the zone (the
 *  cron phrase converts a fire time into it) rather than let toLocaleString
 *  default to the system zone. */
export function effectiveTimeZone(): string {
  return displayTimeZone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Short zone label for a rendered time, e.g. "JST" (ja) / "GMT+9" (en) / "UTC"
 *  / "EST" — so a displayed datetime is never ambiguous about its zone. Locale-
 *  and date-aware (DST) via Intl's short zone name; the abbreviation a given zone
 *  gets depends on the locale (ja shows "JST" where en shows "GMT+9"). Every
 *  formatter below appends this so no datetime is shown without its zone. */
export function tzAbbrev(date: Date, locale: string = uiLocale(), tz = displayTimeZone()): string {
  const part = new Intl.DateTimeFormat(locale, { timeZone: tz, timeZoneName: "short", hour: "2-digit" })
    .formatToParts(date)
    .find((p) => p.type === "timeZoneName");
  return part?.value ?? "";
}

/** Absolute date + time + zone, e.g. "Jan 2, 2026, 12:04 GMT+9" — for upcoming-run
 *  lists. */
export function formatDateTime(date: Date, locale: string = uiLocale(), tz = displayTimeZone()): string {
  const base = date.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short", timeZone: tz });
  return `${base} ${tzAbbrev(date, locale, tz)}`;
}

/** Time of day + zone, 24h "HH:MM:SS JST" — for dense log lines. */
export function formatTimeOfDay(date: Date, locale: string = uiLocale(), tz = displayTimeZone()): string {
  const base = date.toLocaleTimeString(locale, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZone: tz,
  });
  return `${base} ${tzAbbrev(date, locale, tz)}`;
}

/** Sortable "YYYY-MM-DD HH:MM:SS JST" in the display zone — for data-grid
 *  timestamp cells, where a stable, locale-independent layout matters more than
 *  prose. The zone token is appended so every cell states its zone (it's constant
 *  across cells, so sortability is preserved). */
export function formatTimestamp(date: Date, tz = displayTimeZone()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZone: tz,
  }).formatToParts(date);
  const g = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${g("year")}-${g("month")}-${g("day")} ${g("hour")}:${g("minute")}:${g("second")} ${tzAbbrev(date, uiLocale(), tz)}`;
}
