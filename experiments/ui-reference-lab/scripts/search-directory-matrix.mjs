#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import {
  SEARCH_DIRECTORY_QUERY,
  createSearchDirectoryAudit,
  createSearchDirectoryFixture,
  installSearchDirectoryFixtureRoutes,
} from "./search-directory-fixture.mjs";

const scriptDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const labRoot = resolve(scriptDir, "..");
const artifactRoot = join(labRoot, "artifacts");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const outputDir = join(
  artifactRoot,
  `${new Date().toISOString().replace(/[:.]/g, "-")}-search-directory-matrix`,
);

const viewports = [
  { name: "phone-320", width: 320, height: 720, columns: 1, cardHeight: 214, skeletonHeight: 208 },
  { name: "phone-390", width: 390, height: 844, columns: 1, cardHeight: 214, skeletonHeight: 208 },
  { name: "tablet-768", width: 768, height: 1024, columns: 1, cardHeight: 242, skeletonHeight: 240 },
  { name: "desktop-1024", width: 1024, height: 900, columns: 1, cardHeight: 242, skeletonHeight: 240 },
  { name: "desktop-1440", width: 1440, height: 900, columns: 2, cardHeight: 242, skeletonHeight: 240 },
];

function addFailure(failures, message) {
  failures.push(message);
}

async function settle(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
  await page.locator("#episode-result-count").waitFor({ state: "visible", timeout: 45_000 });
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
  });
}

async function readPage(page) {
  return page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll(".global-episode-results > article"));
    const directoryCard = cards[1] || cards[0];
    const rect = (element) => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return {
        x: Number(value.x.toFixed(2)),
        y: Number(value.y.toFixed(2)),
        width: Number(value.width.toFixed(2)),
        height: Number(value.height.toFixed(2)),
      };
    };
    const description = directoryCard?.querySelector(":scope > p");
    let selectableDescription = false;
    if (description) {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(description);
      selection?.removeAllRanges();
      selection?.addRange(range);
      selectableDescription = Boolean(selection?.toString().trim());
      selection?.removeAllRanges();
    }
    return {
      viewport: {
        innerWidth,
        innerHeight,
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
      },
      tabs: document.querySelectorAll(".global-search-tabs [role='tab']").length,
      heading: document.querySelector("#episode-result-count")?.textContent?.trim() || "",
      cardCount: cards.length,
      gridColumns: getComputedStyle(document.querySelector(".global-episode-results")).gridTemplateColumns.split(" ").length,
      cardRect: rect(directoryCard),
      coverTag: directoryCard?.querySelector(".global-result-cover")?.tagName || "",
      podcastTag: directoryCard?.querySelector(".global-result-podcast")?.tagName || "",
      anchors: Array.from(directoryCard?.querySelectorAll("a") || []).map((anchor) => ({
        href: anchor.getAttribute("href") || "",
        label: anchor.getAttribute("aria-label") || "",
        rect: rect(anchor),
      })),
      selectableDescription,
      pageOptions: document.querySelectorAll(".global-search-pagination option").length,
    };
  });
}

async function settlePodcast(page, expectLocal) {
  await page.locator(".global-directory-results").waitFor({ state: "visible", timeout: 45_000 });
  if (expectLocal) {
    await page.locator("#podcast-result-count").waitFor({ state: "visible", timeout: 45_000 });
  }
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
  });
}

