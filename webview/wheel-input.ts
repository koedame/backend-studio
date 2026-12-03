// How a `wheel` event is read on a zoomable canvas: a mouse wheel zooms by a
// fixed ratio per notch, a trackpad two-finger scroll pans (or zooms, when the
// user chose so in the settings), a pinch zooms by the distance the fingers moved.

export interface WheelLike {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  // Legacy fields: Chrome and Safari still send them, Firefox does not.
  wheelDeltaX?: number;
  wheelDeltaY?: number;
}

/** Scale factor for one mouse-wheel notch. */
export const WHEEL_ZOOM = 0.88;

// Safari on macOS reports one notch as 0.1 line x 40 px, and a fast spin as a multiple of it.
const MAC_NOTCH_PX = 4.000244140625;

/** What a two-finger scroll does: move the canvas, or zoom it (`backendStudio.twoFingerScroll`). */
export type TwoFingerScroll = "pan" | "zoom";

/** Keep equal to the `default` of `backendStudio.twoFingerScroll` in package.json (a test checks this).
 *  `zoom`, so that a Magic Mouse or a smooth-scrolling wheel zooms without a setting. */
export const DEFAULT_TWO_FINGER_SCROLL: TwoFingerScroll = "zoom";

/**
 * Mouse wheel and trackpad two-finger scroll both arrive as `wheel`, so tell them
 * apart by the shape of the values. Chrome and Safari send `wheelDeltaY` as -3x
 * `deltaY` for a trackpad and in steps of 120 for a wheel. Firefox has no
 * `wheelDelta`: a trackpad arrives in pixels, a wheel in lines.
 * A pinch (ctrlKey) is neither.
 *
 * Chrome on macOS also builds the trackpad shape for a Magic Mouse and for a mouse
 * with smooth scrolling (any device that reports continuous values), so those
 * count as a trackpad here. That is why the user can choose `zoom` for the scroll.
 */
export function isTrackpad(e: WheelLike): boolean {
  if (e.ctrlKey) return false;
  const [w, d] = e.wheelDeltaY ? [e.wheelDeltaY, e.deltaY] : [e.wheelDeltaX ?? 0, e.deltaX];
  return w ? w === -3 * d : e.deltaMode === 0;
}

/** `wheelDeltaY` is -3x `deltaY` (in magnitude): the shape of a continuous device, not of a wheel notch. */
function trackpadShaped(e: WheelLike): boolean {
  const w = Math.abs(e.wheelDeltaY || 0);
  return w !== 0 && w === 3 * Math.abs(e.deltaY);
}

/** What a non-pinch wheel event does, given the user's choice for a two-finger scroll.
 *  `zoom` does not tell the devices apart: every wheel event zooms. */
export function wheelAction(e: WheelLike, twoFingerScroll: TwoFingerScroll): "pinch" | "pan" | "zoom" {
  if (e.ctrlKey) return "pinch";
  if (twoFingerScroll === "zoom") return "zoom";
  return isTrackpad(e) ? "pan" : "zoom";
}

/** How many notches a mouse-wheel event is, whatever the OS and browser report. */
export function notches(e: WheelLike): number {
  const d = Math.abs(e.deltaY);
  const w = Math.abs(e.wheelDeltaY || 0);
  if (e.deltaMode === 1) return d / 3; // Firefox: 3 lines per notch
  if (e.deltaMode === 2) return d; // pages
  // A continuous device (trackpad, Magic Mouse) can report a multiple of 40 px, which would
  // read as a notch and make the zoom jump: it is measured by distance instead.
  if (!trackpadShaped(e)) {
    if (w && w % 120 === 0) return w / 120; // Chrome: 120 per notch, before macOS acceleration
    const k = d / MAC_NOTCH_PX; // Safari on macOS
    if (k >= 1 && Math.abs(k - Math.round(k)) < 1e-6) return 1;
  }
  return d / 100; // other pixel deltas: one notch is 100 px on Windows
}

/** Scale factor for a mouse-wheel event: scrolling away from you (deltaY < 0) zooms in. */
export function wheelZoomFactor(e: WheelLike): number {
  return WHEEL_ZOOM ** (Math.sign(e.deltaY) * notches(e));
}

/** Scale factor for a pinch sent as a ctrlKey wheel. */
export function pinchZoomFactor(e: Pick<WheelLike, "deltaY">): number {
  return Math.exp(-e.deltaY * 0.002);
}
