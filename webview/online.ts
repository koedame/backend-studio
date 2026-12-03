import { getSettings } from "./config";
import { t } from "./i18n";

/** True unless the user turned `backendStudio.onlineChecks` on (injected by the host). */
export function onlineChecksOff(): boolean {
  return getSettings().onlineChecks !== true;
}

/** The "couldn't check" text for an online lookup. When online checks
 *  are off (the default), say that — the usual "offline?" wording would send them looking for
 *  a network problem that isn't there. */
export function notCheckedText(key: string, short = false): string {
  return onlineChecksOff() ? t(short ? "online.off.short" : "online.off") : t(key);
}
