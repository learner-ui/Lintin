#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const labRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const outputDir = join(labRoot, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-library-controls-destinations-matrix`);
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";

const viewports = [
  { name: "phone-320", width: 320, height: 720 },
  { name: "phone-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 900 },
  { name: "desktop-1024", width: 1024, height: 900 },
  { name: "desktop-1440", width: 1440, height: 900 },
];

const episodeFixture = [{
  id: 99101,
  podcast_id: 9001,
  title: "Ready geometry episode",
  podcast_title: "Geometry podcast",
  description: "Local geometry fixture",
  published_at: "2026-08-20T00:00:00Z",
  duration_seconds: 1200,
  transcript_status: "succeeded",
  audio_status: "succeeded",
  starred: 0,
  completed: 0,
  queued: 0,
  play_position_seconds: 0,
}];

const podcastFixture = [
  { id: 99201, title: "Follow first", author: "Local", description: "Fixture A", image_url: null, episode_count: 2, following: 1, starred: 0, resolved_at: "2026-08-20T00:00:00Z", latest_published_at: "2026-08-01T00:00:00Z" },
  { id: 99202, title: "Update first", author: "Local", description: "Fixture B", image_url: null, episode_count: 2, following: 1, starred: 0, resolved_at: "2026-08-01T00:00:00Z", latest_published_at: "2026-08-20T00:00:00Z" },
];

function fail(failures, condition, message) {
  if (!condition) failures.push(message);
}

function closeEnough(actual, expected, tolerance = 1) {
  return Math.abs(actual - expected) <= tolerance;
}

function auditRequests(page) {
  const requests = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    const sensitive = /\/api\/(?:uploads|podcasts\/import|asr|ai)(?:\/|$)|\/api\/episodes\/[^/]+\/(?:audio|process)|\/api\/clips\/[^/]+\/audio/.test(url.pathname);
    if (request.method() !== "GET" || sensitive) requests.push(`${request.method()} ${url.pathname}`);
  });
  return requests;
}

async function settle(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await page.waitForTimeout(180);
}

async function installFixtures(page) {
  await page.route("**/api/episodes?**", async (route) => {
    const url = new URL(route.request().url());
    // Keep the global player idle during a Library controls run. Returning a
    // history fixture would restore playback and issue an unrelated audio GET.
    if (url.searchParams.get("state") === "history") {
      await route.fulfill({ json: [] });
      return;
    }
    await route.fulfill({ json: episodeFixture });
  });
  await page.route("**/api/podcasts", async (route) => route.fulfill({ json: podcastFixture }));
  await page.route("**/api/podcasts/refresh", async (route) => route.fulfill({ json: { job_id: "ui-refresh", status: "PENDING" } }));
  let refreshPolls = 0;
  await page.route("**/api/jobs/ui-refresh", async (route) => {
    refreshPolls += 1;
    await route.fulfill({ json: { job_id: "ui-refresh", status: refreshPolls > 1 ? "SUCCEEDED" : "RUNNING" } });
  });
}

async function pageState(page) {
  return page.evaluate(() => ({
    innerWidth,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    visualWidth: visualViewport?.width ?? innerWidth,
    visualOffsetLeft: visualViewport?.offsetLeft ?? 0,
  }));
}

async function libraryNavigationState(page) {
  return page.evaluate(() => {
    const rect = (element) => {
      const value = element?.getBoundingClientRect();
      return value ? { x: value.x, y: value.y, width: value.width, height: value.height } : null;
    };
    return [...document.querySelectorAll(".library-tabs a")].map((link) => ({
      active: link.classList.contains("active"),
      rect: rect(link),
      icon: rect(link.querySelector("svg")),
      fontSize: getComputedStyle(link).fontSize,
      lineHeight: getComputedStyle(link).lineHeight,
      fontWeight: getComputedStyle(link).fontWeight,
    }));
  });
}

function checkViewport(state, failures, label) {
  fail(failures, state.scrollWidth === state.clientWidth, `${label}: document has horizontal overflow`);
  fail(failures, closeEnough(state.visualWidth, state.clientWidth), `${label}: visual viewport width diverges from client width`);
  fail(failures, closeEnough(state.visualOffsetLeft, 0), `${label}: visual viewport has a horizontal offset`);
}

