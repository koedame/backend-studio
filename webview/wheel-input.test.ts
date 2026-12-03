import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_TWO_FINGER_SCROLL,
  WHEEL_ZOOM,
  isTrackpad,
  notches,
  pinchZoomFactor,
  wheelAction,
  wheelZoomFactor,
} from "./wheel-input.ts";
import type { WheelLike } from "./wheel-input.ts";

const ev = (o: Partial<WheelLike>): WheelLike => ({ deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, ...o });

// One notch away from you, as each OS and browser reports it.
const NOTCH_EVENTS: [string, Partial<WheelLike>][] = [
  ["Mac の Chrome", { deltaY: -4.000244140625, wheelDeltaY: 120 }],
  ["Mac の Chrome で速く回して加速したとき", { deltaY: -40.00244140625, wheelDeltaY: 120 }],
  ["Mac の Safari", { deltaY: -4.000244140625, wheelDeltaY: 12 }],
  ["Windows の Chrome", { deltaY: -100, wheelDeltaY: 120 }],
  ["Firefox", { deltaY: -3, deltaMode: 1 }],
];

test("マウスのホイールを 1 目盛り奥へ回したとき、Mac・Windows・Firefox のどれでも同じ割合で寄ること", () => {
  for (const [what, init] of NOTCH_EVENTS) {
    assert.equal(notches(ev(init)), 1, `${what}の目盛りの数`);
    assert.ok(Math.abs(wheelZoomFactor(ev(init)) - 1 / WHEEL_ZOOM) < 1e-12, `${what}の倍率`);
  }
});

test("マウスのホイールを 1 目盛り手前へ回したとき、奥へ回したときと逆数の割合で引くこと", () => {
  for (const [what, init] of NOTCH_EVENTS) {
    const back = ev({
      ...init,
      deltaY: -(init.deltaY ?? 0),
      wheelDeltaY: init.wheelDeltaY === undefined ? undefined : -init.wheelDeltaY,
    });
    const there = wheelZoomFactor(ev(init));
    assert.ok(Math.abs(wheelZoomFactor(back) * there - 1) < 1e-12, `${what}で元に戻らない`);
  }
});

test("マウスのホイールを 3 目盛り回したとき、Chrome では 3 目盛りぶん寄ること", () => {
  assert.equal(notches(ev({ deltaY: -300, wheelDeltaY: 360 })), 3);
});

test("マウスのホイールがどの OS・ブラウザの形のときも、トラックパッドとは見なされないこと", () => {
  for (const [what, init] of NOTCH_EVENTS) assert.equal(isTrackpad(ev(init)), false, what);
});

test("トラックパッドの 2 本指のとき、wheelDelta が delta の -3 倍の形(Chrome・Safari)も、ピクセル単位の Firefox も、トラックパッドと見なされること", () => {
  assert.equal(isTrackpad(ev({ deltaX: 5, deltaY: 12, wheelDeltaX: -15, wheelDeltaY: -36 })), true);
  assert.equal(isTrackpad(ev({ deltaX: 7, deltaY: 0, wheelDeltaX: -21, wheelDeltaY: 0 })), true);
  assert.equal(isTrackpad(ev({ deltaX: 2.5, deltaY: 9 })), true);
});

test("ピンチ(ctrlKey 付きの wheel)のとき、トラックパッドの 2 本指とは見なされず、指を広げた量で寄ること", () => {
  const spread = ev({ ctrlKey: true, deltaY: -10, wheelDeltaY: 30 });
  assert.equal(isTrackpad(spread), false);
  assert.ok(pinchZoomFactor(spread) > 1);
  assert.ok(pinchZoomFactor(ev({ ctrlKey: true, deltaY: -20 })) > pinchZoomFactor(ev({ ctrlKey: true, deltaY: -10 })));
  assert.ok(pinchZoomFactor(ev({ ctrlKey: true, deltaY: 10 })) < 1);
});

