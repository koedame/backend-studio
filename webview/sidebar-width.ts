// Width rules for the resizable screen sidebar. The splitter is operable with
// the mouse and the keyboard, and both paths land here so they can never drift
// apart — and so the keyboard contract is testable without a browser.

export const SIDEBAR_MIN = 180;
export const SIDEBAR_MAX = 560;
export const SIDEBAR_DEFAULT = 240;

/** Arrow-key nudge, and the coarser jump when Shift is held. */
const STEP = 16;
const STEP_COARSE = 64;

export const clampSidebarWidth = (w: number) => Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, w));

/** Where a key press moves the splitter, or null when the key is not one it
 *  answers — the caller leaves those events alone rather than swallowing them. */
export function nextSidebarWidth(key: string, width: number, coarse = false): number | null {
  const step = coarse ? STEP_COARSE : STEP;
  switch (key) {
    case "ArrowLeft":
      return clampSidebarWidth(width - step);
    case "ArrowRight":
      return clampSidebarWidth(width + step);
    case "Home":
      return SIDEBAR_MIN;
    case "End":
      return SIDEBAR_MAX;
    default:
      return null;
  }
}
