// Real-browser check of the diagram's mouse / trackpad assignment: a mouse wheel
// zooms by a fixed ratio per notch (whatever the OS reports), a trackpad
// two-finger scroll pans, a pinch zooms by the distance the fingers moved, under
// `backendStudio.twoFingerScroll` = "pan". The default is "zoom": every non-pinch wheel
// event zooms (Chrome on macOS sends a Magic Mouse in the trackpad's shape, so it
// cannot be told apart).
//
//   npm run build && node scripts/diagram-input.mjs
import { chromium } from "playwright";
import { html } from "./harness.mjs";

// One notch away from you, as each OS and browser reports it. `wheelDelta*` is not a
// WheelEvent init field, so it is defined on the event afterwards.
const NOTCHES = [
  ["Mac の Chrome", { deltaY: -4.000244140625 }, { wheelDeltaY: 120 }],
  ["Mac の Chrome で速く回して加速したとき", { deltaY: -40.00244140625 }, { wheelDeltaY: 120 }],
  ["Mac の Safari", { deltaY: -4.000244140625 }, { wheelDeltaY: 12 }],
  ["Windows の Chrome", { deltaY: -100 }, { wheelDeltaY: 120 }],
  ["Firefox", { deltaY: -3, deltaMode: 1 }, {}],
];

// The first pages run with the setting at "pan"; the default ("zoom") is checked on a new page below.
process.env.BS_TWO_FINGER_SCROLL = "pan";
const failures = [];
const check = (ok, what) => ok || failures.push(what);

const browser = await chromium.launch();
const errors = [];
// A fresh page per run: setContent uses document.write, so reusing a page leaks top-level globals.
const open = async () => {
  const p = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.setContent(html(["database"]), { waitUntil: "load" });
  await p.click('[data-tab="erd"]', { timeout: 5000 });
  await p.waitForSelector(".diagram-viewport .diagram-node", { timeout: 5000 });
  return p;
};
let page = await open();

// The diagram's transform: translate(x, y) scale(s)
const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const view = async () => {
  await frame();
  return read();
};
const read = () =>
  page.evaluate(() => {
    const m = /translate\(([-\d.e]+)px, ([-\d.e]+)px\) scale\(([-\d.e]+)\)/.exec(
      document.querySelector(".diagram-viewport .diagram").style.transform,
    );
    return { x: Number(m[1]), y: Number(m[2]), s: Number(m[3]) };
  });
const send = (init, legacy) =>
  page.evaluate(
    ({ init, legacy }) => {
      const vp = document.querySelector(".diagram-viewport");
      const r = vp.getBoundingClientRect();
      const e = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        clientX: r.x + 300,
        clientY: r.y + 200,
        ...init,
      });
      for (const [k, value] of Object.entries(legacy)) Object.defineProperty(e, k, { value });
      vp.dispatchEvent(e);
      return e.defaultPrevented;
    },
    { init, legacy },
  );
// The browser serializes style numbers to about 6 significant digits, so compare loosely.
const near = (a, b) => Math.abs(a - b) < 1e-3 * Math.max(1, Math.abs(a), Math.abs(b)) * 0.1;

const ratios = {};
for (const [what, init, legacy] of NOTCHES) {
  const a = await view();
  check(await send(init, legacy), `${what}: wheel の既定の動作が止まっていない`);
  const b = await view();
  ratios[what] = b.s / a.s;
  check(b.s > a.s, `${what}: 奥へ 1 目盛りで寄っていない (${a.s} → ${b.s})`);
  // The point under the cursor stays put.
  const [cx, cy] = [300, 200];
  check(
    near((cx - a.x) / a.s, (cx - b.x) / b.s) && near((cy - a.y) / a.s, (cy - b.y) / b.s),
    `${what}: カーソルの所へ寄っていない`,
  );
  const back = { ...init, deltaY: -init.deltaY };
  await send(back, Object.fromEntries(Object.entries(legacy).map(([k, v]) => [k, -v])));
  check(near((await view()).s, a.s), `${what}: 手前へ 1 目盛りで元の倍率に戻らない`);
}
const [first] = Object.values(ratios);
check(first > 1.08 && first < 1.2, `1 目盛りで ${first} 倍 (1 割ほど寄ってほしい)`);
for (const [what, r] of Object.entries(ratios))
  check(near(r, first), `${what}の 1 目盛りが ${r} 倍で、ほかの ${first} 倍とそろっていない`);

