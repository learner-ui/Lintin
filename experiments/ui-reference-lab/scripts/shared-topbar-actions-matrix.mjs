#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const labRoot = resolve(scriptDir, "..");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const baseOrigin = new URL(baseUrl).origin;
const outputDir = join(labRoot, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-shared-topbar-actions-matrix`);
const viewports = [
  { name: "phone-320", width: 320, height: 720, touch: true },
  { name: "phone-390", width: 390, height: 844, touch: true },
  { name: "tablet-768", width: 768, height: 900, touch: true },
  { name: "desktop-1024", width: 1024, height: 900, touch: false },
  { name: "desktop-1440", width: 1440, height: 900, touch: false },
];

function fail(failures, condition, message) {
  if (!condition) failures.push(message);
}

function near(actual, expected, tolerance = 0.75) {
  return Math.abs(actual - expected) <= tolerance;
}

async function fetchJson(path) {
  const response = await fetch(new URL(path, baseUrl));
  if (!response.ok) throw new Error(`Preflight ${path} returned HTTP ${response.status}.`);
  return response.json();
}

async function resolveRoutes() {
  const [episodes, podcasts] = await Promise.all([
    fetchJson("/api/episodes?sort=newest&limit=1"),
    fetchJson("/api/podcasts"),
  ]);
  const episode = episodes[0];
  const podcast = podcasts[0];
  if (!episode?.id) throw new Error("Shared Topbar matrix needs one local episode.");
  if (!podcast?.id) throw new Error("Shared Topbar matrix needs one local podcast.");
  return [
    { name: "home", path: "/dashboard/home" },
    { name: "ask", path: "/dashboard/ask" },
    { name: "library", path: "/dashboard/episodes" },
    { name: "episode-detail", path: `/dashboard/episodes/${encodeURIComponent(episode.id)}` },
    { name: "podcast-detail", path: `/dashboard/podcasts/${encodeURIComponent(podcast.id)}` },
    { name: "discovery", path: "/dashboard/trending/episodes" },
    { name: "search", path: "/dashboard/search" },
    { name: "add-content", path: "/dashboard/new" },
    { name: "settings", path: "/dashboard/settings" },
    { name: "billing", path: "/dashboard/billing" },
  ];
}

async function settle(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
  });
}

async function readTopbar(page) {
  return page.evaluate(() => {
    const isVisible = (element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && Number(style.opacity) > 0
        && rect.width > 0
        && rect.height > 0;
    };
    const readControl = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        visible: isVisible(element),
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right },
        display: style.display,
        borderRadius: style.borderRadius,
        href: element.getAttribute("href"),
      };
    };
    const topbar = document.querySelector('[data-ui-chrome="floating-controls"]');
    const topbarRect = topbar?.getBoundingClientRect();
    const topbarStyle = topbar ? getComputedStyle(topbar) : null;
    const actions = document.querySelector(".dashboard-topbar .topbar-actions");
    const actionStyle = actions ? getComputedStyle(actions) : null;
    const persistentOrder = [...document.querySelectorAll(
      ".dashboard-topbar .topbar-actions > .topbar-hotkeys, .dashboard-topbar .topbar-actions > .topbar-feedback, .dashboard-topbar .topbar-actions > .topbar-add-content",
    )].map((element) => ({
      className: element.className,
      visible: isVisible(element),
    }));
    return {
      pathname: location.pathname,
      topbar: topbarRect && topbarStyle ? {
        rect: { x: topbarRect.x, y: topbarRect.y, width: topbarRect.width, height: topbarRect.height },
        background: topbarStyle.backgroundColor,
        backdrop: topbarStyle.backdropFilter,
        pointerEvents: topbarStyle.pointerEvents,
      } : null,
      actionGap: actionStyle?.gap || "",
      persistentOrder,
      hotkeys: readControl(".topbar-hotkeys"),
      feedback: readControl(".topbar-feedback"),
      addContent: readControl(".topbar-add-content"),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      clientWidth: document.documentElement.clientWidth,
      visualViewport: window.visualViewport ? {
        width: window.visualViewport.width,
        offsetLeft: window.visualViewport.offsetLeft,
      } : null,
      visibleDialogs: [...document.querySelectorAll('[role="dialog"], dialog')].filter(isVisible).length,
      visibleStatuses: [...document.querySelectorAll('[role="status"]')].filter(isVisible).length,
      demoNotice: Boolean(document.querySelector(".demo-account-notice")),
    };
  });
}

async function runViewport(browser, viewport, routes) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    screen: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    hasTouch: viewport.touch,
    isMobile: viewport.touch,
    colorScheme: "dark",
  });
  const page = await context.newPage();
  const failures = [];
  const mutations = [];
  const consoleErrors = [];
  const pageErrors = [];
  const routeResults = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") mutations.push(`${request.method()} ${request.url()}`);
  });
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  try {
    await page.addInitScript(() => localStorage.setItem("shengzhi-theme", "dark"));
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() !== "GET") {
        await route.abort("blockedbyclient");
        return;
      }
      if (["http:", "https:"].includes(url.protocol) && url.origin !== baseOrigin) {
        await route.abort("blockedbyclient");
        return;
      }
      await route.continue();
    });

    for (const route of routes) {
      await page.goto(new URL(route.path, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
      await page.locator('[data-ui-chrome="floating-controls"]').waitFor({ state: "attached", timeout: 10_000 });
      await settle(page);
      const state = await readTopbar(page);
      const label = `${viewport.name}/${route.name}`;
      fail(failures, state.topbar !== null, `${label}: shared Topbar is missing`);
      fail(failures, state.topbar?.background === "rgba(0, 0, 0, 0)" && state.topbar?.backdrop === "none", `${label}: transparent coordinate layer painted a surface`);
      fail(failures, state.topbar?.pointerEvents === "none", `${label}: Topbar empty area became interactive`);
      fail(failures, state.persistentOrder.length === 3, `${label}: persistent action DOM count is ${state.persistentOrder.length}`);
      fail(failures, state.persistentOrder[0]?.className.includes("topbar-hotkeys")
        && state.persistentOrder[1]?.className.includes("topbar-feedback")
        && state.persistentOrder[2]?.className.includes("topbar-add-content"), `${label}: persistent action order drifted`);
      const expectedVisible = viewport.width < 640 ? 2 : 3;
      fail(failures, state.persistentOrder.filter((action) => action.visible).length === expectedVisible, `${label}: visible persistent action count is ${state.persistentOrder.filter((action) => action.visible).length}`);
      fail(failures, viewport.width < 640 ? !state.hotkeys?.visible : state.hotkeys?.visible, `${label}: Hotkeys breakpoint drifted`);
      fail(failures, state.feedback?.visible && state.addContent?.visible, `${label}: Feedback or Add Content is hidden`);
      fail(failures, state.addContent?.href === "/dashboard/new", `${label}: Add Content target is ${state.addContent?.href}`);
      fail(failures, state.actionGap === (viewport.width < 640 ? "4px" : "8px"), `${label}: action gap is ${state.actionGap}`);
      for (const [name, control] of [["feedback", state.feedback], ["add-content", state.addContent]]) {
        fail(failures, control && near(control.rect.width, 32) && near(control.rect.height, 32), `${label}: ${name} is ${control?.rect.width}×${control?.rect.height}`);
        fail(failures, control?.borderRadius === "50%", `${label}: ${name} is not circular (${control?.borderRadius})`);
        const visualLeft = state.visualViewport?.offsetLeft || 0;
        const visualRight = visualLeft + (state.visualViewport?.width || viewport.width);
        fail(failures, control && control.rect.x >= visualLeft - 0.5 && control.rect.right <= visualRight + 0.5, `${label}: ${name} leaves visual viewport`);
      }
      fail(failures, state.overflow === 0 && state.clientWidth === viewport.width, `${label}: horizontal overflow is ${state.overflow}px at clientWidth ${state.clientWidth}`);
      if (viewport.touch && state.visualViewport) {
        fail(failures, near(state.visualViewport.width, viewport.width) && near(state.visualViewport.offsetLeft, 0), `${label}: visual viewport is ${JSON.stringify(state.visualViewport)}`);
      }

      const mutationsBeforeFeedback = mutations.length;
      const urlBeforeFeedback = page.url();
      await page.locator(".topbar-feedback").click();
      await page.evaluate(() => new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));
      const afterFeedback = await readTopbar(page);
      fail(failures, page.url() === urlBeforeFeedback, `${label}: Feedback changed route to ${page.url()}`);
      fail(failures, mutations.length === mutationsBeforeFeedback, `${label}: Feedback caused a network mutation`);
      fail(failures, afterFeedback.visibleDialogs === state.visibleDialogs && afterFeedback.visibleStatuses === state.visibleStatuses, `${label}: Feedback opened an extra surface`);
      fail(failures, !afterFeedback.demoNotice, `${label}: Feedback created a demo notice`);

      await page.locator(".topbar-add-content").click();
      await page.waitForURL((url) => url.pathname === "/dashboard/new", { timeout: 10_000 });
      routeResults.push({ route, state, afterFeedback, addContentDestination: new URL(page.url()).pathname });
      if (route.name === "home") {
        await page.goto(new URL(route.path, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
        await settle(page);
        await page.screenshot({ path: join(outputDir, `${viewport.name}-home-actions.png`), fullPage: false, animations: "disabled" });
      }
    }
  } catch (error) {
    failures.push(`${viewport.name}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await context.close();
  }
  fail(failures, pageErrors.length === 0, `${viewport.name}: page errors ${JSON.stringify(pageErrors)}`);
  return {
    viewport,
    failures,
    mutations,
    blockedBackgroundMutations: mutations.filter((request) => request.startsWith("PUT ")),
    consoleErrors,
    pageErrors,
    routeResults,
  };
}

mkdirSync(outputDir, { recursive: true });
const routes = await resolveRoutes();
const browser = await chromium.launch({ headless: true, channel: process.env.UI_LAB_BROWSER_CHANNEL || "chrome" });
const results = [];
try {
  for (const viewport of viewports) results.push(await runViewport(browser, viewport, routes));
} finally {
  await browser.close();
}
const failures = results.flatMap((result) => result.failures);
const report = { generatedAt: new Date().toISOString(), baseUrl, routes, passed: failures.length === 0, results };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(`Shared Topbar actions matrix ${failures.length ? "failed" : "passed"} ${results.filter((result) => result.failures.length === 0).length}/${results.length} scenarios.`);
console.log(`Report: ${join(outputDir, "report.json")}`);
if (failures.length) {
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exitCode = 1;
}
