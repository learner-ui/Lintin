#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const labRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const outputDir = join(labRoot, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-library-row-interaction-matrix`);
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const path = "/dashboard/podcasts";
const geometryFixture = {
  id: 918272,
  title: "几何验证播客",
  author: "Local fixture",
  description: "这是一个用于五档几何验证的本地播客简介，内容长度确保在平板和窄桌面换成两行，同时在宽桌面保持单行展示。",
  image_url: null,
  feed_url: "https://example.com/geometry.xml",
  resolved_at: "2026-08-01T00:00:00Z",
  latest_published_at: "2026-08-20T00:00:00Z",
  episode_count: 3,
  starred: 0,
  following: 1,
  list_id: null,
  list_name: null,
};

const viewports = [
  { name: "phone-320", width: 320, height: 720, row: { x: 0, y: 240, width: 320, height: 124 }, more: { x: 276, y: 240, width: 44, height: 124 }, dialog: { x: 0, y: 378, width: 320, height: 342 }, actionWidth: 286 },
  { name: "phone-390", width: 390, height: 844, row: { x: 0, y: 240, width: 390, height: 124 }, more: { x: 346, y: 240, width: 44, height: 124 }, dialog: { x: 0, y: 502, width: 390, height: 342 }, actionWidth: 356 },
  { name: "tablet-768", width: 768, height: 900, row: { x: 24, y: 220, width: 720, height: 134 }, more: { x: 686, y: 221, width: 57, height: 132 }, dialog: { x: 96, y: 558, width: 576, height: 342 }, actionWidth: 542 },
  { name: "desktop-1024", width: 1024, height: 900, row: { x: 200, y: 220, width: 800, height: 134 }, more: { x: 942, y: 221, width: 57, height: 132 }, dialog: { x: 256, y: 287, width: 512, height: 326 }, actionWidth: 478 },
  { name: "desktop-1440", width: 1440, height: 900, row: { x: 200, y: 220, width: 1216, height: 110 }, more: { x: 1358, y: 221, width: 57, height: 108 }, dialog: { x: 464, y: 287, width: 512, height: 326 }, actionWidth: 478 },
];

function closeEnough(actual, expected, tolerance = 1) {
  return Math.abs(actual - expected) <= tolerance;
}

function fail(failures, condition, message) {
  if (!condition) failures.push(message);
}

function checkRect(failures, actual, expected, label) {
  fail(failures, actual != null, `${label}: missing rect`);
  if (!actual) return;
  for (const key of ["x", "y", "width", "height"]) {
    fail(failures, closeEnough(actual[key], expected[key]), `${label}: ${key} expected ${expected[key]}, got ${actual[key]}`);
  }
}

async function settle(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await page.waitForTimeout(200);
}

async function focusByKeyboard(page, target, maxTabs = 100) {
  await page.evaluate(() => document.activeElement?.blur());
  for (let index = 0; index < maxTabs; index += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((element) => document.activeElement === element)) return true;
  }
  return false;
}