function checkLibraryNavigation(items, viewport, failures) {
  fail(failures, items.length === 4, `${viewport.name}: expected four Library navigation items`);
  const active = items.find((item) => item.active);
  const inactive = items.find((item) => !item.active);
  fail(failures, closeEnough(active?.rect?.height ?? 0, 32), `${viewport.name}: active Library item is not 32px high`);
  fail(failures, closeEnough(inactive?.rect?.height ?? 0, 28), `${viewport.name}: inactive Library item is not 28px high`);
  fail(failures, active?.fontWeight === "400", `${viewport.name}: active Library label is not regular weight`);
  if (viewport.width < 640) {
    fail(failures, items.every((item) => (item.icon?.width ?? 0) === 0), `${viewport.name}: Library icons should be hidden below 640px`);
  } else {
    fail(failures, closeEnough(active?.icon?.width ?? 0, 24), `${viewport.name}: active Library icon is not 24px`);
    fail(failures, closeEnough(inactive?.icon?.width ?? 0, 16), `${viewport.name}: inactive Library icon is not 16px`);
  }
}

async function checkEpisodeFilter(page, viewport, failures, states) {
  await page.goto(`${baseUrl}/dashboard/episodes`);
  await settle(page);
  const trigger = page.getByRole("combobox", { name: /筛选|Filter/ });
  await trigger.waitFor({ state: "visible" });
  states.episodes = await pageState(page);
  checkViewport(states.episodes, failures, `${viewport.name}/episodes`);
  checkLibraryNavigation(await libraryNavigationState(page), viewport, failures);
  const triggerBox = await trigger.boundingBox();
  const expectedWidth = viewport.width <= 639 ? 128 : 160;
  fail(failures, closeEnough(triggerBox?.width ?? 0, expectedWidth), `${viewport.name}: Filter width expected ${expectedWidth}, got ${triggerBox?.width}`);
  fail(failures, (await page.locator(".episode-filter-row select").count()) === 0, `${viewport.name}: Episodes still uses a native select`);
  fail(failures, (await page.locator('a[href="/dashboard/episodes/upload"]').count()) === 1, `${viewport.name}: canonical Upload link is missing`);
  fail(failures, (await page.locator('a[href="/dashboard/new"]').count()) >= 1, `${viewport.name}: Find more link is missing`);

  // Give the fixture enough scroll range to exercise the real sticky boundary.
  await page.evaluate(() => {
    const spacer = document.createElement("div");
    spacer.dataset.uiLabScrollSpacer = "true";
    spacer.style.height = "1400px";
    document.body.append(spacer);
  });
  await page.evaluate(() => window.scrollTo({ top: 140, behavior: "instant" }));
  await page.waitForFunction(() => window.scrollY >= 100);
  const scrollLayer = await page.evaluate(() => {
    const toolbar = document.querySelector(".library-scroll-toolbar");
    const filter = document.querySelector(".library-select-trigger");
    if (!toolbar || !filter) return null;
    const toolbarRect = toolbar.getBoundingClientRect();
    const filterRect = filter.getBoundingClientRect();
    const overlapTop = Math.max(toolbarRect.top, filterRect.top);
    const overlapBottom = Math.min(toolbarRect.bottom, filterRect.bottom);
    const overlap = overlapBottom > overlapTop;
    const pointX = filterRect.left + Math.min(filterRect.width / 2, 8);
    const pointY = overlap ? overlapTop + (overlapBottom - overlapTop) / 2 : toolbarRect.top + toolbarRect.height / 2;
    const stack = document.elementsFromPoint(pointX, pointY)
      .map((element) => typeof element.className === "string" ? element.className : element.className?.baseVal || "")
      .filter(Boolean);
    return {
      toolbar: { top: toolbarRect.top, bottom: toolbarRect.bottom },
      filter: { top: filterRect.top, bottom: filterRect.bottom },
      overlap,
      stack,
      filterZIndex: getComputedStyle(filter.parentElement).zIndex,
    };
  });
  fail(failures, Boolean(scrollLayer), `${viewport.name}: sticky/filter scroll probe did not resolve`);
  if (scrollLayer) {
    fail(failures, scrollLayer.filterZIndex === "auto", `${viewport.name}: closed Filter root still creates a high stacking context (${scrollLayer.filterZIndex})`);
    fail(failures, !scrollLayer.overlap || !scrollLayer.stack[0]?.includes("library-select-trigger"), `${viewport.name}: closed Filter trigger paints above the sticky toolbar during scroll`);
  }
  await page.evaluate(() => document.querySelector("[data-ui-lab-scroll-spacer]")?.remove());
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.waitForFunction(() => window.scrollY === 0);

  const refresh = page.getByRole("button", { name: /刷新当前节目列表|Refresh current episode list/ });
  await refresh.click();
  await page.waitForTimeout(80);
  fail(failures, await refresh.isDisabled(), `${viewport.name}: Refresh is not disabled while its metadata job is active`);
  const refreshIcon = refresh.locator("svg");
  fail(failures, (await refreshIcon.getAttribute("class"))?.includes("is-spinning"), `${viewport.name}: Refresh loading icon is missing its spinning state`);
  const animationName = await refreshIcon.evaluate((element) => getComputedStyle(element).animationName);
  fail(failures, viewport.width === 390 ? animationName === "none" : animationName === "library-refresh-spin", `${viewport.name}: Refresh motion state is wrong (${animationName})`);
  await refresh.evaluate((element) => element.click());
  await page.waitForFunction(() => !document.querySelector(".library-refresh")?.hasAttribute("disabled"), undefined, { timeout: 2_500 });
  fail(failures, !((await refreshIcon.getAttribute("class")) || "").includes("is-spinning"), `${viewport.name}: Refresh loading state did not clear`);

  await trigger.press("ArrowDown");
  const listbox = page.getByRole("listbox", { name: /筛选|Filter/ });
  await listbox.waitFor({ state: "visible" });
  await page.waitForTimeout(170);
  const optionTexts = await listbox.getByRole("option").allTextContents();
  fail(failures, optionTexts.join("|").match(/^(全部|All)\|(就绪|Ready)$/), `${viewport.name}: Filter options are not exactly All/Ready`);
  const listBox = await listbox.boundingBox();
  fail(failures, listBox && listBox.x >= 0 && listBox.x + listBox.width <= states.episodes.visualWidth + .5, `${viewport.name}: Filter listbox escapes visual viewport`);
  fail(failures, listBox && listBox.y >= 0 && listBox.y + listBox.height <= viewport.height + .5, `${viewport.name}: Filter listbox escapes viewport height`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(170);
  fail(failures, (await page.getByRole("listbox").count()) === 0, `${viewport.name}: Filter did not unmount after Escape`);
  fail(failures, await trigger.evaluate((element) => document.activeElement === element), `${viewport.name}: Filter focus did not return after Escape`);

  await trigger.click();
  await page.getByRole("option", { name: /就绪|Ready/ }).click();
  fail(failures, /就绪|Ready/.test(await trigger.textContent()), `${viewport.name}: Ready selection did not commit`);
  await page.screenshot({ path: join(outputDir, `${viewport.name}-episodes-ready.png`), fullPage: false });
}

async function checkPodcastSort(page, viewport, failures, states) {
  await page.goto(`${baseUrl}/dashboard/podcasts`);
  await settle(page);
  const trigger = page.getByRole("combobox", { name: /排序|Sort/ });
  await trigger.waitFor({ state: "visible" });
  states.podcasts = await pageState(page);
  checkViewport(states.podcasts, failures, `${viewport.name}/podcasts`);
  const triggerBox = await trigger.boundingBox();
  fail(failures, closeEnough(triggerBox?.width ?? 0, 128), `${viewport.name}: Sort is not 128px wide`);
  fail(failures, (await page.locator(".podcast-search-row select").count()) === 0, `${viewport.name}: Podcasts still uses a native select`);
  const firstBefore = await page.locator(".library-podcast-copy h3").first().textContent();
  fail(failures, firstBefore === "Update first", `${viewport.name}: Update sort does not use latest_published_at`);
  await trigger.click();
  await page.waitForTimeout(170);
  const options = await page.getByRole("listbox", { name: /排序|Sort/ }).getByRole("option").allTextContents();
  fail(failures, options.join("|").match(/^(关注|Follow)\|(更新|Update)$/), `${viewport.name}: Sort options are not exactly Follow/Update`);
  await page.getByRole("option", { name: /关注|Follow/ }).click();
  const firstAfter = await page.locator(".library-podcast-copy h3").first().textContent();
  fail(failures, firstAfter === "Follow first", `${viewport.name}: Follow sort does not use resolved_at`);
  await page.screenshot({ path: join(outputDir, `${viewport.name}-podcasts-follow.png`), fullPage: false });
}

async function checkFindMore(page, viewport, failures, states) {
  await page.goto(`${baseUrl}/dashboard/new`);
  await settle(page);
  states.findMore = await pageState(page);
  checkViewport(states.findMore, failures, `${viewport.name}/find-more`);
  const form = page.locator(".add-content-workbench.is-page .add-content-form");
  const formBox = await form.boundingBox();
  const availableWidth = viewport.width >= 1024 ? viewport.width - 224 : viewport.width >= 768 ? viewport.width - 48 : viewport.width - 32;
  const expectedWidth = Math.min(768, availableWidth);
  fail(failures, closeEnough(formBox?.width ?? 0, expectedWidth), `${viewport.name}: Find more panel width expected ${expectedWidth}, got ${formBox?.width}`);
  const expectedHeight = viewport.width <= 600 ? 142 : 155;
  fail(failures, closeEnough(formBox?.height ?? 0, expectedHeight), `${viewport.name}: Find more panel is not ${expectedHeight}px high`);
  fail(failures, (await page.locator(".add-content-workbench.is-page select").count()) === 0, `${viewport.name}: Find more exposes a native select`);
  fail(failures, (await page.locator(".topbar-back").count()) === 1, `${viewport.name}: Find more is missing shared Back`);
  fail(failures, (await page.locator('a.home-search-upload[href="/dashboard/episodes/upload"]').count()) === 1, `${viewport.name}: Find more Upload target is wrong`);
  fail(failures, (await page.locator(".home-search-import svg.lucide-link").count()) === 1, `${viewport.name}: Find more Import icon is not Lucide Link`);
  await page.locator(".home-search-import").click();
  await page.waitForTimeout(200);
  fail(failures, /通过 URL 导入|Import via URL/.test(await page.locator(".add-page-workbench-title").textContent()), `${viewport.name}: Import title did not animate/update`);
  fail(failures, /通过 URL 导入|Import via URL/.test(await page.locator(".add-content-input-row input").getAttribute("placeholder")), `${viewport.name}: Import placeholder is wrong`);
  fail(failures, (await page.locator(".page-supported-trigger").count()) === 1, `${viewport.name}: Supported Import Sources is missing`);
  fail(failures, (await page.locator(".page-supported-trigger").count()) === 1, `${viewport.name}: page source trigger contract is missing`);
  await page.screenshot({ path: join(outputDir, `${viewport.name}-find-more-import.png`), fullPage: false });
}

async function checkUpload(page, viewport, failures, states) {
  await page.goto(`${baseUrl}/dashboard/episodes/upload`);
  await settle(page);
  states.upload = await pageState(page);
  checkViewport(states.upload, failures, `${viewport.name}/upload`);
  const main = page.locator(".upload-page");
  const mainBox = await main.boundingBox();
  const expectedWidth = Math.min(672, viewport.width - (viewport.width <= 600 ? 32 : 48));
  fail(failures, closeEnough(mainBox?.width ?? 0, expectedWidth), `${viewport.name}: Upload width expected ${expectedWidth}, got ${mainBox?.width}`);
  fail(failures, (await page.locator(".topbar-back").count()) === 1, `${viewport.name}: Upload is missing shared Back`);
  fail(failures, (await page.locator('.upload-view-all[href="/dashboard/episodes"]').count()) === 1, `${viewport.name}: View All Uploads return link is wrong`);
  fail(failures, closeEnough((await page.locator(".audio-drop-zone").boundingBox())?.height ?? 0, viewport.width <= 600 ? 180 : 160), `${viewport.name}: Upload dropzone height is wrong`);
  fail(failures, closeEnough((await page.locator(".upload-field > input[required]").boundingBox())?.height ?? 0, 40), `${viewport.name}: Upload Title input is not 40px`);
  fail(failures, closeEnough((await page.locator(".upload-field > textarea").boundingBox())?.height ?? 0, 98), `${viewport.name}: Upload Description is not 98px`);
  fail(failures, (await page.locator(".upload-field-help").count()) === 3, `${viewport.name}: Upload is missing Description/Keywords/Speakers helpers`);
  fail(failures, (await page.getByPlaceholder(/关键词|keywords separated by commas/i).count()) === 1, `${viewport.name}: Upload Keywords input is missing`);
  fail(failures, (await page.getByPlaceholder(/说话人|speaker names separated by commas/i).count()) === 1, `${viewport.name}: Upload Speakers input is missing`);
  fail(failures, (await page.locator(".upload-save svg").count()) === 1, `${viewport.name}: Upload Save icon is missing`);
  fail(failures, (await page.locator(".upload-guidelines li").count()) === 6, `${viewport.name}: Upload Guidelines do not preserve the six-row rhythm`);
  fail(failures, (await page.locator(".eyebrow,.upload-step,.audio-upload-card").count()) === 0, `${viewport.name}: legacy Upload hero/card chrome remains`);
  fail(failures, await page.locator(".upload-save").isDisabled(), `${viewport.name}: empty Upload Save should be disabled`);
  await page.screenshot({ path: join(outputDir, `${viewport.name}-upload-empty.png`), fullPage: false });
}

async function runViewport(browser, viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    hasTouch: viewport.width <= 768,
    isMobile: viewport.width <= 768,
    reducedMotion: viewport.width === 390 ? "reduce" : "no-preference",
  });
  const page = await context.newPage();
  const requests = auditRequests(page);
  const failures = [];
  const states = {};
  await installFixtures(page);
  try {
    await checkEpisodeFilter(page, viewport, failures, states);
    await checkPodcastSort(page, viewport, failures, states);
    await checkFindMore(page, viewport, failures, states);
    await checkUpload(page, viewport, failures, states);
    const refreshRequests = requests.filter((request) => request === "POST /api/podcasts/refresh");
    const unexpectedRequests = requests.filter((request) => request !== "POST /api/podcasts/refresh");
    fail(failures, refreshRequests.length === 1, `${viewport.name}: Refresh should submit exactly once, got ${refreshRequests.length}`);
    fail(failures, unexpectedRequests.length === 0, `${viewport.name}: unexpected requests: ${unexpectedRequests.join(", ")}`);
    return { viewport, passed: failures.length === 0, failures, requests, unexpectedRequests, states };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.env.UI_LAB_BROWSER_CHANNEL || "chrome" });
const results = [];
try {
  for (const viewport of viewports) results.push(await runViewport(browser, viewport));
} finally {
  await browser.close();
}

const report = {
  generatedAt: new Date().toISOString(),
  baseUrl,
  passed: results.every((result) => result.passed),
  results,
};
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
writeFileSync(join(outputDir, "summary.md"), [
  "# Library controls and destinations matrix",
  "",
  `- Result: ${report.passed ? "PASS" : "FAIL"}`,
  `- Viewports: ${results.length}`,
  `- Failures: ${results.reduce((count, result) => count + result.failures.length, 0)}`,
  `- Unexpected requests: ${results.reduce((count, result) => count + result.unexpectedRequests.length, 0)}`,
  "",
  ...results.map((result) => `- ${result.viewport.name}: ${result.passed ? "PASS" : `FAIL — ${result.failures.join("; ")}`}`),
  "",
].join("\n"));

console.log(JSON.stringify({ outputDir, passed: report.passed, failures: results.flatMap((result) => result.failures) }, null, 2));
if (!report.passed) process.exitCode = 1;
