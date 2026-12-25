#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { planStickyThresholdProbe } from "./scroll-chrome-threshold.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const labRoot = resolve(scriptDir, "..");
const artifactRoot = join(labRoot, "artifacts");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://localhost:3000";
const runStamp = new Date().toISOString().replace(/[:.]/g, "-");
const outputDir = join(artifactRoot, `${runStamp}-scroll-chrome-matrix`);

function isPlayerHistoryRequest(url) {
  return url.pathname === "/api/episodes" && url.searchParams.get("state") === "history";
}

const viewports = [
  { name: "phone-320", width: 320, height: 700 },
  { name: "phone-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "desktop-1024", width: 1024, height: 768 },
  { name: "desktop-1440", width: 1440, height: 900 },
];

const libraryRoutes = [
  {
    name: "library-episodes",
    path: "/dashboard/episodes",
    readySelector: ".library-section-header",
    expected: { context: true, sticky: true },
  },
  {
    name: "library-podcasts",
    path: "/dashboard/podcasts",
    readySelector: ".library-section-header",
    expected: { context: true, sticky: true },
  },
  {
    name: "library-clips",
    path: "/dashboard/clips",
    readySelector: ".library-section-header",
    expected: { context: true, sticky: false },
  },
  {
    name: "library-lists",
    path: "/dashboard/lists",
    readySelector: ".library-section-header",
    expected: { context: true, sticky: true },
  },
];

async function fetchJson(path) {
  const response = await fetch(new URL(path, baseUrl));
  if (!response.ok) throw new Error(`Preflight ${path} returned HTTP ${response.status}.`);
  return response.json();
}

async function resolveUnprocessedEpisode(episodes) {
  for (const episode of episodes) {
    const detail = await fetchJson(`/api/episodes/${encodeURIComponent(episode.id)}`);
    if (detail.quality?.workspace_ready === false) return episode;
  }
  throw new Error("Scroll Chrome matrix needs one unprocessed episode fixture.");
}

async function resolveRoutes() {
  const [collections, podcasts, runs, episodes] = await Promise.all([
    fetchJson("/api/discovery/collections"),
    fetchJson("/api/podcasts"),
    fetchJson("/api/ai/runs?limit=100"),
    fetchJson("/api/episodes?sort=newest&limit=100"),
  ]);
  const collection = [...collections].sort((left, right) => Number(right.episode_count || 0) - Number(left.episode_count || 0))[0];
  const podcast = [...podcasts].sort((left, right) => Number(right.episodes || 0) - Number(left.episodes || 0))[0];
  const answer = runs.find((run) => run.task === "ask" && run.status === "SUCCEEDED" && run.question);
  const unprocessedEpisode = await resolveUnprocessedEpisode(episodes);
  if (!collection) throw new Error("Scroll Chrome matrix needs at least one public collection fixture.");
  if (!podcast) throw new Error("Scroll Chrome matrix needs at least one podcast fixture.");
  if (!answer) throw new Error("Scroll Chrome matrix needs one successful Ask run fixture.");
  return [
    {
      name: "collection-detail",
      path: `/dashboard/collections/${encodeURIComponent(collection.id)}`,
      readySelector: ".editorial-collection-hero h1",
      expected: { context: true, sticky: false },
    },
    {
      name: "podcast-detail",
      path: `/dashboard/podcasts/${encodeURIComponent(podcast.id)}`,
      readySelector: ".podcast-detail-identity h1",
      expected: { context: true, sticky: true },
    },
    {
      name: "ask-answer",
      path: `/dashboard/answer/${encodeURIComponent(answer.id)}`,
      readySelector: ".ask-answer-question h1",
      expected: { context: true, sticky: false },
    },
    {
      name: "episode-unprocessed",
      path: `/dashboard/episodes/${encodeURIComponent(unprocessedEpisode.id)}`,
      readySelector: ".episode-identity h1",
      expected: { context: true, sticky: true, contiguousScrim: true },
    },
    ...libraryRoutes,
  ];
}

async function settle(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await page.waitForTimeout(120);
}

async function waitForStableScrollHeight(page) {
  let previousHeight = -1;
  let stableSamples = 0;
  const deadline = Date.now() + 2_500;
  while (Date.now() < deadline && stableSamples < 3) {
    const currentHeight = await page.evaluate(() => {
      const target = document.querySelector(".library-scrollarea");
      return target ? target.scrollHeight : document.documentElement.scrollHeight;
    });
    stableSamples = currentHeight === previousHeight ? stableSamples + 1 : 0;
    previousHeight = currentHeight;
    if (stableSamples < 3) await page.waitForTimeout(100);
  }
  return previousHeight;
}

async function readState(page) {
  return page.evaluate(({ viewportWidth, viewportHeight }) => {
    const isVisible = (element) => {
      if (!element) return false;
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && Number(style.opacity) > 0
        && rect.width > 0
        && rect.height > 0;
    };
    const rectData = (element) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return {
        x: Number(rect.x.toFixed(2)),
        y: Number(rect.y.toFixed(2)),
        width: Number(rect.width.toFixed(2)),
        height: Number(rect.height.toFixed(2)),
      };
    };
    const scrim = document.querySelector(".dashboard-scroll-scrim");
    const context = document.querySelector(".dashboard-topbar-context");
    const goTop = document.querySelector(".dashboard-go-top");
    const sticky = document.querySelector(
      ".library-scroll-toolbar, .episode-primary-actions, .podcast-detail-actions",
    );
    const titleAnchor = document.querySelector(
      ".episode-identity h1, .editorial-collection-hero h1, .podcast-detail-identity h1, .ask-answer-question h1, .library-section-header",
    );
    const topbar = document.querySelector("[data-ui-chrome='floating-controls']");
    const controls = [...document.querySelectorAll("[data-ui-control='floating-icon']")]
      .filter(isVisible)
      .map((element) => ({
        label: element.getAttribute("aria-label") || element.getAttribute("title") || "",
        rect: rectData(element),
      }));
    const documentWidth = document.documentElement.scrollWidth;
    const scrollTarget = document.querySelector(".library-scrollarea");
    const targetScrollTop = scrollTarget ? scrollTarget.scrollTop : window.scrollY;
    const targetScrollHeight = scrollTarget ? scrollTarget.scrollHeight : document.documentElement.scrollHeight;
    const targetClientHeight = scrollTarget ? scrollTarget.clientHeight : viewportHeight;
    const maxScrollTop = Math.max(0, targetScrollHeight - targetClientHeight);
    const scrimHeight = scrim ? Number.parseFloat(scrim.style.height || "0") || 0 : 0;
    return {
      viewport: { width: viewportWidth, height: viewportHeight },
      scrollTop: Number(targetScrollTop.toFixed(2)),
      maxScrollTop: Number(maxScrollTop.toFixed(2)),
      scrollHeight: targetScrollHeight,
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: documentWidth,
      overflow: documentWidth - document.documentElement.clientWidth,
      registered: Boolean(scrim),
      contextVisible: Boolean(context && context.classList.contains("is-visible") && context.getAttribute("aria-hidden") !== "true"),
      contextRect: rectData(context),
      goTopVisible: Boolean(goTop && goTop.classList.contains("is-visible") && isVisible(goTop)),
      scrimHeight,
      toolbarDocked: scrim?.dataset.toolbarDocked === "true",
      stickyRect: rectData(sticky),
      stickyTop: sticky ? Number.parseFloat(getComputedStyle(sticky).top) : null,
      titleAnchorRect: rectData(titleAnchor),
      topbarRect: rectData(topbar),
      controls,
    };
  }, { viewportWidth: page.viewportSize().width, viewportHeight: page.viewportSize().height });
}

