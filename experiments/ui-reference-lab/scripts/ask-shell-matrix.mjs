#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const labRoot = resolve(scriptDir, "..");
const artifactRoot = join(labRoot, "artifacts");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const outputDir = join(artifactRoot, `${new Date().toISOString().replace(/[:.]/g, "-")}-ask-shell-matrix`);
const viewports = [
  { name: "phone-320", width: 320, height: 720, touch: true },
  { name: "phone-390", width: 390, height: 844, touch: true },
  { name: "tablet-768", width: 768, height: 900, touch: true },
  { name: "desktop-1024", width: 1024, height: 900, touch: false },
  { name: "desktop-1440", width: 1440, height: 900, touch: false },
];

function closeEnough(actual, expected, tolerance = 0.75) {
  return Math.abs(actual - expected) <= tolerance;
}

function sameRect(a, b) {
  return ["x", "y", "width", "height"].every((key) => closeEnough(a[key], b[key]));
}

async function settle(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

async function readControl(locator) {
  return locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      background: style.backgroundColor,
      display: style.display,
      opacity: style.opacity,
      outlineStyle: style.outlineStyle,
      pointerEvents: style.pointerEvents,
      transform: style.transform,
    };
  });
}

async function checkShell(page, viewport, route, failures) {
  const chrome = page.locator('[data-ui-chrome="floating-controls"]');
  if (await chrome.count() !== 1) failures.push(`${viewport.name}/${route}: expected exactly one shared chrome`);
  const geometry = await chrome.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      background: style.backgroundColor,
      backdrop: style.backdropFilter,
      borderTopWidth: style.borderTopWidth,
      pointerEvents: style.pointerEvents,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      verticalScroll: document.documentElement.scrollHeight - innerHeight,
      clientWidth: document.documentElement.clientWidth,
      visualViewport: window.visualViewport ? {
        width: window.visualViewport.width,
        offsetLeft: window.visualViewport.offsetLeft,
      } : null,
      pageWideFixedOrSticky: [...document.querySelectorAll(".page-frame *")].filter((child) => {
        const childStyle = getComputedStyle(child);
        const childRect = child.getBoundingClientRect();
        return ["fixed", "sticky"].includes(childStyle.position) && childRect.width > 250;
      }).map((child) => child.className?.toString?.() || child.tagName),
    };
  });
  const expectedX = viewport.width >= 1024 ? 176 : 0;
  const expectedHeight = viewport.width < 640 ? 40 : 48;
  if (!closeEnough(geometry.rect.x, expectedX) || !closeEnough(geometry.rect.y, 0)) failures.push(`${viewport.name}/${route}: chrome origin ${geometry.rect.x},${geometry.rect.y}`);
  if (!closeEnough(geometry.rect.width, viewport.width - expectedX) || !closeEnough(geometry.rect.height, expectedHeight)) failures.push(`${viewport.name}/${route}: chrome is ${geometry.rect.width}×${geometry.rect.height}`);
  if (geometry.background !== "rgba(0, 0, 0, 0)" || geometry.backdrop !== "none" || geometry.borderTopWidth !== "0px" || geometry.pointerEvents !== "none") failures.push(`${viewport.name}/${route}: chrome painted a full-width surface`);
  if (geometry.overflow !== 0 || geometry.clientWidth !== viewport.width) failures.push(`${viewport.name}/${route}: horizontal overflow ${geometry.overflow}px at clientWidth ${geometry.clientWidth}`);
  if (route === "welcome" && geometry.verticalScroll > 0.5) failures.push(`${viewport.name}/${route}: welcome has ${geometry.verticalScroll}px of vertical scroll space`);
  if (viewport.touch && geometry.visualViewport && (!closeEnough(geometry.visualViewport.width, viewport.width) || !closeEnough(geometry.visualViewport.offsetLeft, 0))) failures.push(`${viewport.name}/${route}: visual viewport is ${JSON.stringify(geometry.visualViewport)}`);
  if (geometry.pageWideFixedOrSticky.length) failures.push(`${viewport.name}/${route}: page-local sticky/fixed surface ${geometry.pageWideFixedOrSticky.join(", ")}`);

  const feedback = page.locator(".topbar-feedback");
  const findMore = page.locator(".topbar-add-content");
  const goTop = page.locator(".dashboard-go-top");
  const hotkeys = page.locator(".topbar-hotkeys");
  for (const [name, locator] of [["feedback", feedback], ["find-more", findMore], ["go-top", goTop], ["hotkeys", hotkeys]]) {
    if (await locator.count() !== 1) failures.push(`${viewport.name}/${route}: ${name} count is ${await locator.count()}`);
  }
  if (await findMore.getAttribute("href") !== "/dashboard/new") failures.push(`${viewport.name}/${route}: Add Content target drifted`);
  const controlStates = { feedback: await readControl(feedback), findMore: await readControl(findMore), goTop: await readControl(goTop), hotkeys: await readControl(hotkeys) };
  for (const name of ["feedback", "findMore"]) {
    const state = controlStates[name];
    if (!closeEnough(state.rect.width, 32) || !closeEnough(state.rect.height, 32)) failures.push(`${viewport.name}/${route}: ${name} is ${state.rect.width}×${state.rect.height}`);
    if (state.rect.x < (geometry.visualViewport?.offsetLeft || 0) || state.rect.x + state.rect.width > (geometry.visualViewport?.width || viewport.width) + (geometry.visualViewport?.offsetLeft || 0)) failures.push(`${viewport.name}/${route}: ${name} leaves the visual viewport`);
  }
  if (controlStates.goTop.opacity !== "0" || controlStates.goTop.pointerEvents !== "none") failures.push(`${viewport.name}/${route}: initial Go Top is interactive`);
  if (viewport.width < 640 ? controlStates.hotkeys.display !== "none" : controlStates.hotkeys.display === "none") failures.push(`${viewport.name}/${route}: Hotkeys breakpoint drifted`);
  if (route === "history") {
    const back = page.locator(".topbar-back");
    if (await back.count() !== 1) failures.push(`${viewport.name}/${route}: shared Back is missing`);
    else {
      const backState = await readControl(back);
      if (!closeEnough(backState.rect.width, 32) || !closeEnough(backState.rect.height, 32)) failures.push(`${viewport.name}/${route}: Back is ${backState.rect.width}×${backState.rect.height}`);
    }
  } else if (await page.locator(".topbar-back").count()) failures.push(`${viewport.name}/${route}: welcome unexpectedly has Back`);
  return { geometry, controlStates };
}

