import { useMemo, useState } from "react";
import type { ScreenProps } from "../screens";
import { ScreenFrame } from "../ui";
import { getSettings } from "../config";
import { request } from "../bridge";
import { t } from "../i18n";
import { DEFAULT_TWO_FINGER_SCROLL } from "../wheel-input";

/** Backend Studio's own preferences (extension settings), not the project's
 *  .backend.yml. Writing a value posts settings.update to the host, which updates
 *  the global VS Code configuration and reloads the webview. */
export function SettingsScreen({ screen, tabs, context }: ScreenProps) {
  const [language, setLanguage] = useState(getSettings().language ?? "auto");
  const [timezone, setTimezone] = useState(getSettings().timezone ?? "auto");
  const [twoFingerScroll, setTwoFingerScroll] = useState<string>(
    getSettings().twoFingerScroll ?? DEFAULT_TWO_FINGER_SCROLL,
  );
  const [onlineChecks, setOnlineChecks] = useState(getSettings().onlineChecks ?? false);
  const [error, setError] = useState<string | null>(null);

  // Every IANA zone the runtime knows, so any value is selectable; fall back to a
  // small common set on older runtimes without Intl.supportedValuesOf.
  const zones = useMemo(supportedTimeZones, []);
  const systemZone = useMemo(systemTimeZone, []);

  const update = async <V extends string | boolean>(key: string, value: V, apply: (v: V) => void) => {
    apply(value); // optimistic — the host reloads the webview on success
    setError(null);
    try {
      await request("settings.update", { key, value });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <ScreenFrame screen={screen} tabs={tabs} context={context}>
      <div className="settings">
        <p className="settings-subtitle">{t("settings.subtitle")}</p>
        <section className="settings-section">
          <h4 className="settings-section-title">{t("settings.general")}</h4>
          <div className="settings-row">
            <div className="settings-row-text">
              <label className="settings-label" htmlFor="bs-language">
                {t("settings.language")}
              </label>
              <p className="settings-desc">{t("settings.language.desc")}</p>
            </div>
            <select
              id="bs-language"
              className="settings-control"
              value={language}
              onChange={(e) => void update("language", e.target.value, setLanguage)}
            >
              <option value="auto">{t("settings.language.auto")}</option>
              <option value="en">English</option>
              <option value="ja">日本語</option>
            </select>
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <label className="settings-label" htmlFor="bs-timezone">
                {t("settings.timezone")}
              </label>
              <p className="settings-desc">{t("settings.timezone.desc")}</p>
            </div>
            <select
              id="bs-timezone"
              className="settings-control"
              value={timezone}
              onChange={(e) => void update("timezone", e.target.value, setTimezone)}
            >
              <option value="auto">{t("settings.timezone.auto", { zone: systemZone })}</option>
              {zones.map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </select>
          </div>
          <div className="settings-row">
            <div className="settings-row-text">
              <label className="settings-label" htmlFor="bs-two-finger-scroll">
                {t("settings.twoFingerScroll")}
              </label>
              <p className="settings-desc">{t("settings.twoFingerScroll.desc")}</p>
            </div>
            <select
              id="bs-two-finger-scroll"
              className="settings-control"
              value={twoFingerScroll}
              onChange={(e) => void update("twoFingerScroll", e.target.value, setTwoFingerScroll)}
            >
              <option value="pan">{t("settings.twoFingerScroll.pan")}</option>
              <option value="zoom">{t("settings.twoFingerScroll.zoom")}</option>
            </select>
          </div>
        </section>
        <section className="settings-section">
          <h4 className="settings-section-title">{t("settings.online")}</h4>
          <div className="settings-row">
            <div className="settings-row-text">
              <label className="settings-label" htmlFor="bs-online-checks">
                {t("settings.online.label")}
              </label>
              <p className="settings-desc">{t("settings.online.desc")}</p>
            </div>
            <input
              id="bs-online-checks"
              type="checkbox"
              className="settings-check"
              checked={onlineChecks}
              onChange={(e) => void update("onlineChecks", e.target.checked, setOnlineChecks)}
            />
          </div>
        </section>
        {error && <p className="settings-error">{t("settings.saveError", { error })}</p>}
      </div>
    </ScreenFrame>
  );
}

function supportedTimeZones(): string[] {
  const sv = (Intl as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
  try {
    if (typeof sv === "function") return sv("timeZone");
  } catch {
    /* fall through to the common set */
  }
  return [
    "UTC",
    "America/New_York",
    "America/Chicago",
    "America/Denver",
    "America/Los_Angeles",
    "America/Sao_Paulo",
    "Europe/London",
    "Europe/Paris",
    "Europe/Berlin",
    "Europe/Moscow",
    "Asia/Dubai",
    "Asia/Kolkata",
    "Asia/Shanghai",
    "Asia/Singapore",
    "Asia/Tokyo",
    "Asia/Seoul",
    "Australia/Sydney",
    "Pacific/Auckland",
  ];
}

function systemTimeZone(): string {
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}
