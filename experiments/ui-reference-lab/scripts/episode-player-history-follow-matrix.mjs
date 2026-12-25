#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const labRoot = resolve(scriptDir, "..");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const browserPath = process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const outputDir = join(labRoot, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-episode-player-history-follow-matrix`);
const viewports = [
  { name: "phone-320", width: 320, height: 700 },
  { name: "phone-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "desktop-1024", width: 1024, height: 768 },
  { name: "desktop-1440", width: 1440, height: 900 },
];

async function fetchHistory() {
  const response = await fetch(new URL("/api/episodes?state=history&sort=newest&limit=1", baseUrl));
  if (!response.ok) throw new Error(`Playback history returned HTTP ${response.status}.`);
  return (await response.json())[0] || null;
}

async function readState(page) {
  return page.evaluate(() => {
    const rect = (element) => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return {
        top: +value.top.toFixed(2),
        right: +value.right.toFixed(2),
        bottom: +value.bottom.toFixed(2),
        left: +value.left.toFixed(2),
        width: +value.width.toFixed(2),
        height: +value.height.toFixed(2),
      };
    };
    const transcript = document.querySelector(".transcript-variant-panel")
      || document.querySelector(".transcript-variant-page");
    const active = transcript?.querySelector("[data-transcript-id].active, [data-transcript-translation-id].active");
    const scrollElement = transcript?.closest(".workspace-pane-scroll")
      || transcript?.closest(".episode-layout.is-split .episode-workspace");
    const scrollTarget = scrollElement || window;
    const player = document.querySelector(".global-player");
    const askButton = document.querySelector(".episode-ask-fab");
    const locator = transcript?.querySelector(".transcript-follow-locator");
    const audio = document.querySelector("audio");
    const activeRect = rect(active);
    const transcriptRect = rect(transcript);
    const scrollRect = rect(scrollElement) || {
      top: 0,
      right: document.documentElement.clientWidth,
      bottom: window.innerHeight,
      left: 0,
      width: document.documentElement.clientWidth,
      height: window.innerHeight,
    };
    const askButtonRect = rect(askButton);
    const visualViewport = window.visualViewport;
    return {
      activeRect,
      activeVisible: Boolean(activeRect && scrollRect
        && activeRect.bottom > scrollRect.top
        && activeRect.top < scrollRect.bottom),
      askButtonHit: Boolean(askButtonRect && document.elementFromPoint(
        askButtonRect.left + askButtonRect.width / 2,
        askButtonRect.top + askButtonRect.height / 2,
      )?.closest(".episode-ask-fab") === askButton),
      askButtonRect,
      currentTime: audio?.currentTime ?? null,
      duration: audio?.duration ?? null,
      horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      locatedCount: transcript?.querySelectorAll(".transcript-visual-block.located").length ?? -1,
      locatedIds: Array.from(transcript?.querySelectorAll(".transcript-visual-block.located") || [])
        .map((element) => element.getAttribute("data-located-sentence-id")),
      locatorCount: transcript?.querySelectorAll(".transcript-follow-locator").length ?? -1,
      locatorRect: rect(locator),
      paused: audio?.paused ?? null,
      playerRect: rect(player),
      readyState: audio?.readyState ?? null,
      readerVariant: transcript?.classList.contains("transcript-variant-panel") ? "panel" : transcript ? "page" : null,
      scrollTop: scrollElement ? scrollElement.scrollTop : window.scrollY,
      scrollRect,
      selectedTab: document.querySelector(".workspace-tabs [aria-selected='true']")?.textContent?.trim() || null,
      toastCount: document.querySelectorAll(".transcript-follow-toast").length,
      transcriptRect,
      visualViewport: visualViewport ? {
        height: visualViewport.height,
        offsetLeft: visualViewport.offsetLeft,
        offsetTop: visualViewport.offsetTop,
        width: visualViewport.width,
      } : {
        height: document.documentElement.clientHeight,
        offsetLeft: 0,
        offsetTop: 0,
        width: document.documentElement.clientWidth,
      },
    };
  });
}