// Trackpad two-finger scroll: pans, zoom unchanged (wheelDelta is -3x delta in Chrome and Safari).
{
  const a = await view();
  await send({ deltaX: 40, deltaY: 60 }, { wheelDeltaX: -120, wheelDeltaY: -180 });
  const b = await view();
  check(near(b.s, a.s), "トラックパッドの 2 本指で倍率が変わった");
  check(
    near(b.x, a.x - 40) && near(b.y, a.y - 60),
    `トラックパッドの 2 本指で動いた量が違う (${b.x - a.x}, ${b.y - a.y})`,
  );
}
// Firefox's trackpad arrives in pixels without wheelDelta (Chromium fills it in on a constructed event, so zero it).
{
  const a = await view();
  await send({ deltaX: 10, deltaY: 25.5 }, { wheelDeltaX: 0, wheelDeltaY: 0 });
  const b = await view();
  check(near(b.s, a.s) && near(b.y, a.y - 25.5), "Firefox のトラックパッドの 2 本指が動かすになっていない");
}
// Pinch (ctrlKey wheel): zooms by the spread, the point under the cursor stays put.
{
  const a = await view();
  await send({ deltaY: -30, ctrlKey: true }, {});
  const b = await view();
  check(b.s > a.s, "ピンチを広げても寄らない");
  await send({ deltaY: 30, ctrlKey: true }, {});
  check(near((await view()).s, a.s), "ピンチを閉じても元に戻らない");
}
// Safari's pinch arrives as gesture*, and the page must not be zoomed with it.
{
  const a = await view();
  const out = await page.evaluate(() => {
    const vp = document.querySelector(".diagram-viewport");
    const r = vp.getBoundingClientRect();
    const send = (type, scale) => {
      const e = new Event(type, { bubbles: true, cancelable: true });
      for (const [k, value] of Object.entries({ scale, clientX: r.x + 300, clientY: r.y + 200 }))
        Object.defineProperty(e, k, { value });
      vp.dispatchEvent(e);
      return e.defaultPrevented;
    };
    return [send("gesturestart", 1), send("gesturechange", 1.5), send("gesturechange", 2)];
  });
  const b = await view();
  check(out.every(Boolean), "Safari のピンチで既定の動作が止まっていない (ページごと拡大される)");
  check(near(b.s / a.s, 2), `Safari のピンチで指を広げた倍率 (2 倍) だけ寄っていない (${b.s / a.s} 倍)`);
}
check(errors.length === 0, `ページのエラー: ${errors.join("; ")}`);

// Magic Mouse in Chrome on macOS: the trackpad's shape (wheelDeltaY = -3 x deltaY). Setting "pan": it pans.
{
  const a = await view();
  await send({ deltaX: 0, deltaY: -40 }, { wheelDeltaX: 0, wheelDeltaY: 120 });
  const b = await view();
  check(near(b.s, a.s) && near(b.y, a.y + 40), "動かすにしたとき、Magic Mouse の形のホイールが図を動かしていない");
}

// Default setting ("zoom"): a new page, since the host injects the setting before the webview loads.
{
  delete process.env.BS_TWO_FINGER_SCROLL;
  page = await open();
  const cases = [
    ["Magic Mouse の形(40 px・wheelDeltaY 120)", { deltaY: -40 }, { wheelDeltaX: 0, wheelDeltaY: 120 }, 0.4],
    ["トラックパッドの 2 本指(縦 12 px)", { deltaY: -12 }, { wheelDeltaX: 0, wheelDeltaY: 36 }, 0.12],
    ["マウスのホイール 1 目盛り(Windows の Chrome)", { deltaY: -100 }, { wheelDeltaY: 120 }, 1],
  ];
  for (const [what, init, legacy, n] of cases) {
    const a = await view();
    check(await send(init, legacy), `既定(拡大縮小)のとき、${what}で wheel の既定の動作が止まっていない`);
    const b = await view();
    check(near((300 - a.x) / a.s, (300 - b.x) / b.s), `既定(拡大縮小)のとき、${what}がカーソルの所へ寄っていない`);
    check(
      near(b.s / a.s, 0.88 ** -n),
      `既定(拡大縮小)のとき、${what}の倍率が ${0.88 ** -n} 倍でない (${b.s / a.s} 倍)`,
    );
  }
  {
    const a = await view();
    await send({ deltaX: 30, deltaY: 0 }, { wheelDeltaX: -90, wheelDeltaY: 0 });
    const b = await view();
    check(near(b.x, a.x) && near(b.y, a.y), "既定(拡大縮小)のとき、横だけのスクロールで図が動いた");
  }
  {
    const a = await view();
    await send({ deltaY: -30, ctrlKey: true }, {});
    const b = await view();
    check(b.s > a.s, "既定(拡大縮小)のときも、ピンチを広げても寄らない");
  }
}
check(errors.length === 0, `ページのエラー(既定): ${errors.join("; ")}`);

await browser.close();
if (failures.length) {
  console.error(`diagram-input: ${failures.length} failure(s)\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log("diagram-input: ok", JSON.stringify(ratios));