async function readPodcastResults(page) {
  return page.evaluate(() => {
    const rect = (element) => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return {
        x: Number(value.x.toFixed(2)),
        y: Number(value.y.toFixed(2)),
        width: Number(value.width.toFixed(2)),
        height: Number(value.height.toFixed(2)),
      };
    };
    const localGrid = document.querySelector(".global-podcast-results");
    const localCard = document.querySelector(".global-podcast-results > article");
    const directorySection = document.querySelector(".global-directory-results");
    const directoryGrid = directorySection?.querySelector(":scope > div:last-child");
    return {
      viewport: {
        innerWidth,
        innerHeight,
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
      },
      localHeading: document.querySelector("#podcast-result-count")?.textContent?.trim() || "",
      directoryHeading: document.querySelector("#directory-result-count")?.textContent?.trim() || "",
      localCards: document.querySelectorAll(".global-podcast-results > article").length,
      directoryCards: document.querySelectorAll(".global-directory-results > div:last-child > a").length,
      localGridColumns: localGrid ? getComputedStyle(localGrid).gridTemplateColumns.split(/\s+/).length : 0,
      directoryGridColumns: directoryGrid ? getComputedStyle(directoryGrid).gridTemplateColumns.split(/\s+/).length : 0,
      localCardRect: rect(localCard),
      localCoverRect: rect(localCard?.querySelector(":scope > .global-podcast-cover")),
      directoryHeadingRect: rect(directorySection?.querySelector(":scope > .global-search-count")),
      directoryClass: directorySection?.className || "",
      localLinks: Array.from(localCard?.querySelectorAll("a") || []).map((anchor) => anchor.getAttribute("href") || ""),
      directoryLinks: Array.from(directorySection?.querySelectorAll(":scope > div:last-child > a") || []).slice(0, 3).map((anchor) => anchor.getAttribute("href") || ""),
    };
  });
}