async function readState(page) {
  return page.evaluate(() => {
    const rect = (element) => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return { x: Number(value.x.toFixed(2)), y: Number(value.y.toFixed(2)), width: Number(value.width.toFixed(2)), height: Number(value.height.toFixed(2)) };
    };
    const surface = (element) => {
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        background: style.backgroundColor,
        opacity: style.opacity,
        transform: style.transform,
        shadow: style.boxShadow,
        borderLeftColor: style.borderLeftColor,
        borderLeftWidth: style.borderLeftWidth,
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
      };
    };
    const row = document.querySelector(".library-podcast-row");
    const main = row?.querySelector(".library-podcast-main");
    const title = row?.querySelector("h3");
    const cover = row?.querySelector(".library-podcast-main > img, .library-podcast-main > .library-row-placeholder");
    const more = row?.querySelector(".library-row-more");
    const layer = document.querySelector(".library-episode-control-layer.is-podcast");
    const dialog = layer?.querySelector(".library-episode-control-dialog.is-podcast");
    const panel = dialog?.querySelector(".library-episode-control-panel");
    const identity = dialog?.querySelector(".library-episode-control-identity");
    const dialogCover = identity?.querySelector("img, .library-row-placeholder");
    const groups = [...(dialog?.querySelectorAll(".library-episode-control-group") ?? [])];
    const actions = [...(dialog?.querySelectorAll(".library-episode-control-group button") ?? [])];
    const close = dialog?.querySelector("[data-control-close]");
    const dialogRect = dialog?.getBoundingClientRect();
    const centerHit = dialogRect ? document.elementFromPoint(dialogRect.left + dialogRect.width / 2, dialogRect.top + dialogRect.height / 2) : null;
    const backdropHit = layer ? document.elementFromPoint(8, 8) : null;
    const coverRect = cover?.getBoundingClientRect();
    const mainRect = main?.getBoundingClientRect();
    const coverHit = coverRect ? document.elementFromPoint(coverRect.left + coverRect.width / 2, coverRect.top + coverRect.height / 2) : null;
    const whitespaceHit = mainRect ? document.elementFromPoint(mainRect.right - 72, mainRect.bottom - 8) : null;
    return {
      viewport: { innerWidth, innerHeight, clientWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth, visualWidth: visualViewport?.width ?? innerWidth, visualOffsetLeft: visualViewport?.offsetLeft ?? 0 },
      row: rect(row), rowSurface: surface(row), main: rect(main), mainSurface: surface(main), title: rect(title), cover: rect(cover), more: rect(more), moreSurface: surface(more),
      interactiveSurface: row?.getAttribute("data-ui-interactive") ?? null,
      expanded: more?.getAttribute("aria-expanded") ?? null,
      hasPopup: more?.getAttribute("aria-haspopup") ?? null,
      mainLinkCount: main?.matches("a[href]") ? 1 : 0,
      coverHitIsLink: Boolean(coverHit?.closest("a[href]")),
      whitespaceHitIsLink: Boolean(whitespaceHit?.closest("a[href]")),
      dialog: rect(dialog), dialogState: dialog?.getAttribute("data-state") ?? null, panel: rect(panel), identity: rect(identity), dialogCover: rect(dialogCover),
      groups: groups.map(rect), actions: actions.map((action) => ({ rect: rect(action), text: action.textContent?.trim() ?? "", pressed: action.getAttribute("aria-pressed") })), close: rect(close),
      centerHitInsideDialog: Boolean(centerHit?.closest('[role="dialog"]')),
      backdropHitIsLayer: backdropHit === layer,
      active: { tag: document.activeElement?.tagName ?? null, text: document.activeElement?.textContent?.trim() ?? "", className: typeof document.activeElement?.className === "string" ? document.activeElement.className : "" },
      dialogLabel: dialog?.getAttribute("aria-labelledby") ? document.getElementById(dialog.getAttribute("aria-labelledby"))?.textContent ?? null : null,
    };
  });
}

function checkBase(state, viewport, failures, label) {
  checkRect(failures, state.row, viewport.row, `${label}/row`);
  checkRect(failures, state.more, viewport.more, `${label}/more`);
  fail(failures, state.viewport.scrollWidth === state.viewport.clientWidth, `${label}: document has horizontal overflow`);
  fail(failures, closeEnough(state.viewport.visualWidth, state.viewport.clientWidth), `${label}: visual and layout viewport widths diverge`);
  fail(failures, state.interactiveSurface === "surface", `${label}: row is not in the proven interactive-surface family`);
  fail(failures, state.hasPopup === "dialog", `${label}: More is not a dialog trigger`);
  fail(failures, state.expanded === "false", `${label}: More is expanded before opening`);
  fail(failures, state.mainLinkCount === 1, `${label}: the main content should be one semantic link`);
  fail(failures, state.coverHitIsLink && state.whitespaceHitIsLink, `${label}: cover or whitespace fell outside the main link`);
}