async function runScenario(browser, viewport) {
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1, hasTouch: viewport.touch, isMobile: viewport.touch });
  const page = await context.newPage();
  const failures = [];
  const mutations = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") mutations.push({ method: request.method(), url: request.url() });
  });
  try {
    await page.route("**/api/episodes**", async (route) => {
      const url = new URL(route.request().url());
      if (["history", "queued"].includes(url.searchParams.get("state"))) {
        await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
        return;
      }
      await route.continue();
    });
    await page.goto(new URL("/dashboard/ask", baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    if (!await page.locator(".ask-welcome").count()) failures.push(`${viewport.name}/welcome: content missing`);
    if (await page.locator(".ask-workbench-header, .ask-history-panel, .ask-configure-model").count()) failures.push(`${viewport.name}/welcome: legacy Ask header/content returned`);
    const welcome = await checkShell(page, viewport, "welcome", failures);
    if (welcome.geometry.verticalScroll > 0.5) {
      await page.evaluate(() => window.scrollTo(0, 80));
      if (await page.evaluate(() => window.scrollY > 0.5)) failures.push(`${viewport.name}/welcome: user scroll moved a page that should fit one viewport`);
      await page.evaluate(() => window.scrollTo(0, 0));
    }

    const feedback = page.locator(".topbar-feedback");
    const feedbackInitial = await readControl(feedback);
    if (!viewport.touch) {
      await feedback.hover();
      await page.waitForTimeout(180);
      const hover = await readControl(feedback);
      if (sameRect(feedbackInitial.rect, hover.rect) === false || feedbackInitial.background === hover.background) failures.push(`${viewport.name}/welcome: Feedback hover geometry/surface drifted`);
      await page.mouse.down();
      const down = await readControl(feedback);
      if (!sameRect(feedbackInitial.rect, down.rect) || down.opacity !== "1" || down.transform !== "none") failures.push(`${viewport.name}/welcome: Feedback pointer-down moved or faded`);
      await page.mouse.up();
      // The macOS Tab setting may skip buttons. Enter keyboard modality with
      // Tab, then focus this semantic button without sending a player hotkey.
      await page.keyboard.press("Tab");
      await feedback.focus();
      const focusState = await feedback.evaluate((element) => ({
        active: document.activeElement === element,
        visible: element.matches(":focus-visible"),
        outline: getComputedStyle(element).outlineStyle,
        target: document.activeElement?.getAttribute("class") || document.activeElement?.tagName,
      }));
      if (!focusState.active || !focusState.visible || focusState.outline === "none") failures.push(`${viewport.name}/welcome: Feedback focus-visible ring missing ${JSON.stringify(focusState)}`);
    }
    await feedback.click();
    if (await page.locator(".demo-account-notice").count()) failures.push(`${viewport.name}/welcome: Feedback created an unrelated demo notice`);

    await page.goto(new URL("/dashboard/ask/history", baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    if (!await page.locator(".ask-history-search").count() || !await page.locator(".ask-history-results").count()) failures.push(`${viewport.name}/history: search/results missing`);
    const history = await checkShell(page, viewport, "history", failures);
    const maxScrollTop = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    let historyGoTop = { maxScrollTop, exercised: false };
    if (maxScrollTop > 60) {
      await page.evaluate(() => scrollTo(0, 80));
      await page.waitForTimeout(220);
      const entered = await readControl(page.locator(".dashboard-go-top"));
      if (entered.opacity !== "1" || entered.pointerEvents !== "auto") failures.push(`${viewport.name}/history: Go Top did not enter after the shared threshold`);
      await page.locator(".dashboard-go-top").click();
      await page.waitForFunction(() => scrollY < 1, null, { timeout: 4_000 });
      const exited = await readControl(page.locator(".dashboard-go-top"));
      if (exited.opacity !== "0" || exited.pointerEvents !== "none") failures.push(`${viewport.name}/history: Go Top did not reverse after activation`);
      historyGoTop = { maxScrollTop, exercised: true, entered, exited };
    }
    await page.screenshot({ path: join(outputDir, `${viewport.name}-history.png`), fullPage: true, animations: "disabled" });

    if (viewport.name === "desktop-1440") {
      await page.goto(new URL("/dashboard/ask", baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
      await settle(page);
      await page.locator(".ask-history-link").click();
      await page.waitForURL(/\/dashboard\/ask\/history$/);
      await page.locator(".topbar-back").click();
      await page.waitForURL(/\/dashboard\/ask$/);
    }
    if (mutations.length) failures.push(`${viewport.name}: unexpected mutation requests ${JSON.stringify(mutations)}`);
    return { scenario: viewport.name, failures, mutations, welcome, history, historyGoTop };
  } catch (error) {
    failures.push(`${viewport.name}/runtime: ${error instanceof Error ? error.message : String(error)}`);
    return { scenario: viewport.name, failures, mutations };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.env.UI_LAB_BROWSER_CHANNEL || "chrome" });
const results = [];
try {
  for (const viewport of viewports) results.push(await runScenario(browser, viewport));
} finally {
  await browser.close();
}
const failures = results.flatMap((result) => result.failures);
const report = { generatedAt: new Date().toISOString(), baseUrl, passed: failures.length === 0, scenarios: results.length, failures, results };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
const passedScenarios = results.filter((result) => result.failures.length === 0).length;
console.log(`Ask shell matrix ${failures.length ? "failed" : "passed"} ${passedScenarios}/${results.length} scenarios.`);
console.log(`Report: ${join(outputDir, "report.json")}`);
if (failures.length) {
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exitCode = 1;
}