async function runPodcastResultsScenario(browser, viewport, fixture, expectLocal) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    hasTouch: viewport.width < 640,
    isMobile: viewport.width < 640,
    reducedMotion: "no-preference",
  });
  const page = await context.newPage();
  const failures = [];
  const mutations = [];
  const runtimeErrors = [];
  const apiAudit = createSearchDirectoryAudit();
  page.on("request", (request) => {
    const requestUrl = new URL(request.url());
    if (request.method() !== "GET" && !requestUrl.pathname.startsWith("/__nextjs_")) {
      mutations.push(`${request.method()} ${request.url()}`);
    }
  });
  page.on("console", (message) => {
    if (message.type() === "error") runtimeErrors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => runtimeErrors.push(`page: ${error.message}`));
  await installSearchDirectoryFixtureRoutes(page, fixture, apiAudit);

  const url = new URL("/dashboard/search", baseUrl);
  url.searchParams.set("q", SEARCH_DIRECTORY_QUERY);
  url.searchParams.set("tab", "podcasts");
  await page.goto(url.toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
  await page.locator(".global-search-skeleton-grid").waitFor({ state: "visible", timeout: 10_000 });
  const loading = await readLoading(page);
  await settlePodcast(page, expectLocal);
  const results = await readPodcastResults(page);

  if (results.viewport.innerWidth !== viewport.width || results.viewport.innerHeight !== viewport.height) {
    failures.push(`${viewport.name}/podcasts: viewport is ${results.viewport.innerWidth}×${results.viewport.innerHeight}`);
  }
  if (results.viewport.scrollWidth !== results.viewport.clientWidth) {
    failures.push(`${viewport.name}/podcasts: horizontal overflow ${results.viewport.scrollWidth - results.viewport.clientWidth}px`);
  }
  const expectedDirectoryColumns = viewport.width <= 700 ? 2 : viewport.width <= 1100 ? 4 : 6;
  if (expectLocal) {
    const expectedLocalColumns = viewport.width <= 1100 ? 1 : 2;
    const expectedCover = viewport.width <= 360 ? 104 : viewport.width <= 700 ? 132 : 192;
    if (!/^1\s/.test(results.localHeading)) failures.push(`${viewport.name}/podcasts: local heading is ${results.localHeading}`);
    if (results.localCards !== 1) failures.push(`${viewport.name}/podcasts: local card count is ${results.localCards}`);
    if (results.localGridColumns !== expectedLocalColumns) failures.push(`${viewport.name}/podcasts: local grid has ${results.localGridColumns} columns`);
    if (Math.abs((results.localCoverRect?.width || 0) - expectedCover) > 0.75 || Math.abs((results.localCoverRect?.height || 0) - expectedCover) > 0.75) {
      failures.push(`${viewport.name}/podcasts: local cover is ${results.localCoverRect?.width}×${results.localCoverRect?.height}`);
    }
    if (results.directoryClass.includes("is-first")) failures.push(`${viewport.name}/podcasts: directory group incorrectly marked first with local results`);
    if (!((results.directoryHeadingRect?.y || 0) > (results.localCardRect?.y || 0))) failures.push(`${viewport.name}/podcasts: source groups are out of order`);
    if (results.localLinks.length !== 3 || results.localLinks.some((href) => href !== "/dashboard/podcasts/42")) {
      failures.push(`${viewport.name}/podcasts: local result gained a directory target`);
    }
  } else {
    if (results.localHeading || results.localCards !== 0) failures.push(`${viewport.name}/podcasts: directory-only state leaked local results`);
    if (!results.directoryClass.includes("is-first")) failures.push(`${viewport.name}/podcasts: directory-only group is not first`);
  }
  if (results.directoryCards !== (expectLocal ? 9 : 10)) failures.push(`${viewport.name}/podcasts: directory card count is ${results.directoryCards}`);
  if (results.directoryGridColumns !== expectedDirectoryColumns) failures.push(`${viewport.name}/podcasts: directory grid has ${results.directoryGridColumns} columns`);
  if (!results.directoryHeading.includes("iTunes")) failures.push(`${viewport.name}/podcasts: directory heading is ${results.directoryHeading}`);
  if (results.directoryLinks.some((href) => !href.startsWith("/dashboard/catalog/open?"))) {
    failures.push(`${viewport.name}/podcasts: directory result bypassed catalog-open`);
  }
  if (mutations.length) failures.push(`${viewport.name}/podcasts: search emitted mutations: ${mutations.join(", ")}`);
  if (apiAudit.forbiddenRequests.length) failures.push(`${viewport.name}/podcasts: unexpected API requests: ${JSON.stringify(apiAudit.forbiddenRequests)}`);
  if (runtimeErrors.length) failures.push(`${viewport.name}/podcasts: runtime errors: ${runtimeErrors.join(" | ")}`);

  await page.screenshot({ path: join(outputDir, `${viewport.name}-podcasts${expectLocal ? "" : "-directory-only"}.png`), fullPage: false });
  await context.close();
  return {
    viewport: viewport.name,
    kind: "podcasts",
    expectLocal,
    loading,
    results,
    mutations,
    apiAudit,
    runtimeErrors,
    failures,
  };
}

async function readLoading(page) {
  return page.evaluate(() => {
    const button = document.querySelector(".global-search-submit");
    const skeleton = document.querySelector(".global-search-skeleton-grid");
    const blocks = Array.from(skeleton?.children || []);
    const firstRect = blocks[0]?.getBoundingClientRect();
    const firstStyle = blocks[0] ? getComputedStyle(blocks[0]) : null;
    return {
      buttonBusy: button?.getAttribute("aria-busy") || "",
      buttonDisabled: button instanceof HTMLButtonElement ? button.disabled : null,
      searchIcon: button?.querySelector("svg")?.getAttribute("data-lucide") || button?.querySelector("svg")?.className?.baseVal || "",
      heading: document.querySelector(".global-search-skeleton h1")?.textContent?.trim() || "",
      blockCount: blocks.length,
      columns: skeleton ? getComputedStyle(skeleton).gridTemplateColumns.split(" ").length : 0,
      height: firstRect ? Number(firstRect.height.toFixed(2)) : 0,
      animationName: firstStyle?.animationName || "",
      animationDuration: firstStyle?.animationDuration || "",
      animationTimingFunction: firstStyle?.animationTimingFunction || "",
    };
  });
}

async function runCatalogOpenScenario(browser, viewport, fixture, kind) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    hasTouch: viewport.width < 640,
    isMobile: viewport.width < 640,
  });
  const page = await context.newPage();
  const failures = [];
  const audit = createSearchDirectoryAudit();
  const runtimeErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") runtimeErrors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => runtimeErrors.push(`page: ${error.message}`));
  await installSearchDirectoryFixtureRoutes(page, fixture, audit);

  const searchUrl = new URL("/dashboard/search", baseUrl);
  searchUrl.searchParams.set("q", SEARCH_DIRECTORY_QUERY);
  searchUrl.searchParams.set("tab", kind === "podcast" ? "podcasts" : "episodes");
  await page.goto(searchUrl.toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
  if (kind === "podcast") {
    await page.locator(".global-directory-results a").first().waitFor({ state: "visible", timeout: 45_000 });
    await page.locator(".global-directory-results a").first().click();
  } else {
    await page.locator(".global-episode-results > article h2").first().waitFor({ state: "visible", timeout: 45_000 });
    await page.locator(".global-episode-results > article h2").first().click();
  }
  const destination = kind === "podcast" ? /\/dashboard\/podcasts\/\d+$/ : /\/dashboard\/episodes\/\d+$/;
  await page.waitForURL(destination, { timeout: 45_000 });
  await page.waitForTimeout(350);
  const resolveRequests = audit.allowedRequests.filter(
    (request) => request.method === "POST" && request.path === "/api/apple/catalog/resolve",
  );
  if (resolveRequests.length !== 1) {
    failures.push(`${viewport.name}/${kind}: expected one catalog resolve, got ${resolveRequests.length}`);
  }
  if (audit.forbiddenRequests.some((request) => request.path === "/api/podcasts/import")) {
    failures.push(`${viewport.name}/${kind}: directory open called user import`);
  }
  await page.goBack({ waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => {});
  if (!page.url().includes("/dashboard/search")) {
    failures.push(`${viewport.name}/${kind}: browser Back did not return to search`);
  }
  if (runtimeErrors.length) failures.push(`${viewport.name}/${kind}: runtime errors: ${runtimeErrors.join(" | ")}`);
  const result = {
    kind,
    destination: page.url(),
    resolveRequests,
    forbiddenRequests: audit.forbiddenRequests,
    runtimeErrors,
    failures,
  };
  await context.close();
  return result;
}

async function runViewport(browser, viewport, fixture) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    hasTouch: viewport.width < 640,
    isMobile: viewport.width < 640,
    reducedMotion: "no-preference",
  });
  const page = await context.newPage();
  const failures = [];
  const mutations = [];
  const runtimeErrors = [];
  const apiAudit = createSearchDirectoryAudit();
  page.on("request", (request) => {
    const requestUrl = new URL(request.url());
    const isNextDiagnostic = requestUrl.pathname.startsWith("/__nextjs_");
    if (request.method() !== "GET" && !isNextDiagnostic) {
      mutations.push(`${request.method()} ${request.url()}`);
    }
  });
  page.on("console", (message) => {
    if (message.type() === "error") runtimeErrors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => runtimeErrors.push(`page: ${error.message}`));
  await installSearchDirectoryFixtureRoutes(page, fixture, apiAudit);

  const url = new URL("/dashboard/search", baseUrl);
  url.searchParams.set("q", SEARCH_DIRECTORY_QUERY);
  url.searchParams.set("tab", "episodes");
  await page.goto(url.toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
  await page.locator(".global-search-skeleton-grid").waitFor({ state: "visible", timeout: 10_000 });
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
  });
  await page.waitForTimeout(80);
  const loading = await readLoading(page);
  await page.screenshot({ path: join(outputDir, `${viewport.name}-loading.png`), fullPage: false });
  if (loading.buttonBusy !== "true" || loading.buttonDisabled !== false) {
    addFailure(failures, `${viewport.name}: Search button loading contract is busy=${loading.buttonBusy}, disabled=${loading.buttonDisabled}`);
  }
  if (!loading.searchIcon.includes("search")) addFailure(failures, `${viewport.name}: Search icon was replaced during loading`);
  if (!/节目|Episodes/.test(loading.heading)) addFailure(failures, `${viewport.name}: loading heading is ${loading.heading}`);
  if (loading.blockCount !== 2 || loading.columns !== viewport.columns) {
    addFailure(failures, `${viewport.name}: loading skeleton is ${loading.blockCount} blocks in ${loading.columns} columns`);
  }
  if (Math.abs(loading.height - viewport.skeletonHeight) > 0.75) {
    addFailure(failures, `${viewport.name}: loading skeleton height is ${loading.height}px`);
  }
  if (loading.animationName !== "global-search-pulse" || loading.animationDuration !== "2s") {
    addFailure(failures, `${viewport.name}: loading animation is ${loading.animationName} ${loading.animationDuration}`);
  }
  await settle(page);
  const initial = await readPage(page);

  if (initial.viewport.innerWidth !== viewport.width || initial.viewport.innerHeight !== viewport.height) {
    addFailure(failures, `${viewport.name}: viewport is ${initial.viewport.innerWidth}×${initial.viewport.innerHeight}`);
  }
  if (initial.viewport.scrollWidth !== initial.viewport.clientWidth) {
    addFailure(failures, `${viewport.name}: horizontal overflow ${initial.viewport.scrollWidth - initial.viewport.clientWidth}px`);
  }
  if (initial.tabs !== 2) addFailure(failures, `${viewport.name}: expected 2 result tabs, got ${initial.tabs}`);
  if (!/^\d+ /.test(initial.heading)) addFailure(failures, `${viewport.name}: result heading is ${initial.heading}`);
  if (initial.cardCount !== 10) addFailure(failures, `${viewport.name}: first page has ${initial.cardCount} cards`);
  if (initial.gridColumns !== viewport.columns) addFailure(failures, `${viewport.name}: grid has ${initial.gridColumns} columns`);
  if (Math.abs((initial.cardRect?.height || 0) - viewport.cardHeight) > 0.75) {
    addFailure(failures, `${viewport.name}: card height is ${initial.cardRect?.height}px`);
  }
  if (initial.coverTag !== "SPAN" || initial.podcastTag !== "SPAN") {
    addFailure(failures, `${viewport.name}: cover/podcast identity gained an extra navigation target`);
  }
  if (initial.anchors.length !== 2 || initial.anchors.some((anchor) => !anchor.href.includes("/dashboard/catalog/open?"))) {
    addFailure(failures, `${viewport.name}: directory card title/open links do not share the catalog-open target`);
  }
  if (!initial.selectableDescription) addFailure(failures, `${viewport.name}: description text is not selectable`);
  if (initial.pageOptions !== 10) addFailure(failures, `${viewport.name}: expected 10 pages, got ${initial.pageOptions}`);

  const firstTitle = await page.locator(".global-episode-results > article h2").first().textContent();
  await page.getByRole("button", { name: /下一页|Next page/ }).click();
  const secondTitle = await page.locator(".global-episode-results > article h2").first().textContent();
  if (firstTitle === secondTitle) addFailure(failures, `${viewport.name}: pagination did not change results`);

  await page.screenshot({ path: join(outputDir, `${viewport.name}.png`), fullPage: false });
  if (mutations.length) addFailure(failures, `${viewport.name}: read-only search emitted mutations: ${mutations.join(", ")}`);
  if (apiAudit.forbiddenRequests.length) addFailure(failures, `${viewport.name}: unexpected API requests: ${JSON.stringify(apiAudit.forbiddenRequests)}`);
  if (runtimeErrors.length) addFailure(failures, `${viewport.name}: runtime errors: ${runtimeErrors.join(" | ")}`);
  const opens = [];
  for (const kind of ["episode", "podcast"]) {
    opens.push(await runCatalogOpenScenario(browser, viewport, fixture, kind));
  }
  failures.push(...opens.flatMap((result) => result.failures));
  await context.close();
  return {
    viewport: viewport.name,
    loading,
    initial,
    firstTitle,
    secondTitle,
    mutations,
    apiAudit,
    opens,
    runtimeErrors,
    failures,
  };
}