async function scrollTo(page, top) {
  await page.evaluate((nextTop) => {
    const target = document.querySelector(".library-scrollarea");
    if (target) target.scrollTo({ top: nextTop, behavior: "auto" });
    else window.scrollTo(0, nextTop);
  }, top);
  await page.waitForFunction((expected) => {
    const target = document.querySelector(".library-scrollarea");
    const current = target ? target.scrollTop : window.scrollY;
    return Math.abs(current - expected) < 2;
  }, top, { timeout: 5_000 }).catch(() => {});
  await page.waitForTimeout(100);
}

async function waitForTop(page) {
  const deadline = Date.now() + 3_500;
  while (Date.now() < deadline) {
    if (await page.evaluate(() => (document.querySelector(".library-scrollarea")?.scrollTop ?? window.scrollY) <= 2)) return true;
    await page.waitForTimeout(100);
  }
  return false;
}

function addFailure(failures, message) {
  failures.push(message);
}

function checkState({ route, viewport, phase, state, failures }) {
  if (!state.registered) addFailure(failures, `${route}/${viewport}/${phase}: shared controller is not registered`);
  if (state.overflow > 0.5) addFailure(failures, `${route}/${viewport}/${phase}: horizontal overflow ${state.overflow}px`);
  for (const control of state.controls) {
    if (Math.abs(control.rect.width - 32) > 0.75 || Math.abs(control.rect.height - 32) > 0.75) {
      addFailure(failures, `${route}/${viewport}/${phase}: ${control.label || "topbar control"} is ${control.rect.width}×${control.rect.height}, expected 32×32`);
    }
  }
}

