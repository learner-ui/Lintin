#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const labRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const outputDir = join(labRoot, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-library-partitions-matrix`);
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const viewports = [
  { name: "phone-320", width: 320, height: 720 },
  { name: "phone-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 900 },
  { name: "desktop-1024", width: 1024, height: 900 },
  { name: "desktop-1440", width: 1440, height: 900 },
];

const episodeFixture = [
  { id: 98001, podcast_id: 99, title: "Inbox episode", podcast_title: "Following source", description: "A new followed episode", transcript_status: "succeeded", workspace_ready: false, audio_status: "succeeded", import_source_type: null, starred: 0, completed: 0, is_read: 0, play_position_seconds: 0, last_played_at: null, processed_at: null, in_inbox: 1, in_updates: 1 },
  { id: 98002, podcast_id: 98, title: "Imported URL episode", podcast_title: "Import source", description: "Imported through RSS URL", transcript_status: "succeeded", workspace_ready: true, audio_status: "succeeded", import_source_type: "rss", import_request_url: "https://example.com/feed.xml", imported_at: "2026-08-20T00:00:00Z", starred: 0, completed: 0, is_read: 0, play_position_seconds: 0, last_played_at: null, processed_at: null, in_inbox: 0, in_updates: 0 },
  { id: 98003, podcast_id: 98, title: "Local upload episode", podcast_title: "Upload source", description: "Uploaded from disk", transcript_status: "succeeded", workspace_ready: true, audio_status: "succeeded", import_source_type: "local_upload", imported_at: "2026-08-21T00:00:00Z", starred: 1, completed: 1, is_read: 0, play_position_seconds: 30, last_played_at: "2026-08-21T00:00:00Z", processed_at: "2026-08-21T00:00:00Z", in_inbox: 0, in_updates: 0 },
  { id: 98004, podcast_id: 99, title: "Starred episode", podcast_title: "State source", description: "Only starred", transcript_status: "succeeded", workspace_ready: true, audio_status: "succeeded", import_source_type: null, starred: 1, completed: 0, is_read: 0, play_position_seconds: 0, last_played_at: null, processed_at: null, in_inbox: 0, in_updates: 1 },
  { id: 98005, podcast_id: 99, title: "Completed episode", podcast_title: "State source", description: "Only completed", transcript_status: "succeeded", workspace_ready: true, audio_status: "succeeded", import_source_type: null, starred: 0, completed: 1, is_read: 1, play_position_seconds: 0, last_played_at: null, processed_at: null, in_inbox: 0, in_updates: 1 },
  { id: 98006, podcast_id: 99, title: "History episode", podcast_title: "State source", description: "Only played", transcript_status: "succeeded", workspace_ready: true, audio_status: "succeeded", import_source_type: null, starred: 0, completed: 0, is_read: 0, play_position_seconds: 0, last_played_at: "2026-08-22T00:00:00Z", processed_at: null, in_inbox: 0, in_updates: 1 },
  { id: 98007, podcast_id: 99, title: "User processed episode", podcast_title: "State source", description: "Explicit processing request", transcript_status: "succeeded", workspace_ready: true, audio_status: "succeeded", import_source_type: null, starred: 0, completed: 0, is_read: 0, play_position_seconds: 0, last_played_at: null, processed_at: "2026-08-23T00:00:00Z", in_inbox: 0, in_updates: 1 },
];
const podcastFixture = [
  { id: 98101, title: "Following podcast", author: "Local", description: "Following only", following: 1, starred: 0, resolved_at: "2026-08-20T00:00:00Z", latest_published_at: "2026-08-18T00:00:00Z", episode_count: 2 },
  { id: 98102, title: "Starred followed podcast", author: "Local", description: "Following and starred", following: 1, starred: 1, resolved_at: "2026-08-19T00:00:00Z", latest_published_at: "2026-08-19T00:00:00Z", episode_count: 2 },
  { id: 98103, title: "Unfollowed starred podcast", author: "Local", description: "Starred without following", following: 0, starred: 1, resolved_at: "2026-08-18T00:00:00Z", latest_published_at: "2026-08-20T00:00:00Z", episode_count: 2 },
];
const clipFixture = [
  { id: "98201", episode_id: 98001, title: "Alpha clip", start_seconds: 10, end_seconds: 20, episode_title: "Imported URL episode", podcast_title: "Import source" },
  { id: "98202", episode_id: 98002, title: "Beta clip", start_seconds: 30, end_seconds: 45, episode_title: "Local upload episode", podcast_title: "Upload source" },
];
const listFixture = [
  { id: 98301, name: "Episode collection", description: "Episodes only", episode_count: 2, podcast_count: 0, episodes: [{ id: 98001, title: "Imported URL episode" }] },
  { id: 98302, name: "Podcast collection", description: "Podcast membership", episode_count: 0, podcast_count: 1, episodes: [] },
];

function fail(failures, condition, message) {
  if (!condition) failures.push(message);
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

function auditRequests(page) {
  const requests = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() !== "GET" || /\/api\/(?:asr|ai|uploads|podcasts\/import)|\/api\/episodes\/[^/]+\/(?:audio|process)|\/api\/clips\/[^/]+\/audio/.test(pathname)) {
      requests.push(`${request.method()} ${pathname}`);
    }
  });
  return requests;
}

