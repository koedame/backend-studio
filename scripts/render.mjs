// Screenshot driver for the render harness: loads the built webview bundle in
// Chromium with the stubbed VS Code bridge from `harness.mjs` and screenshots
// each requested screen. This is how we visually verify webview UI (per the
// project's verify rule) — unit tests can't see layout, crow's-foot lines,
// badges, etc. For the automated pass/fail version, see `smoke.mjs`.
//
//   npm run build && node scripts/render.mjs [screen...]
//
// Screens default to erd/docker/env. Output: .shot-<screen>.png (gitignored).
import { chromium } from "playwright";
import { join } from "node:path";
import { root, html, chromeIssues } from "./harness.mjs";

const targets = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ["@", "@containers#docker", "@database#erd", "env"];

const browser = await chromium.launch();

for (const target of targets) {
  const full = target.startsWith("@");
  // `^nodeId` suffix clicks a diagram node (to capture the selection highlight).
  const [base, clickNode] = (full ? target.slice(1) : target).split("^");
  const [areaId, tabId] = base.split("#");
  // Fresh page per render: setContent uses document.write, so reusing one page
  // leaks top-level globals (DATA) between renders.
  // BS_VIEWPORT=WxH overrides the window size (e.g. 420x800 ≈ the VS Code
  // sidebar) to verify narrow-layout behavior.
  const [vw, vh] = (process.env.BS_VIEWPORT || "1440x1000").split("x").map(Number);
  const page = await browser.newPage({ viewport: { width: vw || 1440, height: vh || 1000 } });
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));

  const stall = clickNode === "loading" ? true : clickNode?.startsWith("stall:") ? clickNode.slice(6) : false;
  // The Tools screen (^tools / ^rmtool:<id>) needs a configured multi-tool project
  // so the active list and removal summaries have something to show.
  const manageTools =
    clickNode === "tools" || (clickNode && (clickNode.startsWith("rmtool:") || clickNode.startsWith("rmconn:")));
  const renderTools = manageTools ? ["database", "containers", "packages", "cicd"] : full ? undefined : [areaId];
  await page.setContent(html(renderTools, stall), { waitUntil: "load" });
  await page.waitForSelector(".activity-bar", { timeout: 5000 }).catch(() => {});
  if (areaId === "settings") await page.click("[data-settings]", { timeout: 2000 }).catch(() => {});
  else if (full && areaId) await page.click(`[data-area="${areaId}"]`, { timeout: 2000 }).catch(() => {});
  if (tabId) await page.click(`[data-tab="${tabId}"]`, { timeout: 2000 }).catch(() => {});
  // `^node` clicks a node; `^zoom` clicks the control; `^pan`/`^wheel`/`^scroll`
  // simulate the real whiteboard gestures. A ctrlKey wheel is a pinch → zoom toward
  // the cursor; a mouse-wheel notch zooms by a fixed ratio; a trackpad two-finger
  // scroll pans. So `^wheel` dispatches a ctrlKey wheel (pinch), `^notch` one mouse-wheel
  // notch (zoom), `^scroll` a trackpad two-finger scroll (pan); `^pan` is a background drag.
  //
  // Ground truth for the centering gestures (`^erd100` / `^erdrecenter`): the
  // selected node's center offset from the viewport center, plus the zoom label.
  const measureCenter = () => {
    const vp = document.querySelector(".diagram-viewport");
    const node = document.querySelector(".diagram-node.sel");
    if (!vp || !node) return "no selected node";
    const v = vp.getBoundingClientRect();
    const n = node.getBoundingClientRect();
    const dx = Math.round(n.x + n.width / 2 - (v.x + v.width / 2));
    const dy = Math.round(n.y + n.height / 2 - (v.y + v.height / 2));
    const zoom = document.querySelector(".diagram-controls .zoom-label")?.textContent ?? "?";
    return `dx=${dx} dy=${dy} zoom=${zoom}`;
  };
  if (clickNode === "zoom") {
    for (let z = 0; z < 3; z++)
      await page.click('.diagram-controls button[title="Zoom in"]', { timeout: 2000 }).catch(() => {});
  } else if (clickNode === "pan") {
    await page.mouse.move(950, 620); // empty background area
    await page.mouse.down();
    await page.mouse.move(700, 470, { steps: 8 });
    await page.mouse.move(620, 420, { steps: 8 });
    await page.mouse.up();
  } else if (clickNode === "wheel") {
    // Pinch-to-zoom: the trackpad emits a ctrlKey wheel (page.mouse.wheel can't set it).
    // Wait for the canvas first — the ERD lays out asynchronously.
    await page.waitForSelector(".diagram-viewport", { timeout: 3000 }).catch(() => {});
    await page.evaluate(() =>
      document.querySelector(".diagram-viewport")?.dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: -240,
          ctrlKey: true,
          clientX: 650,
          clientY: 300,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
  } else if (clickNode === "notch") {
    // One mouse-wheel notch away from you (Mac Chrome's shape: deltaY 4, wheelDeltaY 120) → zoom in.
    await page.waitForSelector(".diagram-viewport", { timeout: 3000 }).catch(() => {});
    await page.evaluate(() => {
      const e = new WheelEvent("wheel", {
        deltaY: -4.000244140625,
        clientX: 650,
        clientY: 300,
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(e, "wheelDeltaY", { value: 120 });
      document.querySelector(".diagram-viewport")?.dispatchEvent(e);
    });
  } else if (clickNode === "scroll") {
    // Trackpad two-finger scroll → pan the canvas (wheelDelta is -3x delta, as Chrome and Safari send it).
    await page.waitForSelector(".diagram-viewport", { timeout: 3000 }).catch(() => {});
    await page.evaluate(() => {
      const e = new WheelEvent("wheel", {
        deltaX: 120,
        deltaY: 180,
        clientX: 650,
        clientY: 400,
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(e, "wheelDeltaX", { value: -360 });
      Object.defineProperty(e, "wheelDeltaY", { value: -540 });
      document.querySelector(".diagram-viewport")?.dispatchEvent(e);
    });
  } else if (clickNode?.startsWith("sidebar-wide")) {
    // `^sidebar-wide[:px]` drags the list sidebar's resize handle to the right to
    // verify the sidebar widens (default +160px).
    const dx = clickNode.includes(":") ? Number(clickNode.split(":")[1]) : 160;
    const box = await page
      .locator("[data-sidebar-resize]")
      .boundingBox()
      .catch(() => null);
    if (box) {
      await page.mouse.move(box.x + box.width / 2, box.y + 200);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + dx, box.y + 200, { steps: 10 });
      await page.mouse.up();
    }
  } else if (clickNode === "escape") {
    await page.click('[data-node="posts"]', { timeout: 2000 }).catch(() => {}); // select
    await page.waitForTimeout(150);
    await page.keyboard.press("Escape"); // should clear the selection
  } else if (clickNode === "tools") {
    // `^tools` opens the Tools screen (active tools + add picker).
    await page.click("[data-manage-tools]", { timeout: 2000 }).catch(() => {});
  } else if (clickNode?.startsWith("rmtool:")) {
    // `^rmtool:<id>` opens the Tools screen and clicks Remove on that tool → confirm.
    await page.click("[data-manage-tools]", { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(50);
    await page.click(`[data-tool="${clickNode.slice(7)}"] .tool-remove`, { timeout: 2000 }).catch(() => {});
  } else if (clickNode?.startsWith("rmconn:")) {
    // `^rmconn:<name>` opens the Tools screen and clicks delete on one DB connection → confirm.
    await page.click("[data-manage-tools]", { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(50);
    await page.click(`[data-del-conn="${clickNode.slice(7)}"]`, { timeout: 2000 }).catch(() => {});
  } else if (clickNode?.startsWith("adddb-detect")) {
    // Open the Add-database form and press Detect (use with BS_DETECT_MULTI=1 to
    // show the multi-connection chooser). `adddb-detect:<i>` then clicks candidate i
    // to verify the selected ring + that its values fill the form.
    await page.click("[data-manage-tools]", { timeout: 2000 }).catch(() => {});
    await page.click('[data-pick="database"]', { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(50);
    await page.click(".add-detect", { timeout: 2000 }).catch(() => {});
    const oi = clickNode.includes(":") ? clickNode.split(":")[1] : "";
    if (oi) {
      await page.waitForTimeout(50);
      await page.click(`[data-detected-option="${oi}"]`, { timeout: 2000 }).catch(() => {});
    }
  } else if (clickNode?.startsWith("adddb-var")) {
    // Open the Add-database form and click the {} variable picker on the Nth
    // var-enabled field (default 3 = password) to show the file-grouped popover.
    await page.click("[data-manage-tools]", { timeout: 2000 }).catch(() => {});
    await page.click('[data-pick="database"]', { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(50);
    const n = clickNode.includes(":") ? Number(clickNode.split(":")[1]) : 3;
    await page
      .locator("[data-var-toggle]")
      .nth(n)
      .click({ timeout: 2000 })
      .catch(() => {});
  } else if (clickNode?.startsWith("adddb")) {
    // Add-tool DB form. With BS_NO_CONFIG=1 the Tools screen is already open;
    // otherwise open it first. `adddb:<Kind>` also selects the engine so
    // kind-specific fields show (e.g. adddb:SQLite, adddb:MySQL).
    await page.click("[data-manage-tools]", { timeout: 2000 }).catch(() => {});
    await page.click('[data-pick="database"]', { timeout: 2000 }).catch(() => {});
    const kind = clickNode.includes(":") ? clickNode.split(":")[1] : "";
    if (kind) {
      await page.waitForTimeout(50);
      await page.selectOption(".add-form select", kind).catch(() => {});
    }
  } else if (clickNode === "addcontainer") {
    await page.click("[data-manage-tools]", { timeout: 2000 }).catch(() => {});
    await page.click('[data-pick="container"]', { timeout: 2000 }).catch(() => {});
  } else if (clickNode === "addpackages") {
    await page.click("[data-manage-tools]", { timeout: 2000 }).catch(() => {});
    await page.click('[data-pick="packages"]', { timeout: 2000 }).catch(() => {});
  } else if (clickNode === "addcicd") {
    await page.click("[data-manage-tools]", { timeout: 2000 }).catch(() => {});
    await page.click('[data-pick="cicd"]', { timeout: 2000 }).catch(() => {});
  } else if (clickNode === "addschedule") {
    await page.click("[data-manage-tools]", { timeout: 2000 }).catch(() => {});
    await page.click('[data-pick="schedule"]', { timeout: 2000 }).catch(() => {});
  } else if (clickNode === "addroutes") {
    await page.click("[data-manage-tools]", { timeout: 2000 }).catch(() => {});
    await page.click('[data-pick="routes"]', { timeout: 2000 }).catch(() => {});
  } else if (clickNode === "addi18n") {
    await page.click("[data-manage-tools]", { timeout: 2000 }).catch(() => {});
    await page.click('[data-pick="i18n"]', { timeout: 2000 }).catch(() => {});
  } else if (clickNode?.startsWith("dockerask:")) {
    // `^dockerask:stop|restart|up` clicks that action on the first container that has
    // it → the confirmation bar names the container and where it runs.
    await page.click(`[data-docker-action="${clickNode.slice(10)}"]`, { timeout: 2000 }).catch(() => {});
  } else if (clickNode?.startsWith("conn:")) {
    // `^conn:<name>` switches the active DB connection (to show its engine/provider badge).
    await page.selectOption(".conn-switcher select", clickNode.slice(5)).catch(() => {});
  } else if (clickNode?.startsWith("type:")) {
    // `^type:query` types into the screen's search box (filterable lists).
    // Search boxes live with the content they filter (list-toolbar), with the
    // area top bar as a legacy fallback.
    const searchSel = await page
      .waitForSelector(".list-toolbar .search input", { timeout: 1500 })
      .then(() => ".list-toolbar .search input")
      .catch(() => ".topbar .search input");
    await page.fill(searchSel, clickNode.slice(5)).catch(() => {});
    await page.waitForTimeout(100);
  } else if (clickNode?.startsWith("mig:")) {
    // `^mig:<version>` clicks a migration row → opens the detail side panel.
    await page.click(`[data-mig="${clickNode.slice(4)}"]`, { timeout: 2000 }).catch(() => {});
  } else if (clickNode?.startsWith("pkg:")) {
    // `^pkg:<name>` clicks a dependency row → opens the package detail side panel.
    await page.click(`[data-pkg="${clickNode.slice(4)}"]`, { timeout: 2000 }).catch(() => {});
  } else if (clickNode?.startsWith("mpkg:")) {
    // `^mpkg:<manifestPath>::<dep>` switches to a manifest, then opens a dep's
    // detail panel — for the locked (Cargo/Ruby/…) detail + sub-deps map.
    const [mpath, dep] = clickNode.slice(5).split("::");
    await page.click(`[data-manifest="${mpath}"]`, { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(60);
    await page.click(`[data-pkg="${dep}"]`, { timeout: 2000 }).catch(() => {});
  } else if (clickNode?.startsWith("manifest:")) {
    // `^manifest:<path>` switches the active manifest (different ecosystem) via the
    // sidebar — verifies the per-ecosystem badge/icon, Locked column, build/indirect.
    await page.click(`[data-manifest="${clickNode.slice(9)}"]`, { timeout: 2000 }).catch(() => {});
  } else if (clickNode?.startsWith("pkgfind:")) {
    // `^pkgfind:<query>` types into the Packages content search (list-toolbar).
    await page.fill(".list-toolbar .search input", clickNode.slice(8)).catch(() => {});
  } else if (clickNode?.startsWith("lfind:")) {
    // `^lfind:<query>` types into a content list-toolbar search (env, etc.).
    await page.fill(".list-toolbar .search input", clickNode.slice(6)).catch(() => {});
  } else if (clickNode?.startsWith("dbfind:")) {
    // `^dbfind:<query>` types into a sidebar search (Database tables).
    await page.fill(".side-search input", clickNode.slice(7)).catch(() => {});
  } else if (clickNode === "dbnext") {
    // `^dbnext` clicks the Data tab's next-page button (paging footer).
    await page.click("[data-page-next]", { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(200);
  } else if (clickNode?.startsWith("dbsort:")) {
    // `^dbsort:<column>[:n]` clicks a column header n times (1=desc, 2=asc, 3=off).
    const [col, times] = clickNode.slice(7).split(":");
    for (let i = 0; i < (Number(times) || 1); i++) {
      await page.click(`[data-sort-col="${col}"]`, { timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(150);
    }
  } else if (clickNode?.startsWith("dbgoto:")) {
    // `^dbgoto:<n>` types a page number into the footer's go-to-page box and jumps.
    await page.fill("[data-page-goto]", clickNode.slice(7)).catch(() => {});
    await page.click("[data-page-goto-btn]", { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(200);
  } else if (clickNode?.startsWith("dblimit:")) {
    // `^dblimit:<n>` switches the footer's rows-per-page select.
    await page.selectOption("[data-page-limit]", clickNode.slice(8)).catch(() => {});
    await page.waitForTimeout(200);
  } else if (clickNode?.startsWith("dbfilter:")) {
    // `^dbfilter:<column>:<op>:<value>` adds one filter row, fills it and
    // applies — the stub answers any filtered db.rows with __dbRowsFiltered__.
    const [col, op, val] = clickNode.slice(9).split(":");
    await page.click("[data-filter-add]", { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(60);
    await page.selectOption('[data-filter-col="0"]', col).catch(() => {});
    await page.selectOption('[data-filter-op="0"]', op).catch(() => {});
    if (val !== undefined) await page.fill('[data-filter-val="0"]', val).catch(() => {});
    await page.click("[data-filter-apply]", { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(200);
  } else if (clickNode?.startsWith("dbfilterdel:")) {
    // `^dbfilterdel:<column>:<op>:<value>` applies one filter, then deletes its
    // row — the grid must return to the unfiltered rows (no Apply press left).
    const [col, op, val] = clickNode.slice(12).split(":");
    await page.click("[data-filter-add]", { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(60);
    await page.selectOption('[data-filter-col="0"]', col).catch(() => {});
    await page.selectOption('[data-filter-op="0"]', op).catch(() => {});
    if (val !== undefined) await page.fill('[data-filter-val="0"]', val).catch(() => {});
    await page.click("[data-filter-apply]", { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(200);
    await page.click('[data-filter-del="0"]', { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(200);
  } else if (clickNode?.startsWith("pfenv:")) {
    // `^pfenv:<name>` switches the Platform topology's environment selector.
    await page.waitForSelector("[data-pf-env]", { timeout: 1500 }).catch(() => {});
    await page.selectOption("[data-pf-env]", clickNode.slice(6)).catch(() => {});
    await page.waitForTimeout(400);
  } else if (clickNode?.startsWith("i18ncat:")) {
    // `^i18ncat:<dir>` picks a catalog in the i18n sidebar.
    await page.click(`[data-i18n-cat="${clickNode.slice(8)}"]`, { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(150);
  } else if (clickNode?.startsWith("router:")) {
    // `^router:<routerId>:<dir>` picks a router instance in the Routes sidebar.
    await page.click(`[data-router="${clickNode.slice(7)}"]`, { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(150);
  } else if (clickNode?.startsWith("route:")) {
    // `^route:<path>` clicks a route row → detail panel docks right.
    await page.click(`[data-route="${clickNode.slice(6)}"]`, { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(150);
  } else if (clickNode?.startsWith("wf:")) {
    // `^wf:<path>` picks a workflow in the CI/CD sidebar, then an optional suffix:
    // `::step:<jobId>:<index>` opens a step detail; `::flow` toggles to the
    // execution-flow diagram.
    const idx = clickNode.indexOf("::");
    const wfPath = idx === -1 ? clickNode.slice(3) : clickNode.slice(3, idx);
    const suffix = idx === -1 ? "" : clickNode.slice(idx + 2);
    await page.click(`[data-wf="${wfPath}"]`, { timeout: 2000 }).catch(() => {});
    if (suffix === "flow") {
      await page.waitForTimeout(250);
      await page.click('[data-cicd-view="flow"]', { timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(300);
    } else if (suffix.startsWith("step:")) {
      await page.waitForTimeout(250);
      await page.click(`[data-step="${suffix.slice(5)}"]`, { timeout: 2000 }).catch(() => {});
    }
  } else if (clickNode?.startsWith("step:")) {
    // `^step:<jobId>:<index>` clicks a workflow step → opens the step detail panel.
    await page.click(`[data-step="${clickNode.slice(5)}"]`, { timeout: 2000 }).catch(() => {});
  } else if (clickNode?.startsWith("cron:")) {
    // `^cron:<index>` clicks a scheduled-job row → opens the job detail panel.
    await page.click(`[data-cron="${clickNode.slice(5)}"]`, { timeout: 2000 }).catch(() => {});
  } else if (clickNode?.startsWith("config:")) {
    // `^config:<file>` switches the active deploy config in the Platform sidebar.
    await page.click(`[data-config="${clickNode.slice(7)}"]`, { timeout: 2000 }).catch(() => {});
  } else if (clickNode?.startsWith("res:")) {
    // `^res:<id>` clicks a resource row in the IaC Resources tab (opens the detail dock).
    await page.click(`[data-res="${clickNode.slice(4)}"]`, { timeout: 2000 }).catch(() => {});
  } else if (clickNode?.startsWith("stack:")) {
    // `^stack:<file>` switches the active IaC stack in the sidebar.
    await page.click(`[data-stack="${clickNode.slice(6)}"]`, { timeout: 2000 }).catch(() => {});
  } else if (clickNode?.startsWith("density:")) {
    // `^density:<full|keys|name>` switches the ERD display density.
    await page.click(`[data-density="${clickNode.slice(8)}"]`, { timeout: 2000 }).catch(() => {});
  } else if (clickNode === "warnlist") {
    // `^warnlist` clicks the toolbar warning-count chip to open the schema-warnings
    // list panel in the bottom dock.
    await page.click("button[data-warn-total]", { timeout: 2000 }).catch(() => {});
  } else if (clickNode?.startsWith("zoomout:")) {
    // `^zoomout:<n>` clicks the diagram Zoom out control n times and logs the
    // resulting zoom-label % — to verify the min-scale floor (how far out it goes).
    const n = Number(clickNode.slice(8)) || 1;
    for (let z = 0; z < n; z++) {
      await page.click('.diagram-controls button[title="Zoom out"]', { timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(20);
    }
    console.log("[zoomout]", await page.$eval(".zoom-label", (el) => el.textContent).catch(() => "n/a"));
  } else if (clickNode?.startsWith("find:")) {
    // `^find:<query>` types into the ERD table search (sidebar — narrows the list,
    // dims non-matches in the diagram, jumps to the first match).
    await page.fill(".side-search input", clickNode.slice(5)).catch(() => {});
  } else if (clickNode?.startsWith("erdtable:")) {
    // `^erdtable:<name>` clicks a table in the ERD sidebar list (highlight + pan).
    await page.click(`[data-erd-table="${clickNode.slice(9)}"]`, { timeout: 2000 }).catch(() => {});
  } else if (clickNode?.startsWith("markers:")) {
    // `^markers:<table>` centers a table (sidebar click → pan) and zooms in so the
    // crow's-foot end markers at its edge are legible — for inspecting relation
    // cardinality/optionality (the inner bar=one / circle=zero participation symbol).
    await page.click(`[data-erd-table="${clickNode.slice(8)}"]`, { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(150);
    for (let z = 0; z < 5; z++) {
      await page.click('.diagram-controls button[title="Zoom in"]', { timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(40);
    }
  } else if (clickNode?.startsWith("erd100:")) {
    // `^erd100:<table>` clicks the canvas node, zooms out, then hits the "100%"
    // (Reset view) control — the reset must center the selected entity at 1:1.
    // Prints the selected node's center offset from the viewport center.
    await page.click(`[data-node="${clickNode.slice(7)}"]`, { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(150);
    for (let z = 0; z < 2; z++) {
      await page.click('.diagram-controls button[title="Zoom out"]', { timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(40);
    }
    await page.click('.diagram-controls button[title="Reset view"]', { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(150);
    console.log("[erd100]", await page.evaluate(measureCenter));
  } else if (clickNode?.startsWith("erdrecenter:")) {
    // `^erdrecenter:<table>` clicks a sidebar table (pans to it), drags the
    // canvas away, then clicks the SAME table again — the re-click must re-center
    // even though the selection didn't change. Prints the center offset.
    const name = clickNode.slice(12);
    await page.click(`[data-erd-table="${name}"]`, { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(200);
    // Drag from the top-right corner (bottom-right holds .diagram-controls,
    // whose presses are ignored by the pan handler).
    const vp = await page.locator(".diagram-viewport").boundingBox();
    if (vp) {
      await page.mouse.move(vp.x + vp.width - 20, vp.y + 20);
      await page.mouse.down();
      await page.mouse.move(vp.x + vp.width - 220, vp.y + 200, { steps: 5 });
      await page.mouse.up();
    }
    await page.waitForTimeout(150);
    console.log("[erdrecenter] after pan", await page.evaluate(measureCenter));
    await page.click(`[data-erd-table="${name}"]`, { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(200);
    console.log("[erdrecenter] after re-click", await page.evaluate(measureCenter));
    // Same again on the canvas: pan away, then click the already-selected node
    // itself — it must stay selected (no toggle-off) and re-center.
    if (vp) {
      await page.mouse.move(vp.x + vp.width - 20, vp.y + 20);
      await page.mouse.down();
      await page.mouse.move(vp.x + vp.width - 180, vp.y + 160, { steps: 5 });
      await page.mouse.up();
    }
    await page.waitForTimeout(150);
    await page.click(`[data-node="${name}"]`, { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(200);
    console.log("[erdrecenter] after canvas re-click", await page.evaluate(measureCenter));
  } else if (clickNode === "fit") {
    // `^fit` clicks the Fit-to-screen control.
    await page.click('.diagram-controls button[title="Fit to screen"]', { timeout: 2000 }).catch(() => {});
  } else if (clickNode === "glue" || clickNode === "raw" || clickNode === "modules") {
    // `^glue` / `^raw` / `^modules` toggle the IaC architecture view options
    // (wiring resources / Terraform granularity / module boxes), then re-fit.
    const sel = { glue: "[data-glue-toggle]", raw: "[data-gran-toggle]", modules: "[data-modules-toggle]" }[clickNode];
    await page.click(sel, { timeout: 2000 }).catch(() => {});
    await page.waitForTimeout(400);
    await page.click('.diagram-controls button[title="Fit to screen"]', { timeout: 2000 }).catch(() => {});
  } else if (clickNode?.startsWith("dbl:")) {
    // `^dbl:<node>` double-clicks a diagram node (ERD detail panel opens on dblclick).
    await page.dblclick(`[data-node="${clickNode.slice(4)}"]`, { timeout: 2000 }).catch(() => {});
  } else if (clickNode) {
    await page.click(`[data-node="${clickNode}"]`, { timeout: 2000 }).catch(() => {});
  }
  await page.waitForTimeout(500);
  // BS_MEASURE_ERD=1 dumps each diagram node's actual rendered box (unscaled
  // offset* coords) and any overlapping pairs — ground truth for the layout height
  // estimate (estimate < actual → cards overlap their neighbours below).
  if (process.env.BS_MEASURE_ERD) {
    const m = await page.evaluate(() => {
      const ns = [...document.querySelectorAll(".diagram-node")].map((n) => ({
        id: n.getAttribute("data-node"),
        x: n.offsetLeft,
        y: n.offsetTop,
        w: n.offsetWidth,
        h: n.offsetHeight,
      }));
      const overlaps = [];
      for (let i = 0; i < ns.length; i++)
        for (let j = i + 1; j < ns.length; j++) {
          const a = ns[i],
            b = ns[j];
          const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
          const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
          if (ox > 1 && oy > 1) overlaps.push(`${a.id} ∩ ${b.id} (x:${Math.round(ox)} y:${Math.round(oy)})`);
        }
      return { ns, overlaps };
    });
    console.log(`[measure] ${target}`);
    for (const n of m.ns) console.log(`    ${n.id.padEnd(18)} y=${n.y} h=${n.h} bottom=${n.y + n.h}`);
    console.log(m.overlaps.length ? `    OVERLAPS:\n      ${m.overlaps.join("\n      ")}` : "    no overlaps");
  }
  // BS_MEASURE_CHROME=1 checks the shared chrome for overlap bugs: every child
  // of the top bar / sticky toolbars / sticky footer must stay inside its bar's
  // box (vertically), and the main content must start below the top bar. This
  // is the regression guard for "tabs crushed at narrow widths bleed into the
  // body" — run it with BS_VIEWPORT=480x900 as well as the default width.
  if (process.env.BS_MEASURE_CHROME) {
    const issues = await page.evaluate(chromeIssues);
    console.log(`[chrome] ${target}: ${issues.length ? `ISSUES\n      ${issues.join("\n      ")}` : "ok"}`);
  }
  // BS_MEASURE_HIT=1 lists every visible clickable control shorter than 36px
  // (the minimum height of a pointer-only target). Expected output: "ok".
  if (process.env.BS_MEASURE_HIT) {
    const short = await page.evaluate(() => {
      const sel = "button, .btn, .tab, .side-item, .activity-item";
      return [...document.querySelectorAll(sel)]
        .map((el) => ({ el, r: el.getBoundingClientRect() }))
        .filter(({ el, r }) => r.width > 0 && r.height > 0 && r.height < 35.5 && !el.closest(".diagram-node"))
        .map(({ el, r }) => {
          const cls = (e) => String(e.className).trim().split(/\s+/).filter(Boolean).join(".");
          const parent = el.parentElement ? `${cls(el.parentElement)} > ` : "";
          return `${parent}${el.tagName.toLowerCase()}.${cls(el)} "${(el.textContent || "").trim().slice(0, 20)}" h=${r.height.toFixed(1)}`;
        });
    });
    const tally = {};
    for (const s of short) tally[s] = (tally[s] || 0) + 1;
    const lines = Object.entries(tally).map(([k, n]) => `${k} x${n}`);
    console.log(`[hit] ${target}: ${lines.length ? `UNDER 36px\n      ${lines.join("\n      ")}` : "ok"}`);
  }
  // BS_MEASURE_GRID=1 verifies the data-grid scroll viewport: that the rows area
  // can scroll (wide table → horizontal, tall table → vertical) and that the
  // header stays pinned to the top after scrolling (sticky), plus how many cells
  // are truncated (ellipsis active). Ground truth for the "wide data is clipped /
  // can't scroll" fix.
  if (process.env.BS_MEASURE_GRID) {
    const g = await page.evaluate(() => {
      const sc = document.querySelector(".rows-scroll");
      if (!sc) return { error: "no .rows-scroll (grid not rendered)" };
      const hScroll = sc.scrollWidth - sc.clientWidth;
      const vScroll = sc.scrollHeight - sc.clientHeight;
      sc.scrollLeft = sc.scrollWidth;
      sc.scrollTop = sc.scrollHeight;
      const scTop = sc.getBoundingClientRect().top;
      const th = sc.querySelector("thead th");
      const headerOffset = th ? Math.round(th.getBoundingClientRect().top - scTop) : null;
      const clipped = [...sc.querySelectorAll("tbody td")].filter((td) => td.scrollWidth - td.clientWidth > 1).length;
      return { hScroll, vScroll, headerOffsetAfterScroll: headerOffset, clippedCells: clipped };
    });
    console.log(`[grid] ${target}`, JSON.stringify(g));
  }
  const name =
    (full ? `all${areaId ? `-${areaId}` : ""}` : areaId) +
    (tabId ? `-${tabId}` : "") +
    (clickNode ? `-${clickNode.replace(/[:/]/g, "-")}` : "");
  const out = join(root, `.shot-${name}.png`);
  await page.screenshot({ path: out, fullPage: true });
  console.log(`[render] ${target} -> ${out}${errors.length ? `  [${errors.length} console errors]` : ""}`);
  for (const e of errors) console.log(`    ${e}`);
  await page.close();
}

await browser.close();