async function userScroll(page, context, viewport, distance = 60) {
  const target = page.locator(".workspace-pane-scroll").first();
  const fallback = page.locator(".transcript-variant-panel").first();
  const box = await target.boundingBox() || await fallback.boundingBox();
  if (!box) throw new Error("Transcript scroll target has no visible bounds.");
  const x = box.x + box.width / 2;
  const y = Math.min(box.y + box.height - 24, box.y + box.height * 0.55);
  if (viewport.width > 768) {
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, distance);
    return;
  }
  const touchDistance = Math.min(distance, 18);
  const cdp = await context.newCDPSession(page);
  const startY = Math.min(box.y + box.height - 24, y + touchDistance / 2);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y: startY, radiusX: 2, radiusY: 2, force: 1, id: 11 }],
  });
  for (let step = 1; step <= 3; step += 1) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x, y: startY - touchDistance * step / 3, radiusX: 2, radiusY: 2, force: 1, id: 11 }],
    });
    await page.waitForTimeout(20);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

function rectFitsViewport(rect, viewport) {
  if (!rect || !viewport) return false;
  return rect.left >= viewport.offsetLeft - 1
    && rect.right <= viewport.offsetLeft + viewport.width + 1
    && rect.top >= viewport.offsetTop - 1
    && rect.bottom <= viewport.offsetTop + viewport.height + 1;
}

function rectsOverlap(first, second) {
  return Boolean(first && second
    && first.left < second.right
    && first.right > second.left
    && first.top < second.bottom
    && first.bottom > second.top);
}

function nearlyEqual(first, second, tolerance = 2) {
  return Number.isFinite(first) && Number.isFinite(second) && Math.abs(first - second) <= tolerance;
}

async function selectTab(page, name) {
  await page.getByRole("tab", { name, exact: true }).click();
  await page.waitForTimeout(180);
}

async function waitForTranscriptScrollSettled(page, timeout = 4_000) {
  const startedAt = Date.now();
  let previous = null;
  let stableSamples = 0;
  while (Date.now() - startedAt < timeout) {
    const current = (await readState(page)).scrollTop;
    stableSamples = previous !== null && Math.abs(current - previous) <= 0.5
      ? stableSamples + 1
      : 0;
    if (stableSamples >= 2) return;
    previous = current;
    await page.waitForTimeout(100);
  }
  throw new Error("transcript scroll did not settle");
}

mkdirSync(outputDir, { recursive: true });
const initialHistory = await fetchHistory();
if (!initialHistory) throw new Error("The follow matrix requires an existing playback-history entry.");
const historyDuration = Number(initialHistory.duration_seconds || 0);
const historyPosition = Number(initialHistory.play_position_seconds || 0);
const locateSeconds = Math.max(1, Math.floor(Math.min(
  Math.max(1, historyDuration - 1),
  historyPosition > 10 ? historyPosition / 2 : Math.max(1, historyDuration / 3),
)));