async function installFixtures(page) {
  const episodesState = episodeFixture.map((episode) => ({ ...episode }));
  let dismissCalls = 0;
  await page.route("**/api/episodes/inbox/dismiss", async (route) => {
    if (route.request().method() !== "POST") return route.fulfill({ status: 405 });
    const dismissed = episodesState.filter((episode) => episode.in_inbox).length;
    for (const episode of episodesState) episode.in_inbox = 0;
    dismissCalls += 1;
    await route.fulfill({ json: { dismissed } });
  });
  await page.route("**/api/episodes?**", async (route) => {
    const requestUrl = new URL(route.request().url());
    const state = requestUrl.searchParams.get("state");
    const playerHistoryRequest = state === "history" && requestUrl.searchParams.get("limit") === "1";
    const query = requestUrl.searchParams.get("query")?.trim().toLocaleLowerCase() || "";
    const partition = playerHistoryRequest
      ? []
      : state === "inbox"
      ? episodesState.filter((episode) => episode.in_inbox)
      : state === "updates"
        ? episodesState.filter((episode) => episode.in_updates)
        : state === "starred"
          ? episodesState.filter((episode) => episode.starred && episode.import_source_type !== "local_upload")
        : state === "read"
          ? episodesState.filter((episode) => episode.is_read && episode.import_source_type !== "local_upload")
        : state === "process"
          ? episodesState.filter((episode) => episode.processed_at && episode.import_source_type !== "local_upload")
        : state === "history"
          ? episodesState.filter((episode) => episode.last_played_at && episode.import_source_type !== "local_upload")
        : state === "imports"
          ? episodesState.filter((episode) => episode.import_source_type !== "local_upload" && episode.import_request_url)
        : state === "uploads"
          ? episodesState.filter((episode) => episode.import_source_type === "local_upload")
        : episodesState;
    const episodes = query
      ? partition.filter((episode) => episode.title.toLocaleLowerCase().includes(query))
      : partition;
    await route.fulfill({ json: episodes });
  });
  await page.route("**/api/podcasts", async (route) => route.fulfill({ json: podcastFixture }));
  await page.route("**/api/clips", async (route) => route.fulfill({ json: clipFixture }));
  await page.route("**/api/lists", async (route) => route.fulfill({ json: listFixture }));
  return { get dismissCalls() { return dismissCalls; } };
}

async function frameState(page) {
  return page.evaluate(() => ({
    innerWidth,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    visualWidth: visualViewport?.width ?? innerWidth,
    activePrimary: document.querySelector(".library-tabs a.active")?.textContent?.trim() ?? "",
  }));
}

async function visibleEpisodeTitles(page) {
  return page.locator(".library-episode-main h3").allTextContents();
}

async function selectTab(page, name) {
  await page.getByRole("tab", { name }).click();
  await page.waitForTimeout(120);
}

