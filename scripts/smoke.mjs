// Automated counterpart to render.mjs: walks every screen the app offers and
// fails the run on anything a screenshot would have shown a human — a crash, an
// exception in the console, a screen that renders nothing, or chrome whose
// children escape their bars. This is the visual check the local gate runs
// (`npm run ci`); render.mjs stays the tool for looking at a screen by hand.
//
//   npm run build && node scripts/smoke.mjs
//
// The screen list is read out of the rendered activity bar, so a new area or tab
// is covered the moment it ships — there is no list here to forget to update.
//
// The walk ends with a containment check: a screen that crashes has to stay
// inside its own error boundary, leaving the activity bar and the other screens
// usable. Without one, a single broken screen blanks the webview and every screen
// after it in this walk becomes unreachable.
import { chromium } from "playwright";
import { html, chromeIssues } from "./harness.mjs";

// The two widths the UI has to survive: a wide editor tab, and the VS Code
// sidebar, where the top bar has to crush its tabs without bleeding into the body.
const VIEWPORTS = [
  { name: "editor", width: 1440, height: 1000 },
  { name: "sidebar", width: 480, height: 900 },
];

// A screen that never appears is a failure, not something to wait 30s for.
const CLICK_TIMEOUT = 5000;
// Screens paint asynchronously — the bridge stub answers on a macrotask and the
// ERD lays out in a promise — and a few render nothing at all until their data
// lands. So poll for painted content instead of sleeping a fixed amount: a slow
// screen is not the same thing as an empty one, and a fixed sleep turns the
// difference into a coin flip. React swaps the screen synchronously on the click,
// so what we poll is always the screen we just opened.
const PAINT_TIMEOUT = 3000;

const failures = [];
const fail = (where, what) => failures.push(`${where}: ${what}`);

/** Is `.main` showing anything? Returns the reason it isn't, or null. */
const paintIssue = () => {
  const main = document.querySelector(".main");
  if (!main) return "no .main element";
  if (!main.textContent.trim() && !main.querySelector("svg, img, canvas, input")) return ".main rendered empty";
  return null;
};

async function waitForPaint(page) {
  const deadline = Date.now() + PAINT_TIMEOUT;
  for (;;) {
    const issue = await page.evaluate(paintIssue);
    if (!issue || Date.now() > deadline) return issue;
    await page.waitForTimeout(100);
  }
}

const browser = await chromium.launch();
let checked = 0;

for (const vp of VIEWPORTS) {
  const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));

  await page.setContent(html(undefined), { waitUntil: "load" });
  await page.waitForSelector(".activity-bar", { timeout: 10000 });

  const areas = await page.$$eval("[data-area]", (els) => els.map((el) => el.getAttribute("data-area")));
  if (areas.length < 2) throw new Error(`activity bar exposed ${areas.length} areas — the harness is not rendering`);

  // `null` = the settings screen, which hangs off its own pinned button rather
  // than the area list but is still a screen that must render.
  for (const area of [...areas, null]) {
    const at = `${vp.name} ${area ?? "settings"}`;
    // Each screen renders inside its own error boundary, so a screen that throws
    // leaves the activity bar standing and the walk goes on to the next one. A
    // click that lands nowhere is only fatal when the bar itself is gone — then
    // the shell came down and there is nothing left to walk.
    try {
      await page.click(area ? `[data-area="${area}"]` : "[data-settings]", { timeout: CLICK_TIMEOUT });
    } catch {
      if (!(await page.$(".activity-bar"))) {
        fail(at, "the activity bar is gone — an earlier screen took the webview down");
        break;
      }
      fail(at, "its activity bar entry did not open");
      for (const e of errors.splice(0)) fail(at, `console error: ${e}`);
      continue;
    }
    // The first tab is already open; let it paint before reading the tab strip.
    await waitForPaint(page);
    const tabs = await page.$$eval("[data-tab]", (els) => els.map((el) => el.getAttribute("data-tab")));
    for (const tab of tabs.length ? tabs : [null]) {
      const where = `${at}${tab ? `#${tab}` : ""}`;
      checked++;
      try {
        if (tab) await page.click(`[data-tab="${tab}"]`, { timeout: CLICK_TIMEOUT });

        const painted = await waitForPaint(page);
        if (painted) fail(where, painted);
        // The boundary contains a crash instead of blanking the webview, which
        // also means a crashed screen paints. So the crash has to be reported on
        // its own — as this screen's failure, and only this screen's.
        if (await page.$("[data-screen-error]")) fail(where, "crashed while rendering (its error boundary caught it)");

        for (const issue of await page.evaluate(chromeIssues)) fail(where, issue);
      } catch (e) {
        fail(where, String(e.message).split("\n")[0]);
      }
      // Errors logged while this screen was on show. Read last so a crash during
      // the checks above still attributes its console output to this screen.
      for (const e of errors.splice(0)) fail(where, `console error: ${e}`);
    }
  }
  await page.close();
}