function checkStableGeometry(before, after, failures, label) {
  if (!before.row || !after.row) return;
  for (const key of ["x", "y", "width", "height"]) fail(failures, closeEnough(before.row[key], after.row[key]), `${label}: row ${key} changed`);
  fail(failures, before.rowSurface.opacity === after.rowSurface.opacity, `${label}: opacity changed`);
  fail(failures, before.rowSurface.transform === after.rowSurface.transform, `${label}: transform changed`);
  fail(failures, before.rowSurface.shadow === after.rowSurface.shadow, `${label}: shadow changed`);
}

function checkDialog(state, viewport, failures, label) {
  checkRect(failures, state.dialog, viewport.dialog, `${label}/dialog`);
  fail(failures, state.dialogState === "open", `${label}: dialog is not in open presence state`);
  fail(failures, state.dialogLabel === "Podcast Control Dialog" || state.dialogLabel === "播客控制", `${label}: dialog has an untruthful label`);
  fail(failures, state.expanded === "true", `${label}: trigger is not expanded`);
  fail(failures, state.groups.length === 2, `${label}: expected two action groups`);
  fail(failures, state.actions.length === 4, `${label}: expected four actions`);
  for (const [index, action] of state.actions.entries()) {
    fail(failures, closeEnough(action.rect.height, 40), `${label}: action ${index + 1} is ${action.rect.height}px high`);
    fail(failures, closeEnough(action.rect.width, viewport.actionWidth), `${label}: action ${index + 1} width expected ${viewport.actionWidth}, got ${action.rect.width}`);
  }
  fail(failures, state.actions.map((action) => action.text).join("|").match(/Star|收藏|Unstar|取消收藏/), `${label}: Star action missing`);
  fail(failures, state.actions.map((action) => action.text).join("|").match(/Add to List|加入列表/), `${label}: Add to List action missing`);
  fail(failures, state.actions.map((action) => action.text).join("|").match(/Share|分享/), `${label}: Share action missing`);
  fail(failures, state.actions.map((action) => action.text).join("|").match(/Unfollow|取消关注/), `${label}: Unfollow action missing`);
  fail(failures, closeEnough(state.identity.height, 64), `${label}: identity height is ${state.identity?.height}`);
  fail(failures, closeEnough(state.dialogCover.width, 72) && closeEnough(state.dialogCover.height, 72), `${label}: dialog cover is not 72px`);
  fail(failures, closeEnough(state.close.height, 40) && closeEnough(state.close.width, viewport.actionWidth), `${label}: Close geometry is wrong`);
  fail(failures, state.centerHitInsideDialog && state.backdropHitIsLayer, `${label}: dialog/backdrop hit testing is wrong`);
  fail(failures, /Star|收藏|Unstar|取消收藏/.test(state.active.text), `${label}: focus did not enter Star`);
}

function auditRequests(page) {
  const requests = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    const sensitive = /\/api\/(?:asr|ai)(?:\/|$)|\/api\/episodes\/[^/]+\/(?:audio|process)|\/api\/clips\/[^/]+\/audio/.test(url.pathname);
    if (request.method() !== "GET" || sensitive) requests.push(`${request.method()} ${url.pathname}`);
  });
  return requests;
}

async function openDialog(page) {
  await page.locator(".library-row-more").first().click();
  await page.locator('.library-episode-control-dialog.is-podcast[data-state="open"]').waitFor({ state: "visible" });
  await page.waitForTimeout(220);
}

async function installGeometryFixture(page) {
  await page.route("**/api/podcasts", async (route) => route.fulfill({ json: [geometryFixture] }));
}

async function waitForUnmount(page) {
  await page.locator(".library-episode-control-dialog.is-podcast").waitFor({ state: "detached", timeout: 1_000 });
}