async function episodeToolState(page) {
  return page.evaluate(() => {
    const rect = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height, bottom: box.bottom };
    };
    return {
      filters: document.querySelectorAll(".episode-filter-row .library-select").length,
      dismiss: document.querySelectorAll(".episode-dismiss").length,
      searches: document.querySelectorAll(".episode-search-row").length,
      filterRect: rect(".episode-filter-row .library-select"),
      dismissRect: rect(".episode-dismiss"),
      searchRect: rect(".episode-search-row"),
      listRect: rect(".podwise-library-list"),
      statusRect: rect(".library-scroll-toolbar"),
      statusGroups: document.querySelectorAll(".library-status-group").length,
      statusDividers: document.querySelectorAll(".library-status-divider").length,
      statusHelp: document.querySelectorAll(".library-status-help").length,
    };
  });
}

function checkEpisodeToolGeometry(viewport, failures, tools, kind) {
  const expectedX = viewport.width <= 760 ? 16 : viewport.width <= 1023 ? 24 : 200;
  const expectedWidth = viewport.width <= 760 ? viewport.width - 32 : 624;
  const expectedFilterWidth = viewport.width <= 639 ? 128 : 160;
  const activeRect = kind === "search" ? tools.searchRect : tools.filterRect;
  fail(failures, activeRect && Math.abs(activeRect.x - expectedX) <= 1, `${viewport.name}: ${kind} tool x is not aligned to the content column`);
  fail(failures, activeRect && Math.abs(activeRect.height - 40) <= 1, `${viewport.name}: ${kind} tool is not 40px high`);
  fail(failures, kind !== "search" || Math.abs(activeRect.width - expectedWidth) <= 1, `${viewport.name}: Name + Submit width is wrong`);
  fail(failures, kind !== "filter" || Math.abs(activeRect.width - expectedFilterWidth) <= 1, `${viewport.name}: Filter width is wrong`);
  fail(failures, activeRect && tools.listRect && Math.abs(tools.listRect.y - activeRect.bottom - 16) <= 1, `${viewport.name}: list does not begin 16px after the ${kind} tool`);
}