// ---- containment: one screen's crash has to stay inside that screen ---------
// Answering `routes.list` with null makes the Routes screen throw while it renders
// (it reads `state.data.routers`). Everything outside that screen has to survive:
// the activity bar, the crashed screen's own frame, and the other screens.
const CRASH_AREA = "routes";
const CRASH_CHANNEL = "routes.list";
const OTHER_AREA = "database";

async function checkContainment() {
  const at = "boundary";
  const page = await browser.newPage({ viewport: { width: VIEWPORTS[0].width, height: VIEWPORTS[0].height } });
  await page.setContent(html(undefined, false, CRASH_CHANNEL), { waitUntil: "load" });
  await page.waitForSelector(".activity-bar", { timeout: 10000 });
  await page.click(`[data-area="${CRASH_AREA}"]`, { timeout: CLICK_TIMEOUT });
  const caught = await page.waitForSelector("[data-screen-error]", { timeout: CLICK_TIMEOUT }).catch(() => null);

  if (!(await page.$(".activity-bar"))) {
    // The regression this guards: one screen's crash used to blank the webview.
    fail(at, `${CRASH_AREA} crashing took the whole webview down — screens are not inside an error boundary`);
    await page.close();
    return;
  }
  if (!caught) {
    // Nothing crashed, so nothing here was exercised. Say so loudly rather than
    // passing: the fixture has to be replaced with one that does crash the screen.
    fail(at, `${CRASH_CHANNEL} answered with null no longer crashes ${CRASH_AREA} — this check proves nothing`);
    await page.close();
    return;
  }
  // The fallback keeps the screen's own chrome, so the tab strip is still there
  // to step to a sibling tab, and it offers a way to try the screen again.
  if (!(await page.$(".topbar"))) fail(at, "the crashed screen's error state dropped its top bar");
  if (!(await page.$("[data-screen-error] .btn"))) fail(at, "the crashed screen's error state offers no way to retry");

  // Another screen still works, and does not inherit the error.
  await page.click(`[data-area="${OTHER_AREA}"]`, { timeout: CLICK_TIMEOUT }).catch(() => {
    fail(at, `${OTHER_AREA} is unreachable after ${CRASH_AREA} crashed`);
  });
  const painted = await waitForPaint(page);
  if (painted) fail(at, `${OTHER_AREA} after the crash: ${painted}`);
  if (await page.$("[data-screen-error]"))
    fail(at, `${OTHER_AREA} inherited the error state of another screen's crash`);

  // Retrying a screen whose data is still broken crashes it again — that second
  // crash has to stay contained too, not escape the boundary that just reset.
  await page.click(`[data-area="${CRASH_AREA}"]`, { timeout: CLICK_TIMEOUT });
  await page.click("[data-screen-error] .btn", { timeout: CLICK_TIMEOUT });
  const again = await page.waitForSelector("[data-screen-error]", { timeout: CLICK_TIMEOUT }).catch(() => null);
  if (!(await page.$(".activity-bar"))) fail(at, "retrying a crashed screen took the activity bar down");
  else if (!again) fail(at, "retrying a crashed screen left neither a working screen nor an error state");
  await page.close();
}

await checkContainment();

await browser.close();

if (failures.length) {
  console.error(`smoke: ${failures.length} problem(s) across ${checked} screen renders\n`);
  for (const f of failures) console.error(`  ${f}`);
  process.exit(1);
}
console.log(`smoke: ${checked} screen renders clean, and a crashed screen stayed inside its boundary`);