async function runViewportScenario(browser, viewport) {
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
  const page = await context.newPage();
  const requests = auditRequests(page);
  const failures = [];
  const states = {};
  await installGeometryFixture(page);
  await page.goto(`${baseUrl}${path}`);
  await settle(page);
  await page.locator(".library-podcast-row").first().waitFor({ state: "visible", timeout: 15_000 });

  states.default = await readState(page);
  checkBase(states.default, viewport, failures, `${viewport.name}/default`);

  const main = page.locator(".library-podcast-main").first();
  await main.hover();
  await page.waitForTimeout(220);
  states.hover = await readState(page);
  checkStableGeometry(states.default, states.hover, failures, `${viewport.name}/hover`);
  fail(failures, states.hover.rowSurface.background !== states.default.rowSurface.background, `${viewport.name}: hover did not change only the row background`);

  await main.dispatchEvent("pointerdown", { pointerType: "mouse", button: 0, buttons: 1 });
  states.down = await readState(page);
  await main.dispatchEvent("pointerup", { pointerType: "mouse", button: 0, buttons: 0 });
  checkStableGeometry(states.hover, states.down, failures, `${viewport.name}/down`);

  const mainLink = page.locator(".library-podcast-main").first();
  const focused = await focusByKeyboard(page, mainLink);
  states.focus = await readState(page);
  fail(failures, focused, `${viewport.name}: keyboard did not reach the main podcast link`);
  fail(failures, states.focus.mainSurface.outlineStyle !== "none" && states.focus.mainSurface.outlineWidth !== "0px", `${viewport.name}: main-link focus is not visible`);

  const more = page.locator(".library-row-more").first();
  await more.hover();
  await page.waitForTimeout(220);
  states.moreHover = await readState(page);
  checkStableGeometry(states.default, states.moreHover, failures, `${viewport.name}/more-hover`);
  fail(failures, states.moreHover.moreSurface.borderLeftWidth === "1px" && !/rgba\([^)]*, 0\)|transparent/.test(states.moreHover.moreSurface.borderLeftColor), `${viewport.name}: More hover divider is absent`);

  await openDialog(page);
  states.open = await readState(page);
  checkDialog(states.open, viewport, failures, `${viewport.name}/open`);
  await page.screenshot({ path: join(outputDir, `${viewport.name}-podcast-dialog-open.png`), fullPage: false });

  await page.locator(".library-episode-control-identity").focus();
  await page.keyboard.press("Shift+Tab");
  const wrappedBackward = await page.evaluate(() => document.activeElement?.hasAttribute("data-control-close"));
  await page.keyboard.press("Tab");
  const wrappedForward = await page.evaluate(() => document.activeElement?.classList.contains("library-episode-control-identity"));
  fail(failures, wrappedBackward && wrappedForward, `${viewport.name}: modal focus trap did not wrap`);

  await page.keyboard.press("Escape");
  await page.waitForTimeout(40);
  states.closedExit = await readState(page);
  fail(failures, states.closedExit.dialogState === "closed" && states.closedExit.expanded === "false", `${viewport.name}: Escape skipped the closed-exit state`);
  fail(failures, states.closedExit.active.className.includes("library-row-more"), `${viewport.name}: Escape did not restore More focus`);
  await waitForUnmount(page);

  await openDialog(page);
  await page.locator("[data-control-close]").click();
  await waitForUnmount(page);
  fail(failures, await page.locator(".library-row-more").first().evaluate((element) => document.activeElement === element), `${viewport.name}: Close did not restore More focus`);

  await openDialog(page);
  await page.mouse.click(8, 8);
  await waitForUnmount(page);
  fail(failures, await page.locator(".library-row-more").first().evaluate((element) => document.activeElement === element), `${viewport.name}: backdrop close did not restore More focus`);

  fail(failures, requests.length === 0, `${viewport.name}: opening/cancel paths issued forbidden requests: ${requests.join(", ")}`);
  await context.close();
  return { name: viewport.name, evidence: "Local five-width safety and interaction regression", states, requests, failures };
}