// Chrome on macOS builds a Magic Mouse / smooth-scrolling wheel event like a trackpad's:
// wheelDeltaY = -3 x deltaY, with the pixel delta a multiple of 40 px when it is fast.
const MAGIC_MOUSE = ev({ deltaY: -40, wheelDeltaY: 120 });
const TRACKPAD_SWIPE = ev({ deltaX: 5, deltaY: 12, wheelDeltaX: -15, wheelDeltaY: -36 });

test("2 本指のスクロールを動かすにしたとき、トラックパッドは図を動かし、マウスのホイールは拡大縮小になること", () => {
  assert.equal(wheelAction(TRACKPAD_SWIPE, "pan"), "pan");
  assert.equal(wheelAction(ev(NOTCH_EVENTS[0][1]), "pan"), "zoom");
});

test("2 本指のスクロールを動かすにしたとき、Magic Mouse のようにトラックパッドと同じ形で届くホイールは動かすになること", () => {
  assert.equal(wheelAction(MAGIC_MOUSE, "pan"), "pan");
});

test("2 本指のスクロールの既定のとき、Magic Mouse の形(deltaY -40・wheelDeltaY 120)が図を寄せ、動かすにすると動かすこと", () => {
  assert.equal(wheelAction(MAGIC_MOUSE, DEFAULT_TWO_FINGER_SCROLL), "zoom");
  assert.equal(wheelAction(MAGIC_MOUSE, "pan"), "pan");
});

test("2 本指のスクロールの既定が、package.json の設定の既定と一致すること", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(
    pkg.contributes.configuration.properties["backendStudio.twoFingerScroll"].default,
    DEFAULT_TWO_FINGER_SCROLL,
  );
});

test("2 本指のスクロールを拡大縮小にしたとき、トラックパッドも Magic Mouse もマウスのホイールも、見分けずに全部拡大縮小になること", () => {
  assert.equal(wheelAction(TRACKPAD_SWIPE, "zoom"), "zoom");
  assert.equal(wheelAction(MAGIC_MOUSE, "zoom"), "zoom");
  for (const [what, init] of NOTCH_EVENTS) assert.equal(wheelAction(ev(init), "zoom"), "zoom", what);
});

test("2 本指のスクロールがどちらの設定でも、ピンチはピンチのままであること", () => {
  const pinch = ev({ ctrlKey: true, deltaY: -10 });
  assert.equal(wheelAction(pinch, "pan"), "pinch");
  assert.equal(wheelAction(pinch, "zoom"), "pinch");
});

test("トラックパッドと同じ形で 40 px(= wheelDeltaY 120)が届いたとき、1 目盛りに数えず距離で測ること", () => {
  assert.equal(notches(MAGIC_MOUSE), 0.4);
  assert.ok(wheelZoomFactor(MAGIC_MOUSE) < 1 / WHEEL_ZOOM ** 0.5 && wheelZoomFactor(MAGIC_MOUSE) > 1);
});

test("トラックパッドと同じ形で 40 px の倍数が続いたとき、倍率が目盛りの数に比例せず距離に比例すること", () => {
  const f = (px: number) => wheelZoomFactor(ev({ deltaY: -px, wheelDeltaY: 3 * px }));
  assert.ok(Math.abs(f(80) - f(40) ** 2) < 1e-12);
  assert.ok(Math.abs(f(120) - f(40) ** 3) < 1e-12);
});

test("トラックパッドと同じ形で Safari の 1 目盛りと同じ px が届いたとき、1 目盛りに数えず距離で測ること", () => {
  assert.equal(notches(ev({ deltaY: -4.000244140625, wheelDeltaY: 3 * 4.000244140625 })), 0.04000244140625);
});

test("2 本指で拡大縮小するとき、指を戻した向きは元に戻る割合になること", () => {
  const there = wheelZoomFactor(ev({ deltaY: -12, wheelDeltaY: 36 }));
  const back = wheelZoomFactor(ev({ deltaY: 12, wheelDeltaY: -36 }));
  assert.ok(Math.abs(there * back - 1) < 1e-12);
});