const browser = await chromium.launch({ headless: true, executablePath: browserPath });
const results = [];
try {
  for (const viewport of viewports) {
    const context = await browser.newContext({
      viewport,
      hasTouch: viewport.width <= 768,
      isMobile: viewport.width <= 768,
      colorScheme: "light",
      reducedMotion: "no-preference",
    });
    const page = await context.newPage();
    const stateMutations = [];
    page.on("request", (request) => {
      if (request.method() === "GET" || !/\/api\/episodes\/\d+\/state(?:\?|$)/.test(request.url())) return;
      stateMutations.push({ method: request.method(), url: request.url(), postData: request.postData() });
    });
    const failures = [];
    const phases = {};
    try {
      await page.goto(`${baseUrl}/dashboard/episodes/${initialHistory.id}?layout=transcript`, {
        waitUntil: "networkidle",
        timeout: 45_000,
      });
      await page.locator(".global-player").waitFor({ state: "visible", timeout: 15_000 });
      await page.locator(".transcript-variant-panel").waitFor({ state: "visible", timeout: 15_000 });
      await page.waitForFunction(() => {
        const audio = document.querySelector("audio");
        return Boolean(audio && audio.readyState >= 1 && Number.isFinite(audio.duration) && audio.duration > 0);
      }, null, { timeout: 15_000 });

      phases.restored = await readState(page);
      phases.restoreMutations = stateMutations.slice();
      if (phases.restoreMutations.length) failures.push(`cold restore issued playback-state mutations: ${JSON.stringify(phases.restoreMutations)}`);
      if (!phases.restored.paused) failures.push("cold restore started playback");
      if (phases.restored.locatorCount !== 0) failures.push(`enabled initial follow rendered ${phases.restored.locatorCount} locators`);
      if (!Number.isFinite(phases.restored.duration) || phases.restored.duration <= 0 || phases.restored.readyState < 1) failures.push(`restored media is not ready: ${JSON.stringify(phases.restored)}`);

      await page.locator(".global-player").getByRole("button", { name: /^(播放|Play)$/ }).click();
      await page.waitForFunction(() => document.querySelector("audio")?.paused === false, null, { timeout: 10_000 });
      await page.waitForTimeout(1800);
      phases.followingPlaying = await readState(page);
      if (phases.followingPlaying.locatorCount !== 0) failures.push("programmatic playback following exposed the locator");
      if (!phases.followingPlaying.activeVisible) failures.push("programmatic playback following did not place the active sentence in view");

      await userScroll(page, context, viewport, 60);
      await page.waitForTimeout(260);
      phases.playingUserScroll = await readState(page);
      if (phases.playingUserScroll.locatorCount !== 1) failures.push("playing user scroll did not expose one locator");
      if (!phases.playingUserScroll.activeVisible) failures.push("the first user scroll moved the active sentence out of view, so the visibility-independent state was not proven");

      await page.locator(".global-player").getByRole("button", { name: /^(暂停|Pause)$/ }).click();
      await page.waitForFunction(() => document.querySelector("audio")?.paused === true, null, { timeout: 10_000 });
      phases.pausedUnfollowed = await readState(page);
      if (phases.pausedUnfollowed.locatorCount !== 1) failures.push("pausing dismissed the unfollowed locator");

      await page.locator(".transcript-follow-locator").click();
      await page.waitForTimeout(400);
      phases.pausedSynced = await readState(page);
      if (!phases.pausedSynced.paused) failures.push("syncing while paused started playback");
      if (phases.pausedSynced.locatorCount !== 0) failures.push("syncing while paused retained the locator");
      if (phases.pausedSynced.toastCount !== 1) failures.push("syncing while paused did not expose the ON notice");

      await userScroll(page, context, viewport, 90);
      await page.waitForTimeout(260);
      phases.pausedUserScroll = await readState(page);
      if (!phases.pausedUserScroll.paused || phases.pausedUserScroll.locatorCount !== 0) failures.push("paused user scroll disabled following");

      await page.locator(".global-player").getByRole("button", { name: /^(播放|Play)$/ }).click();
      await page.waitForFunction(() => document.querySelector("audio")?.paused === false, null, { timeout: 10_000 });
      await page.waitForTimeout(1800);
      phases.resumedFollowing = await readState(page);
      if (phases.resumedFollowing.locatorCount !== 0 || !phases.resumedFollowing.activeVisible) failures.push("resumed playback did not retain following and relocate the active sentence");

      await userScroll(page, context, viewport, 60);
      await page.waitForTimeout(260);
      phases.repeatedPlayingScroll = await readState(page);
      if (phases.repeatedPlayingScroll.locatorCount !== 1) failures.push("repeated playing user scroll did not expose the locator");
      await page.locator(".global-player").getByRole("button", { name: /^(暂停|Pause)$/ }).click();
      await page.waitForFunction(() => document.querySelector("audio")?.paused === true, null, { timeout: 10_000 });
      phases.final = await readState(page);

      if (!rectFitsViewport(phases.final.playerRect, phases.final.visualViewport)) failures.push(`player escaped the visual viewport: ${JSON.stringify(phases.final)}`);
      if (!rectFitsViewport(phases.final.locatorRect, phases.final.visualViewport)) failures.push(`follow locator escaped the visual viewport: ${JSON.stringify(phases.final)}`);
      if (!rectFitsViewport(phases.final.askButtonRect, phases.final.visualViewport) || !phases.final.askButtonHit) failures.push(`episode Ask button is hidden or outside the visual viewport: ${JSON.stringify(phases.final)}`);
      if (viewport.width < 1024 && rectsOverlap(phases.final.playerRect, phases.final.askButtonRect)) failures.push(`compact episode Ask button overlaps the player: ${JSON.stringify(phases.final)}`);
      if (phases.final.horizontalOverflow > 0.5) failures.push(`horizontal overflow is ${phases.final.horizontalOverflow}px`);

      await page.goto(`${baseUrl}/dashboard/episodes/${initialHistory.id}?tab=transcript&locate=${locateSeconds}`, {
        waitUntil: "networkidle",
        timeout: 45_000,
      });
      await page.locator(".transcript-variant-page").waitFor({ state: "visible", timeout: 15_000 });
      await page.locator(".transcript-variant-page .transcript-visual-block.located").waitFor({ state: "visible", timeout: 15_000 });
      phases.pageInitialLocate = await readState(page);
      await page.waitForTimeout(2_100);
      phases.pageUnfollowedBeforeTab = await readState(page);

      await selectTab(page, /^(节目说明|Show notes)$/);
      await selectTab(page, /^(逐字稿|Transcript)$/);
      await page.locator(".transcript-variant-page").waitFor({ state: "visible", timeout: 15_000 });
      phases.pageUnfollowedAfterReturn = await readState(page);
      if (phases.pageUnfollowedAfterReturn.locatorCount !== 1) failures.push("page reader did not preserve disabled Follow across a tab remount");
      if (phases.pageUnfollowedAfterReturn.locatedCount !== 0) failures.push(`page reader replayed consumed Locate while Follow was off: ${JSON.stringify(phases.pageUnfollowedAfterReturn)}`);
      if (!nearlyEqual(phases.pageUnfollowedBeforeTab.scrollTop, phases.pageUnfollowedAfterReturn.scrollTop)) failures.push(`page reader changed its remembered position while Follow was off: ${JSON.stringify({ before: phases.pageUnfollowedBeforeTab, after: phases.pageUnfollowedAfterReturn })}`);

      await page.locator(".transcript-follow-locator").click();
      await waitForTranscriptScrollSettled(page);
      phases.pageSyncedBeforeTab = await readState(page);
      await selectTab(page, /^(节目说明|Show notes)$/);
      await selectTab(page, /^(逐字稿|Transcript)$/);
      await page.locator(".transcript-variant-page").waitFor({ state: "visible", timeout: 15_000 });
      phases.pageSyncedAfterReturn = await readState(page);
      if (phases.pageSyncedAfterReturn.locatorCount !== 0) failures.push("page reader lost enabled Follow across a tab remount");
      if (phases.pageSyncedAfterReturn.locatedCount !== 0) failures.push(`page reader replayed consumed Locate while Follow was on: ${JSON.stringify(phases.pageSyncedAfterReturn)}`);
      if (!nearlyEqual(phases.pageSyncedBeforeTab.scrollTop, phases.pageSyncedAfterReturn.scrollTop)) failures.push(`page reader changed its remembered position while paused Follow was on: ${JSON.stringify({ before: phases.pageSyncedBeforeTab, after: phases.pageSyncedAfterReturn })}`);

      await page.locator(".global-player").getByRole("button", { name: /^(播放|Play)$/ }).click();
      await page.waitForFunction(() => document.querySelector("audio")?.paused === false, null, { timeout: 10_000 });
      await page.waitForTimeout(900);
      await selectTab(page, /^(节目说明|Show notes)$/);
      await selectTab(page, /^(逐字稿|Transcript)$/);
      await page.locator(".transcript-variant-page").waitFor({ state: "visible", timeout: 15_000 });
      await page.waitForTimeout(450);
      phases.pagePlayingAfterReturn = await readState(page);
      if (phases.pagePlayingAfterReturn.paused !== false || phases.pagePlayingAfterReturn.locatorCount !== 0) failures.push(`playing page reader did not retain enabled Follow: ${JSON.stringify(phases.pagePlayingAfterReturn)}`);
      if (phases.pagePlayingAfterReturn.locatedCount !== 0) failures.push(`playing page reader replayed consumed Locate: ${JSON.stringify(phases.pagePlayingAfterReturn)}`);
      if (!phases.pagePlayingAfterReturn.activeVisible) failures.push("playing page reader returned without the active sentence in view");
      await page.locator(".global-player").getByRole("button", { name: /^(暂停|Pause)$/ }).click();
      await page.waitForFunction(() => document.querySelector("audio")?.paused === true, null, { timeout: 10_000 });

      await page.goto(`${baseUrl}/dashboard/episodes/${initialHistory.id}?layout=transcript&locate=${locateSeconds}`, {
        waitUntil: "networkidle",
        timeout: 45_000,
      });
      await page.locator(".transcript-variant-panel").waitFor({ state: "visible", timeout: 15_000 });
      await page.locator(".transcript-variant-panel .transcript-visual-block.located").waitFor({ state: "visible", timeout: 15_000 });
      phases.splitInitialLocate = await readState(page);
      await page.locator(".transcript-follow-locator").click();
      await waitForTranscriptScrollSettled(page);
      await page.locator(".transcript-variant-panel .transcript-visual-block.located").waitFor({ state: "detached", timeout: 3_000 });
      phases.splitSyncedBeforeTab = await readState(page);
      if (viewport.width > 1_180) {
        await selectTab(page, /^(节目说明|Show notes)$/);
        phases.splitSyncedAfterShownotes = await readState(page);
        await selectTab(page, /^(关键词|Keywords)$/);
        phases.splitSyncedAfterKeywords = await readState(page);
        for (const [name, state] of [["Shownotes", phases.splitSyncedAfterShownotes], ["Keywords", phases.splitSyncedAfterKeywords]]) {
          if (state.locatorCount !== 0) failures.push(`split reader lost enabled Follow after ${name}`);
          if (state.locatedCount !== 0) failures.push(`split reader replayed consumed Locate after ${name}: ${JSON.stringify(state)}`);
          if (!nearlyEqual(phases.splitSyncedBeforeTab.scrollTop, state.scrollTop)) failures.push(`split reader jumped after ${name}: ${JSON.stringify({ before: phases.splitSyncedBeforeTab, after: state })}`);
        }
      } else {
        phases.splitTabSwitch = "covered by the fixed transcript panel at this breakpoint";
      }

      await page.screenshot({ path: join(outputDir, `${viewport.name}.png`), fullPage: false });
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    } finally {
      const pauseButton = page.locator(".global-player").getByRole("button", { name: /^(暂停|Pause)$/ });
      if (await pauseButton.count()) await pauseButton.first().click().catch(() => undefined);
      results.push({ viewport, phases, failures });
      await context.close();
    }
  }
} finally {
  await browser.close();
}

const failures = results.flatMap((result) => result.failures.map((failure) => `${result.viewport.name}: ${failure}`));
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify({ baseUrl, episodeId: initialHistory.id, results }, null, 2)}\n`);
console.log(JSON.stringify({ outputDir, episodeId: initialHistory.id, viewports: results.length, failures }, null, 2));
if (failures.length) process.exitCode = 1;