async function checkEpisodes(page, viewport, failures, states, fixtures) {
  await page.goto(`${baseUrl}/dashboard/episodes?view=inbox`);
  await settle(page);
  await page.locator(".library-episode-row").first().waitFor({ state: "visible" });
  states.inbox = { frame: await frameState(page), titles: await visibleEpisodeTitles(page), tools: await episodeToolState(page) };
  fail(failures, /节目|Episodes/.test(states.inbox.frame.activePrimary), `${viewport.name}: Episodes primary navigation is not active`);
  fail(failures, states.inbox.titles.join("|") === "Inbox episode", `${viewport.name}: Inbox membership is wrong: ${states.inbox.titles.join("|")}`);
  fail(failures, states.inbox.tools.filters === 1 && states.inbox.tools.dismiss === 1 && states.inbox.tools.searches === 0, `${viewport.name}: Inbox tools do not match Filter + Dismiss`);
    fail(failures, states.inbox.tools.statusDividers === 2 && states.inbox.tools.statusHelp === 2, `${viewport.name}: grouped status rail or Help control is incomplete`);
  const usesDrawer = viewport.width < 1024;
  const helpTrigger = usesDrawer ? page.locator(".library-status-overflow-mobile") : page.locator(".library-status-help-desktop");
  let sectionDialog = null;
  if (usesDrawer) {
    await helpTrigger.click();
    sectionDialog = page.getByRole("dialog", { name: /节目|Episodes/ });
    await sectionDialog.waitFor({ state: "visible" });
    await sectionDialog.locator(".library-episode-help-more").click();
  } else {
    await helpTrigger.click();
  }
  const helpDialog = page.getByRole("dialog", { name: /帮助|Help|节目分类说明|Episode Sections/ });
  await helpDialog.waitFor({ state: "visible" });
  await page.waitForTimeout(180);
  fail(failures, await helpDialog.locator(".library-episode-help-list article").count() === 8, `${viewport.name}: Help does not explain all eight partitions`);
  await page.screenshot({ path: join(outputDir, `${viewport.name}-episodes-help.png`), fullPage: false });
  await page.keyboard.press("Escape");
  await helpDialog.waitFor({ state: "detached" });
  if (usesDrawer) {
    fail(failures, await sectionDialog.isVisible(), `${viewport.name}: nested Help Escape closed the section drawer too`);
    await sectionDialog.locator(".library-episode-help-close").click();
    await sectionDialog.waitFor({ state: "detached" });
  } else {
    fail(failures, await helpTrigger.evaluate((element) => document.activeElement === element), `${viewport.name}: Help close did not restore trigger focus`);
  }
  checkEpisodeToolGeometry(viewport, failures, states.inbox.tools, "filter");
  fail(failures, states.inbox.tools.dismissRect && Math.abs(states.inbox.tools.dismissRect.width - 110) <= 1, `${viewport.name}: Inbox Dismiss is not 110px wide`);
  await page.locator(".episode-dismiss").click();
  await page.locator(".library-episode-row").first().waitFor({ state: "detached" });
  states.inbox.dismissed = { titles: await visibleEpisodeTitles(page) };
  fail(failures, states.inbox.dismissed.titles.length === 0 && fixtures.dismissCalls === 1, `${viewport.name}: Dismiss did not clear only Inbox`);

  await selectTab(page, /更新|Updates/);
  states.updates = { titles: await visibleEpisodeTitles(page), tools: await episodeToolState(page) };
  fail(failures, states.updates.titles.length === 5 && !states.updates.titles.includes("Imported URL episode") && !states.updates.titles.includes("Local upload episode"), `${viewport.name}: Updates is not limited to followed podcast episodes`);
  fail(failures, states.updates.tools.filters === 1 && states.updates.tools.dismiss === 0 && states.updates.tools.searches === 0, `${viewport.name}: Updates tools are not Filter-only`);
  checkEpisodeToolGeometry(viewport, failures, states.updates.tools, "filter");

  await page.goto(`${baseUrl}/dashboard/episodes?view=imports`);
  await settle(page);
  await page.locator(".library-episode-row").first().waitFor({ state: "visible" });
  states.imports = { titles: await visibleEpisodeTitles(page), url: page.url(), tools: await episodeToolState(page) };
  fail(failures, states.imports.titles.join("|") === "Imported URL episode", `${viewport.name}: Imports leaked another provenance: ${states.imports.titles.join("|")}`);
  fail(failures, new URL(states.imports.url).searchParams.get("view") === "imports", `${viewport.name}: cold Imports deep link was not preserved`);
  fail(failures, states.imports.tools.filters === 0 && states.imports.tools.dismiss === 0 && states.imports.tools.searches === 1, `${viewport.name}: Imports tools are not Name + Submit`);
  checkEpisodeToolGeometry(viewport, failures, states.imports.tools, "search");

  await selectTab(page, /上传|Uploads/);
  states.uploads = { titles: await visibleEpisodeTitles(page), url: page.url(), tools: await episodeToolState(page) };
  fail(failures, states.uploads.titles.join("|") === "Local upload episode", `${viewport.name}: Uploads leaked another provenance: ${states.uploads.titles.join("|")}`);
  fail(failures, new URL(states.uploads.url).searchParams.get("view") === "uploads", `${viewport.name}: Uploads did not update the URL`);
  fail(failures, states.uploads.tools.searches === 1 && states.uploads.tools.filters === 0, `${viewport.name}: Uploads tools are not Name + Submit`);

  const expected = [
    [/收藏|Stars/, "Starred episode"],
    [/已读|Read/, "Completed episode"],
    [/处理|Process/, "User processed episode"],
  ];
  states.stateViews = [];
  for (const [name, title] of expected) {
    await selectTab(page, name);
    await page.locator(".library-episode-row").first().waitFor({ state: "visible" });
    const titles = await visibleEpisodeTitles(page);
    const tools = await episodeToolState(page);
    states.stateViews.push({ name: String(name), titles, tools });
    fail(failures, titles.join("|") === title, `${viewport.name}: ${name} returned ${titles.join("|")}`);
    fail(failures, tools.searches === 1 && tools.filters === 0 && tools.dismiss === 0, `${viewport.name}: ${name} tools are not Name + Submit`);
    const input = page.locator(".episode-search-row input");
    await input.fill("No matching episode");
    fail(failures, (await visibleEpisodeTitles(page)).join("|") === title, `${viewport.name}: ${name} draft search filtered before Submit`);
    await input.press("Enter");
    await page.locator(".library-episode-row").first().waitFor({ state: "detached" });
    fail(failures, (await visibleEpisodeTitles(page)).length === 0, `${viewport.name}: ${name} submitted title search did not filter`);
  }

  await selectTab(page, /播放历史|Play History/);
  states.history = { titles: await visibleEpisodeTitles(page), tools: await episodeToolState(page) };
  fail(failures, states.history.titles.join("|") === "History episode", `${viewport.name}: Play History returned ${states.history.titles.join("|")}`);
  fail(failures, states.history.tools.filters === 0 && states.history.tools.dismiss === 0 && states.history.tools.searches === 0, `${viewport.name}: Play History invented a toolbar`);
  fail(failures, Math.abs(states.history.tools.listRect.y - states.history.tools.statusRect.bottom - 16) <= 1, `${viewport.name}: Play History list does not begin 16px after the status rail`);

  const frame = await frameState(page);
  fail(failures, frame.scrollWidth === frame.clientWidth, `${viewport.name}: Episodes has horizontal document overflow`);
  fail(failures, Math.abs(frame.visualWidth - frame.clientWidth) <= 1, `${viewport.name}: Episodes visual viewport diverges from layout viewport`);
  await page.screenshot({ path: join(outputDir, `${viewport.name}-episodes-imports.png`), fullPage: false });
}