async function runTouchScenario(browser) {
  const viewport = viewports[1];
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const requests = auditRequests(page);
  const failures = [];
  await installGeometryFixture(page);
  await page.goto(`${baseUrl}${path}`);
  await settle(page);
  await page.locator(".library-podcast-row").first().waitFor({ state: "visible", timeout: 15_000 });
  const before = await readState(page);
  checkBase(before, viewport, failures, "touch-390/default");
  await page.locator(".library-row-more").first().tap();
  await page.waitForTimeout(220);
  const open = await readState(page);
  checkDialog(open, viewport, failures, "touch-390/open");
  await page.locator("[data-control-close]").tap();
  await waitForUnmount(page);
  const after = await readState(page);
  checkBase(after, viewport, failures, "touch-390/release");
  fail(failures, after.rowSurface.background === before.rowSurface.background, "touch-390: release left a sticky hover surface");
  fail(failures, requests.length === 0, `touch-390: forbidden requests: ${requests.join(", ")}`);
  await context.close();
  return { name: "touch-390", evidence: "hasTouch: true, isMobile: true visualViewport safety", before, open, after, requests, failures };
}

async function runNavigationScenario(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const requests = auditRequests(page);
  const failures = [];
  await page.goto(`${baseUrl}${path}`);
  await settle(page);
  const href = await page.locator(".library-podcast-main").first().getAttribute("href");
  const opened = [];
  for (const target of ["cover", "description", "date", "blank"]) {
    const point = await page.locator(".library-podcast-main").first().evaluate((main, targetName) => {
      const element = targetName === "cover"
        ? main.querySelector("img, .library-row-placeholder")
        : targetName === "description"
          ? main.querySelector("p")
          : targetName === "date"
            ? main.querySelector(".library-podcast-dates")
            : main;
      const rect = element.getBoundingClientRect();
      return targetName === "blank"
        ? { x: main.getBoundingClientRect().right - 72, y: main.getBoundingClientRect().bottom - 8 }
        : { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }, target);
    await page.mouse.click(point.x, point.y);
    await page.locator(".podcast-detail-page").waitFor({ state: "visible", timeout: 15_000 });
    opened.push({ target, url: page.url() });
    await page.goBack({ waitUntil: "domcontentloaded" });
    await settle(page);
    fail(failures, new URL(page.url()).pathname === path, `navigation/${target}: Back returned to ${page.url()}`);
  }
  fail(failures, href != null && opened.every((entry) => entry.url.includes(href)), `navigation: main-content points opened ${JSON.stringify(opened)}`);
  const beforeMore = page.url();
  await page.locator(".library-row-more").first().click();
  await page.locator('.library-episode-control-dialog.is-podcast[data-state="open"]').waitFor({ state: "visible" });
  fail(failures, page.url() === beforeMore, `navigation: More navigated to ${page.url()}`);
  await page.keyboard.press("Escape");
  await waitForUnmount(page);
  fail(failures, requests.length === 0, `navigation: forbidden requests: ${requests.join(", ")}`);
  await context.close();
  return { name: "main-navigation", evidence: "cover/description/date/blank main-link hit testing, independent More, and page.goBack", href, opened, requests, failures };
}

async function runMockedActionsScenario(browser) {
  const fixture = { id: 918273, title: "Reference geometry podcast", author: "Local fixture", description: "A concise description used only in a browser-intercepted state test.", image_url: null, feed_url: "https://example.com/feed.xml", resolved_at: "2026-08-01T00:00:00Z", latest_published_at: "2026-08-20T00:00:00Z", episode_count: 3, starred: 0, following: 1, list_id: null, list_name: null };
  const context = await browser.newContext({ viewport: { width: 1024, height: 900 } });
  const page = await context.newPage();
  const stateWrites = [];
  await page.route("**/api/podcasts", async (route) => route.fulfill({ json: [fixture] }));
  await page.route("**/api/lists", async (route) => route.fulfill({ json: [] }));
  await page.route("**/api/podcasts/*/state", async (route) => {
    const update = route.request().postDataJSON();
    stateWrites.push(update);
    Object.assign(fixture, update);
    await route.fulfill({ json: fixture });
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", { configurable: true, value: async (data) => { window.__sharedPodcast = data; } });
  });
  const failures = [];
  await page.goto(`${baseUrl}${path}`);
  await settle(page);

  await openDialog(page);
  await page.locator('[data-control-action][aria-pressed="false"]').click();
  await page.locator('[data-control-action][aria-pressed="true"]').waitFor({ state: "visible" });
  fail(failures, await page.locator('[data-control-action][aria-pressed="true"]').count() === 1, "mocked-actions: Star did not reconcile in place");
  await page.locator('[data-control-action][aria-pressed="true"]').click();
  fail(failures, stateWrites.length === 2 && stateWrites[0].starred === true && stateWrites[1].starred === false, "mocked-actions: reversible Star requests are wrong");
  await page.locator("[data-control-close]").click();
  await waitForUnmount(page);

  await openDialog(page);
  await page.getByRole("button", { name: /Add to List|加入列表/ }).click();
  await page.getByRole("dialog", { name: /Add to List|加入列表/ }).waitFor({ state: "visible" });
  await page.getByRole("button", { name: /Cancel|取消/ }).click();
  fail(failures, stateWrites.length === 2, "mocked-actions: opening/cancelling Add to List mutated state");

  await openDialog(page);
  await page.getByRole("button", { name: /Share|分享/ }).click();
  await waitForUnmount(page);
  const shared = await page.evaluate(() => window.__sharedPodcast);
  fail(failures, shared?.url?.endsWith(`/dashboard/podcasts/${fixture.id}`), "mocked-actions: Share used the wrong detail URL");

  await openDialog(page);
  await page.getByRole("button", { name: /Unfollow|取消关注/ }).click();
  await page.locator(".library-podcast-row").waitFor({ state: "detached" });
  fail(failures, stateWrites.at(-1)?.following === false, "mocked-actions: Unfollow did not write only reversible following state");
  fail(failures, stateWrites.every((update) => Object.keys(update).every((key) => key === "starred" || key === "following")), "mocked-actions: state request contained an out-of-scope mutation");
  await context.close();
  return { name: "mocked-reversible-actions", evidence: "Browser-intercepted state responses; no local SQLite mutation", stateWrites, shared, failures };
}

mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.env.UI_LAB_BROWSER_CHANNEL || "chrome" });
const scenarios = [];
try {
  for (const viewport of viewports) scenarios.push(await runViewportScenario(browser, viewport));
  scenarios.push(await runTouchScenario(browser));
  scenarios.push(await runNavigationScenario(browser));
  scenarios.push(await runMockedActionsScenario(browser));
} finally {
  await browser.close();
}

const failures = scenarios.flatMap((scenario) => scenario.failures.map((message) => `${scenario.name}: ${message}`));
const report = {
  title: "Library Podcast row and control-dialog interaction matrix",
  evidenceBoundary: "Saved Podcast-row geometry and interaction facts plus local five-width safety regression; all mutation checks use browser-intercepted responses.",
  generatedAt: new Date().toISOString(),
  baseUrl,
  passed: failures.length === 0,
  scenarioCount: scenarios.length,
  scenarios,
  failures,
};
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
if (failures.length) {
  console.error(`Library Podcast matrix failed (${failures.length}):`);
  for (const message of failures) console.error(`- ${message}`);
  console.error(`Report: ${join(outputDir, "report.json")}`);
  process.exitCode = 1;
} else {
  console.log(`Library Podcast matrix passed (${scenarios.length}/${scenarios.length}).`);
  console.log(`Report: ${join(outputDir, "report.json")}`);
}