mkdirSync(outputDir, { recursive: true });
const fixture = createSearchDirectoryFixture();
const podcastFixture = createSearchDirectoryFixture({ includeLocalPodcast: true });
if (!Array.isArray(fixture.directory.episodes) || fixture.directory.episodes.length !== 100) {
  throw new Error(`Apple directory fixture has ${fixture.directory.episodes?.length || 0} episodes, expected 100`);
}

const browser = await chromium.launch({
  channel: process.env.UI_LAB_BROWSER_CHANNEL || "chrome",
  headless: true,
});
const scenarios = [];
try {
  for (const viewport of viewports) {
    scenarios.push(await runViewport(browser, viewport, fixture));
    scenarios.push(await runPodcastResultsScenario(browser, viewport, podcastFixture, true));
  }
  scenarios.push(await runPodcastResultsScenario(browser, viewports.at(-1), fixture, false));
} finally {
  await browser.close();
}

const failures = scenarios.flatMap((scenario) => scenario.failures);
const report = {
  generated_at: new Date().toISOString(),
  base_url: baseUrl,
  provider: "apple",
  provider_mode: "metadata-only",
  directory_episode_count: fixture.directory.episodes.length,
  passed: failures.length === 0,
  failures,
  scenarios,
};
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ outputDir, passed: report.passed, scenarios: scenarios.length, failures }, null, 2));
if (!report.passed) process.exitCode = 1;