async function checkPodcasts(page, viewport, failures, states) {
  await page.goto(`${baseUrl}/dashboard/podcasts`);
  await settle(page);
  await page.locator(".library-podcast-row").first().waitFor({ state: "visible" });
  const titles = () => page.locator(".library-podcast-main h3").allTextContents();
  states.podcasts = { frame: await frameState(page), following: await titles() };
  fail(failures, /播客|Podcasts/.test(states.podcasts.frame.activePrimary), `${viewport.name}: Podcasts primary navigation is not active`);
  fail(failures, states.podcasts.following.length === 2 && !states.podcasts.following.includes("Unfollowed starred podcast"), `${viewport.name}: Following membership is wrong: ${states.podcasts.following.join("|")}`);

  await selectTab(page, /收藏|Stars/);
  states.podcasts.stars = await titles();
  fail(failures, states.podcasts.stars.length === 2 && !states.podcasts.stars.includes("Following podcast"), `${viewport.name}: Podcast Stars membership is wrong: ${states.podcasts.stars.join("|")}`);
  await selectTab(page, /私密|Private/);
  states.podcasts.private = { titles: await titles(), empty: await page.locator(".library-inline-state strong").textContent() };
  fail(failures, states.podcasts.private.titles.length === 0 && /还没有播客|No podcasts here yet/.test(states.podcasts.private.empty || ""), `${viewport.name}: Private is not an honest empty state`);

  await selectTab(page, /关注|Following/);
  const input = page.locator(".podcast-search-row input");
  await input.fill("No matching podcast");
  states.podcasts.beforeSubmit = await titles();
  fail(failures, states.podcasts.beforeSubmit.length === 2, `${viewport.name}: Podcast draft search filtered before Submit`);
  await input.press("Enter");
  states.podcasts.afterSubmit = await titles();
  fail(failures, states.podcasts.afterSubmit.length === 0, `${viewport.name}: Podcast submitted search did not filter`);
  const frame = await frameState(page);
  fail(failures, frame.scrollWidth === frame.clientWidth && Math.abs(frame.visualWidth - frame.clientWidth) <= 1, `${viewport.name}: Podcasts viewport overflow`);
  await page.screenshot({ path: join(outputDir, `${viewport.name}-podcasts-private.png`), fullPage: false });
}

async function checkClips(page, viewport, failures, states) {
  await page.goto(`${baseUrl}/dashboard/clips`);
  await settle(page);
  await page.locator(".library-clip-row").first().waitFor({ state: "visible" });
  const titles = () => page.locator(".library-clip-copy h2").allTextContents();
  states.clips = { frame: await frameState(page), initial: await titles(), statusRails: await page.locator(".library-status-tabs").count() };
  fail(failures, /片段|Clips/.test(states.clips.frame.activePrimary), `${viewport.name}: Clips primary navigation is not active`);
  fail(failures, states.clips.statusRails === 0, `${viewport.name}: Clips invented a second status rail`);
  const input = page.locator(".clips-library-search input");
  await input.fill("Alpha clip");
  states.clips.beforeSubmit = await titles();
  fail(failures, states.clips.beforeSubmit.length === 2, `${viewport.name}: Clip draft search filtered before Submit`);
  await input.press("Enter");
  states.clips.afterSubmit = await titles();
  fail(failures, states.clips.afterSubmit.join("|") === "Alpha clip", `${viewport.name}: Clip submitted search returned ${states.clips.afterSubmit.join("|")}`);
  const frame = await frameState(page);
  fail(failures, frame.scrollWidth === frame.clientWidth, `${viewport.name}: Clips has horizontal document overflow`);
  await page.screenshot({ path: join(outputDir, `${viewport.name}-clips-search.png`), fullPage: false });
}

