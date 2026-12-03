/** Values the extension accepts for its own `backendStudio.*` settings when they
 *  arrive in a webview message. Keep `LANGUAGES` equal to the `enum` of
 *  `backendStudio.language` in package.json (a test checks this). */
export const LANGUAGES: readonly string[] = ["auto", "en", "ja"];

/** Keep equal to the `enum` of `backendStudio.twoFingerScroll` in package.json (a test checks this). */
export const TWO_FINGER_SCROLL: readonly string[] = ["pan", "zoom"];

/** Keep equal to the `default` of `backendStudio.twoFingerScroll` in package.json (a test checks this). */
export const DEFAULT_TWO_FINGER_SCROLL = "zoom";

/** A time zone is "auto" or an IANA name this runtime knows. */
function isTimeZone(v: string): boolean {
  if (v === "auto") return true;
  try {
    new Intl.DateTimeFormat("en", { timeZone: v });
    return true;
  } catch {
    return false;
  }
}

/** Validate the value of a setting update from the webview; returns it unchanged
 *  or throws. The payload is untyped at runtime, so the type is checked as well. */
export function checkSettingValue(key: string, value: unknown): string | boolean {
  switch (key) {
    case "onlineChecks":
      if (typeof value !== "boolean") throw new Error("onlineChecks must be true or false");
      return value;
    case "language":
      if (typeof value !== "string" || !LANGUAGES.includes(value))
        throw new Error(`language must be one of: ${LANGUAGES.join(", ")}`);
      return value;
    case "twoFingerScroll":
      if (typeof value !== "string" || !TWO_FINGER_SCROLL.includes(value))
        throw new Error(`twoFingerScroll must be one of: ${TWO_FINGER_SCROLL.join(", ")}`);
      return value;
    case "timezone":
      if (typeof value !== "string" || !isTimeZone(value))
        throw new Error("timezone must be 'auto' or an IANA time zone name");
      return value;
    default:
      throw new Error(`Unknown setting: ${key}`);
  }
}