async function runRoute(browser, route, viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: "reduce" });
  const page = await context.newPage();
  const failures = [];
  const phases = {};
  let stickyThresholdProbe = null;
  const diagnostics = {
    pageErrors: [],
    consoleErrors: [],
    failedRequests: [],
    neutralizedPlayerHistoryAborts: [],
    episodeApiResponses: [],
    playerHistoryNeutralized: false,
  };
  await page.route("**/api/episodes?*", async (requestRoute) => {
    const url = new URL(requestRoute.request().url());
    if (!isPlayerHistoryRequest(url)) {
      await requestRoute.continue();
      return;
    }
    diagnostics.playerHistoryNeutralized = true;
    await requestRoute.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });
  page.on("pageerror", (error) => diagnostics.pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") diagnostics.consoleErrors.push(message.text());
  });
  page.on("requestfailed", (request) => {
    const url = new URL(request.url());
    if (url.origin === new URL(baseUrl).origin) {
      const failure = {
        method: request.method(),
        path: `${url.pathname}${url.search}`,
        error: request.failure()?.errorText || "unknown request failure",
      };
      if (isPlayerHistoryRequest(url)) diagnostics.neutralizedPlayerHistoryAborts.push(failure);
      else diagnostics.failedRequests.push(failure);
    }
  });
  page.on("response", async (response) => {
    const url = new URL(response.url());
    if (url.origin === new URL(baseUrl).origin && /^\/api\/episodes\/[^/]+$/.test(url.pathname)) {
      const entry = { path: url.pathname, status: response.status() };
      diagnostics.episodeApiResponses.push(entry);
      if (!response.ok()) {
        entry.body = await response.text().then((body) => body.slice(0, 1_000)).catch(() => "unavailable");
      }
    }
  });
  try {
    await page.goto(new URL(route.path, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForSelector(route.readySelector, { state: "visible", timeout: 15_000 });
    await settle(page);
    await waitForStableScrollHeight(page);
    await scrollTo(page, 0);
    phases.initial = await readState(page);
    checkState({ route: route.name, viewport: viewport.name, phase: "initial", state: phases.initial, failures });
    if (phases.initial.contextVisible) addFailure(failures, `${route.name}/${viewport.name}/initial: context is visible before scrolling`);
    if (phases.initial.scrimHeight > 0.5) addFailure(failures, `${route.name}/${viewport.name}/initial: Scrim is ${phases.initial.scrimHeight}px before scrolling`);
    if (phases.initial.goTopVisible) addFailure(failures, `${route.name}/${viewport.name}/initial: Go Top is visible before scrolling`);

    const maxScrollTop = phases.initial.maxScrollTop;
    if (route.expected.contiguousScrim) {
      stickyThresholdProbe = planStickyThresholdProbe({
        maxScrollTop,
        stickyRectY: phases.initial.stickyRect?.y,
        stickyTop: phases.initial.stickyTop,
      });
      if (!stickyThresholdProbe) {
        addFailure(failures, `${route.name}/${viewport.name}/sticky-threshold: registered sticky geometry is missing or invalid`);
      } else if (!stickyThresholdProbe.reachable) {
        const skipped = {
          skipped: "sticky-threshold-unreachable",
          stickyThreshold: stickyThresholdProbe.stickyThreshold,
          requiredScrollTop: stickyThresholdProbe.afterScrollTop,
          maxScrollTop: stickyThresholdProbe.maxScrollTop,
        };
        phases.beforeSticky = { ...skipped };
        phases.afterSticky = { ...skipped };
        phases.reverseSticky = { ...skipped };
      } else {
        await scrollTo(page, stickyThresholdProbe.beforeScrollTop);
        phases.beforeSticky = await readState(page);
        checkState({ route: route.name, viewport: viewport.name, phase: "before-sticky", state: phases.beforeSticky, failures });
        if (phases.beforeSticky.toolbarDocked) addFailure(failures, `${route.name}/${viewport.name}/before-sticky: toolbar docked before its geometry threshold`);

        await scrollTo(page, stickyThresholdProbe.afterScrollTop);
        phases.afterSticky = await readState(page);
        checkState({ route: route.name, viewport: viewport.name, phase: "after-sticky", state: phases.afterSticky, failures });
        const expectedScrimHeight = phases.afterSticky.stickyRect
          ? phases.afterSticky.stickyRect.y + phases.afterSticky.stickyRect.height
          : 0;
        if (Math.abs(phases.afterSticky.scrollTop - stickyThresholdProbe.afterScrollTop) > 1) {
          addFailure(failures, `${route.name}/${viewport.name}/after-sticky: browser reached ${phases.afterSticky.scrollTop}px instead of ${stickyThresholdProbe.afterScrollTop}px`);
        }
        if (!phases.afterSticky.toolbarDocked) addFailure(failures, `${route.name}/${viewport.name}/after-sticky: toolbar did not dock after its geometry threshold`);
        if (Math.abs(phases.afterSticky.scrimHeight - expectedScrimHeight) > 0.75) {
          addFailure(failures, `${route.name}/${viewport.name}/after-sticky: Scrim ${phases.afterSticky.scrimHeight}px does not continuously cover the sticky bottom ${expectedScrimHeight}px`);
        }

        await scrollTo(page, stickyThresholdProbe.beforeScrollTop);
        phases.reverseSticky = await readState(page);
        checkState({ route: route.name, viewport: viewport.name, phase: "reverse-sticky", state: phases.reverseSticky, failures });
        if (phases.reverseSticky.toolbarDocked) addFailure(failures, `${route.name}/${viewport.name}/reverse-sticky: toolbar remained docked after crossing back above the threshold`);
        if (phases.reverseSticky.scrimHeight >= expectedScrimHeight - 0.75) {
          addFailure(failures, `${route.name}/${viewport.name}/reverse-sticky: Scrim retained the docked height after reverse scrolling`);
        }
      }
    }
    const middleTop = Math.min(maxScrollTop, Math.max(72, Math.round(maxScrollTop * 0.35)));
    await scrollTo(page, middleTop);
    phases.middle = await readState(page);
    checkState({ route: route.name, viewport: viewport.name, phase: "middle", state: phases.middle, failures });

    await scrollTo(page, maxScrollTop);
    phases.docked = await readState(page);
    checkState({ route: route.name, viewport: viewport.name, phase: "docked", state: phases.docked, failures });
    const longEnough = maxScrollTop > 60;
    const contextEligible = Boolean(
      phases.docked.titleAnchorRect
      && phases.docked.titleAnchorRect.y + phases.docked.titleAnchorRect.height < 0,
    );
    const stickyEligible = Boolean(
      phases.docked.stickyRect
      && Number.isFinite(phases.docked.stickyTop)
      && phases.docked.stickyRect.y <= phases.docked.stickyTop + 0.5,
    );
    if (longEnough && !phases.docked.goTopVisible) addFailure(failures, `${route.name}/${viewport.name}/docked: Go Top did not enter at scrollTop ${phases.docked.scrollTop}`);
    if (contextEligible && route.expected.context && !phases.docked.contextVisible) addFailure(failures, `${route.name}/${viewport.name}/docked: expected compact context after title left viewport`);
    if ((contextEligible || stickyEligible) && phases.docked.scrimHeight <= 0.5) addFailure(failures, `${route.name}/${viewport.name}/docked: expected Scrim after a registered chrome track completed`);
    if (stickyEligible && route.expected.sticky && !phases.docked.toolbarDocked) addFailure(failures, `${route.name}/${viewport.name}/docked: expected sticky toolbar to dock`);
    if (longEnough && !route.expected.sticky && phases.docked.toolbarDocked) addFailure(failures, `${route.name}/${viewport.name}/docked: unexpected sticky toolbar state`);

    await scrollTo(page, 0);
    phases.reverse = await readState(page);
    checkState({ route: route.name, viewport: viewport.name, phase: "reverse", state: phases.reverse, failures });
    if (phases.reverse.contextVisible || phases.reverse.scrimHeight > 0.5 || phases.reverse.toolbarDocked || phases.reverse.goTopVisible) {
      addFailure(failures, `${route.name}/${viewport.name}/reverse: chrome did not fully restore to initial state`);
    }

    await scrollTo(page, maxScrollTop);
    const goTopButton = page.locator(".dashboard-go-top.is-visible").first();
    if (longEnough && await goTopButton.count()) {
      await goTopButton.click();
      const reachedTop = await waitForTop(page);
      phases.goTop = await readState(page);
      checkState({ route: route.name, viewport: viewport.name, phase: "go-top", state: phases.goTop, failures });
      if (!reachedTop || phases.goTop.scrollTop > 2) addFailure(failures, `${route.name}/${viewport.name}/go-top: click did not return to scrollTop 0`);
      if (phases.goTop.contextVisible || phases.goTop.scrimHeight > 0.5 || phases.goTop.toolbarDocked || phases.goTop.goTopVisible) {
        addFailure(failures, `${route.name}/${viewport.name}/go-top: chrome remained active after returning to top`);
      }
    } else {
      phases.goTop = { skipped: !longEnough ? "content-shorter-than-go-top-threshold" : "button-not-visible" };
    }
  } catch (error) {
    addFailure(failures, `${route.name}/${viewport.name}: ${error instanceof Error ? error.message : String(error)}`);
    phases.failure = await page.evaluate(() => ({
      url: window.location.href,
      readyState: document.readyState,
      title: document.title,
      bodyText: document.body?.innerText.slice(0, 1_000) || "",
      shellMounted: Boolean(document.querySelector(".dashboard-shell")),
      readySelectorCandidates: {
        episodeIdentity: document.querySelectorAll(".episode-identity h1").length,
        loading: document.querySelectorAll("[aria-busy='true']").length,
      },
    })).catch((evaluationError) => ({ evaluationError: evaluationError.message }));
  } finally {
    await context.close();
  }
  return { route: route.name, path: route.path, viewport, stickyThresholdProbe, phases, diagnostics, failures };
}

async function main() {
  mkdirSync(outputDir, { recursive: true });
  const routes = await resolveRoutes();
  const browser = await chromium.launch({ channel: process.env.UI_LAB_BROWSER_CHANNEL || "chrome", headless: true });
  const results = [];
  try {
    for (const route of routes) {
      const routeResults = await Promise.all(
        viewports.map((viewport) => runRoute(browser, route, viewport)),
      );
      results.push(...routeResults);
    }
  } finally {
    await browser.close();
  }
  const failures = results.flatMap((result) => result.failures);
  const report = {
    generatedAt: new Date().toISOString(),
    baseUrl,
    viewports,
    routes,
    summary: {
      scenarios: results.length,
      passed: results.length - results.filter((result) => result.failures.length).length,
      failed: results.filter((result) => result.failures.length).length,
      failures: failures.length,
    },
    results,
  };
  const reportPath = join(outputDir, "report.json");
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({ ...report.summary, report: reportPath }, null, 2));
  if (failures.length) {
    console.error(failures.map((failure) => `- ${failure}`).join("\n"));
    process.exitCode = 1;
  }
}

await main();