async function checkLists(page, viewport, failures, states) {
  await page.goto(`${baseUrl}/dashboard/lists`);
  await settle(page);
  await page.locator(".library-list-row").first().waitFor({ state: "visible" });
  const names = () => page.locator(".library-list-main strong").allTextContents();
  states.lists = { frame: await frameState(page), episodes: await names() };
  fail(failures, /列表|Lists/.test(states.lists.frame.activePrimary), `${viewport.name}: Lists primary navigation is not active`);
  fail(failures, states.lists.episodes.length === 2, `${viewport.name}: Episodes list view lost generic local lists`);
  await selectTab(page, /播客|Podcasts/);
  states.lists.podcasts = await names();
  fail(failures, states.lists.podcasts.join("|") === "Podcast collection", `${viewport.name}: Podcast list membership is wrong: ${states.lists.podcasts.join("|")}`);
  await selectTab(page, /片段|Clips/);
  states.lists.clips = { names: await names(), empty: await page.locator(".lists-reference-empty p").textContent() };
  fail(failures, states.lists.clips.names.length === 0 && /还没有这种类型|No lists of this type yet/.test(states.lists.clips.empty || ""), `${viewport.name}: unsupported Clip lists are not honest`);

  const create = page.locator(".library-create-action");
  await create.click();
  const dialog = page.getByRole("dialog", { name: /新建列表|Create list/ });
  await dialog.waitFor({ state: "visible" });
  fail(failures, await dialog.locator("input").evaluate((element) => document.activeElement === element), `${viewport.name}: Create list did not focus Name`);
  fail(failures, await dialog.getByRole("button", { name: /播客|Podcasts/ }).isDisabled(), `${viewport.name}: unsupported Podcast list creation is enabled`);
  fail(failures, await dialog.getByRole("button", { name: /片段|Clips/ }).isDisabled(), `${viewport.name}: unsupported Clip list creation is enabled`);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.waitForTimeout(40);
  fail(failures, await create.evaluate((element) => document.activeElement === element), `${viewport.name}: Create list cancel did not restore focus`);
  const frame = await frameState(page);
  fail(failures, frame.scrollWidth === frame.clientWidth, `${viewport.name}: Lists has horizontal document overflow`);
  await page.screenshot({ path: join(outputDir, `${viewport.name}-lists-clips-empty.png`), fullPage: false });
}

async function runViewport(browser, viewport) {
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, hasTouch: viewport.width <= 768, isMobile: viewport.width <= 768 });
  const page = await context.newPage();
  const failures = [];
  const states = {};
  const requests = auditRequests(page);
  const fixtures = await installFixtures(page);
  try {
    await checkEpisodes(page, viewport, failures, states, fixtures);
    await checkPodcasts(page, viewport, failures, states);
    await checkClips(page, viewport, failures, states);
    await checkLists(page, viewport, failures, states);
    const unexpectedRequests = requests.filter((request) => request !== "POST /api/episodes/inbox/dismiss");
    fail(failures, requests.filter((request) => request === "POST /api/episodes/inbox/dismiss").length === 1, `${viewport.name}: Inbox Dismiss request count is not exactly one`);
    fail(failures, unexpectedRequests.length === 0, `${viewport.name}: forbidden requests: ${unexpectedRequests.join(", ")}`);
    return { viewport, passed: failures.length === 0, failures, requests, states };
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
const report = { generatedAt: new Date().toISOString(), baseUrl, passed: results.every((result) => result.passed), results };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ outputDir, passed: report.passed, failures: results.flatMap((result) => result.failures) }, null, 2));
if (!report.passed) process.exitCode = 1;
