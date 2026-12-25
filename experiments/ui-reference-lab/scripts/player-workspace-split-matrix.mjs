#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const labRoot = resolve(scriptDir, "..");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const browserPath = process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const outputDir = join(labRoot, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-player-workspace-split-matrix`);
const viewports = [
  { name: "phone-320", width: 320, height: 700 },
  { name: "phone-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "desktop-1024", width: 1024, height: 900 },
  { name: "desktop-1440", width: 1440, height: 900 },
  { name: "desktop-2048", width: 2048, height: 1110 },
];

async function fetchJson(path) {
  const response = await fetch(new URL(path, baseUrl));
  if (!response.ok) throw new Error(`Preflight ${path} returned HTTP ${response.status}.`);
  return response.json();
}

async function resolveEpisodes() {
  const episodes = await fetchJson("/api/episodes?sort=newest&limit=100");
  const ready = [];
  for (const episode of episodes) {
    const detail = await fetchJson(`/api/episodes/${encodeURIComponent(episode.id)}`);
    if (detail.quality?.workspace_ready && detail.quality?.can_stream) ready.push(episode);
    if (ready.length === 2) return { playing: ready[0], route: ready[1] };
  }
  throw new Error("Player workspace split matrix needs two playable, processed episodes.");
}

function closeEnough(actual, expected, tolerance = 0.75) {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance;
}

async function readState(page) {
  return page.evaluate(() => {
    const rect = (element) => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return {
        x: +value.x.toFixed(2),
        y: +value.y.toFixed(2),
        right: +value.right.toFixed(2),
        bottom: +value.bottom.toFixed(2),
        width: +value.width.toFixed(2),
        height: +value.height.toFixed(2),
      };
    };
    const card = document.querySelector(".workspace-player-card");
    const layout = document.querySelector(".episode-layout");
    const workspace = document.querySelector(".episode-workspace");
    const pane = document.querySelector(".player-workspace-panel");
    const coverImage = card?.querySelector(".expanded-player-cover > img");
    const coverImageStyle = coverImage ? getComputedStyle(coverImage) : null;
    const primary = [...document.querySelectorAll(".workspace-player-card .expanded-player-primary-controls > *")];
    const secondary = [...document.querySelectorAll(".workspace-player-card .expanded-player-secondary-controls > *")];
    const audio = document.querySelector("audio");
    const locateFeedback = (rootSelector) => {
      const blocks = [...document.querySelectorAll(`${rootSelector} .transcript-visual-block.located`)];
      const block = blocks[0];
      const targetId = block?.getAttribute("data-located-sentence-id") || "";
      const style = block ? getComputedStyle(block) : null;
      const targetPresent = Boolean(block && [...block.querySelectorAll("[data-transcript-id], [data-transcript-translation-id]")].some((node) => (
        node.getAttribute("data-transcript-id") === targetId || node.getAttribute("data-transcript-translation-id") === targetId
      )));
      return {
        count: blocks.length,
        targetId: Number(targetId || 0),
        targetPresent,
        childLocatedCount: block?.querySelectorAll("[data-transcript-id].located, [data-transcript-translation-id].located").length || 0,
        boxShadow: style?.boxShadow || "",
        outlineStyle: style?.outlineStyle || "",
        textDecorationLine: style?.textDecorationLine || "",
        rect: rect(block),
      };
    };
    return {
      url: location.href,
      viewport: { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight },
      layoutClass: layout?.className || "",
      layoutDisplay: layout ? getComputedStyle(layout).display : "",
      gridTemplateColumns: layout ? getComputedStyle(layout).gridTemplateColumns : "",
      workspace: rect(workspace),
      pane: rect(pane),
      panePosition: pane ? getComputedStyle(pane).position : "",
      card: rect(card),
      cover: rect(card?.querySelector(".expanded-player-cover")),
      coverImageMotion: coverImageStyle ? { animationName: coverImageStyle.animationName, transform: coverImageStyle.transform } : null,
      title: rect(card?.querySelector(".expanded-player-title")),
      progress: rect(card?.querySelector(".expanded-player-progress")),
      track: rect(card?.querySelector(".player-progress-track")),
      times: rect(card?.querySelector(".expanded-player-times")),
      actions: rect(card?.querySelector(".expanded-player-actions")),
      primary: rect(card?.querySelector(".expanded-player-primary-controls")),
      secondary: rect(card?.querySelector(".expanded-player-secondary-controls")),
      primaryControls: primary.map((element) => ({
        tag: element.tagName.toLowerCase(),
        aria: element.getAttribute("aria-label") || "",
        href: element.getAttribute("href") || "",
        svgCount: element.querySelectorAll("svg").length,
        rect: rect(element),
      })),
      secondaryControls: secondary.map((element) => ({
        tag: element.tagName.toLowerCase(),
        text: element.textContent?.trim() || "",
        href: element.getAttribute("href") || "",
        svgCount: element.querySelectorAll("svg").length,
        rect: rect(element),
      })),
      titleText: card?.querySelector(".expanded-player-title")?.textContent?.trim() || "",
      timeText: card?.querySelector(".expanded-player-times span")?.textContent?.trim() || "",
      playLabel: card?.querySelector(".expanded-player-play")?.getAttribute("aria-label") || "",
      episodeHref: card?.querySelector(".expanded-player-secondary-controls a")?.getAttribute("href") || "",
      clipHref: card?.querySelector(".expanded-player-primary-controls a")?.getAttribute("href") || "",
      audioCurrentTime: audio?.currentTime || 0,
      audioDuration: audio?.duration || 0,
      audioPaused: audio?.paused ?? true,
      audioReadyState: audio?.readyState ?? 0,
      audioSrc: audio?.currentSrc || audio?.src || "",
      audioContinuityToken: audio?.dataset.playerContinuity || "",
      workspaceTabCount: document.querySelectorAll(".workspace-tabs [role='tab']").length,
      transcriptTabCount: document.querySelectorAll(".workspace-tabs [role='tab']:has(svg.lucide-captions)").length,
      transcriptTabSelected: document.querySelector(".workspace-tabs [role='tab']:has(svg.lucide-captions)")?.getAttribute("aria-selected") || "",
      pageTranscriptCount: document.querySelectorAll(".workspace-content-transcript .sentence-transcript").length,
      sideTranscriptCount: document.querySelectorAll(".workspace-pane-card .sentence-transcript").length,
      pageLocateFeedback: locateFeedback(".workspace-content-transcript"),
      sideLocateFeedback: locateFeedback(".workspace-pane-card"),
      legacyBodyCount: document.querySelectorAll(".workspace-player-body, .workspace-player-episode, .workspace-player-tabs").length,
      closeCount: card?.querySelectorAll(".workspace-player-close, [aria-label*='关闭播放中心'], [aria-label*='Close player center']").length || 0,
      horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

async function openCurrentEpisodeAndRoute(page, episodes) {
  await page.goto(`${baseUrl}/dashboard/episodes`, { waitUntil: "networkidle", timeout: 45_000 });
  const currentRow = page.locator(`.library-episode-row:has(a[href="/dashboard/episodes/${episodes.playing.id}"])`);
  await currentRow.locator(".library-row-more").click();
  await page.locator(".library-episode-control-dialog [data-control-action]").first().click();
  await page.locator(".global-player").waitFor({ state: "visible", timeout: 10_000 });
  const currentEpisode = await page.evaluate(() => {
    const href = document.querySelector(".global-player .compact-player-clip")?.getAttribute("href") || "";
    const match = href.match(/^\/dashboard\/episodes\/(\d+)/);
    return { id: Number(match?.[1] || 0), title: document.querySelector(".global-player .compact-player-title")?.textContent?.trim() || "" };
  });
  await page.locator("audio").first().evaluate((audio) => {
    if (!(audio instanceof HTMLMediaElement)) return;
    audio.currentTime = Math.min(30, Number.isFinite(audio.duration) ? Math.max(0, audio.duration - 1) : 30);
    audio.dispatchEvent(new Event("timeupdate"));
  });
  let routeEpisode = episodes.playing;
  await page.locator(`a.library-episode-main[href="/dashboard/episodes/${routeEpisode.id}"]`).click();
  await page.locator(".workspace-view-controls").waitFor({ state: "attached", timeout: 15_000 });
  const playerSplit = page.locator(".workspace-view-controls button").last();
  if (await playerSplit.isVisible()) await playerSplit.click();
  else await playerSplit.evaluate((element) => (element instanceof HTMLElement ? element.click() : undefined));
  await page.locator(".workspace-player-card").waitFor({ state: "visible", timeout: 15_000 });
  await page.waitForTimeout(220);
  const settledCurrent = await page.evaluate(() => {
    const href = document.querySelector(".global-player .compact-player-clip")?.getAttribute("href") || "";
    const match = href.match(/^\/dashboard\/episodes\/(\d+)/);
    return { id: Number(match?.[1] || 0), title: document.querySelector(".global-player .compact-player-title")?.textContent?.trim() || "" };
  });
  if (settledCurrent.id && settledCurrent.id !== routeEpisode.id) {
    const episodeLink = page.locator(".workspace-player-card .expanded-player-secondary-controls a");
    await episodeLink.evaluate((element) => (element instanceof HTMLElement ? element.click() : undefined));
    await page.waitForURL(new RegExp(`/dashboard/episodes/${settledCurrent.id}(?:[?#]|$)`), { timeout: 15_000 });
    await page.locator(".workspace-player-card").waitFor({ state: "visible", timeout: 15_000 });
    routeEpisode = { ...episodes.playing, id: settledCurrent.id, title: settledCurrent.title };
  }
  return { startedEpisode: currentEpisode, currentEpisode: settledCurrent, routeEpisode };
}

async function openDistinctRouteInPlayerSplit(page, routeEpisode) {
  const libraryLink = page.locator('a[href="/dashboard/episodes"]').first();
  if (await libraryLink.isVisible()) await libraryLink.click();
  else await libraryLink.evaluate((element) => (element instanceof HTMLElement ? element.click() : undefined));
  await page.locator(`a.library-episode-main[href="/dashboard/episodes/${routeEpisode.id}"]`).waitFor({ state: "visible", timeout: 15_000 });
  await page.locator(`a.library-episode-main[href="/dashboard/episodes/${routeEpisode.id}"]`).click();
  await page.locator(".workspace-view-controls").waitFor({ state: "attached", timeout: 15_000 });
  const playerSplit = page.locator(".workspace-view-controls button").last();
  if (await playerSplit.isVisible()) await playerSplit.click();
  else await playerSplit.evaluate((element) => (element instanceof HTMLElement ? element.click() : undefined));
  await page.locator(".workspace-player-card").waitFor({ state: "visible", timeout: 15_000 });
  await page.waitForTimeout(220);
}

function nearestTranscriptSentence(detail, seconds) {
  const sentenceCandidates = detail.sentences.filter((sentence) => sentence.kind === "sentence");
  const candidates = sentenceCandidates.length ? sentenceCandidates : detail.sentences;
  return candidates.reduce((nearest, sentence) => {
    if (!nearest) return sentence;
    return Math.abs(sentence.start_seconds - seconds) < Math.abs(nearest.start_seconds - seconds) ? sentence : nearest;
  }, null);
}

function assertLocateFeedback(feedback, expectedId, failures, phase) {
  if (feedback.count !== 1 || feedback.targetId !== expectedId || !feedback.targetPresent) failures.push(`${phase}: locate did not mark exactly one containing visual block: ${JSON.stringify({ expectedId, feedback })}`);
  if (feedback.childLocatedCount !== 0) failures.push(`${phase}: locate leaked the located class onto a sentence: ${JSON.stringify(feedback)}`);
  if (feedback.boxShadow !== "none" || feedback.outlineStyle !== "none" || feedback.textDecorationLine !== "none") failures.push(`${phase}: locate rendered a persistent underline or outline: ${JSON.stringify(feedback)}`);
}

function assertPlayerIdentity(state, currentEpisode, failures, phase) {
  if (state.titleText !== currentEpisode.title) failures.push(`${phase}: player title follows route instead of current episode: ${state.titleText}`);
  if (state.episodeHref !== `/dashboard/episodes/${currentEpisode.id}`) failures.push(`${phase}: Episode href is ${state.episodeHref}`);
  if (!state.clipHref.startsWith(`/dashboard/episodes/${currentEpisode.id}?tab=clips&t=`)) failures.push(`${phase}: Clip href is ${state.clipHref}`);
}

function assertSurface(state, viewport, currentEpisode, failures, phase) {
  if (!state.card || !state.pane) failures.push(`${phase}: player pane/card is missing`);
  if (state.legacyBodyCount) failures.push(`${phase}: legacy player body/tab content is still mounted (${state.legacyBodyCount})`);
  if (state.closeCount) failures.push(`${phase}: card-local Close control is still mounted (${state.closeCount})`);
  if (state.workspaceTabCount !== 7 || state.transcriptTabCount !== 1) failures.push(`${phase}: player split does not retain all seven left tabs: ${state.workspaceTabCount}/${state.transcriptTabCount}`);
  if (state.horizontalOverflow > 0.5) failures.push(`${phase}: horizontal overflow is ${state.horizontalOverflow}px`);
  const expectedCardHeight = 296 + Math.max(0, (state.title?.height || 24) - 24);
  if (state.card && (!closeEnough(state.card.y, 48) || !closeEnough(state.card.height, expectedCardHeight))) failures.push(`${phase}: card does not preserve the 296px one-line surface plus wrapped-title growth: ${JSON.stringify({ card: state.card, title: state.title, expectedCardHeight })}`);
  if (state.card && state.pane && (!closeEnough(state.card.x, state.pane.x) || !closeEnough(state.card.width, state.pane.width))) failures.push(`${phase}: card does not fill its pane: ${JSON.stringify({ card: state.card, pane: state.pane })}`);
  if (state.primaryControls.length !== 5 || state.secondaryControls.length !== 3) failures.push(`${phase}: control counts are ${state.primaryControls.length}/5 and ${state.secondaryControls.length}/3`);
  if (state.coverImageMotion && (state.coverImageMotion.animationName !== "none" || state.coverImageMotion.transform !== "none")) failures.push(`${phase}: workspace player cover is animated: ${JSON.stringify(state.coverImageMotion)}`);
  if ([...state.primaryControls, ...state.secondaryControls].some((control) => control.svgCount !== 1)) failures.push(`${phase}: one or more controls do not use one SVG icon`);
  const primarySizes = state.primaryControls.map((control) => control.rect && `${control.rect.width}x${control.rect.height}`);
  if (JSON.stringify(primarySizes) !== JSON.stringify(["48x32", "48x32", "48x48", "48x32", "48x32"])) failures.push(`${phase}: primary control geometry is ${JSON.stringify(primarySizes)}`);
  if (state.secondaryControls.some((control) => !control.rect || !closeEnough(control.rect.height, 32))) failures.push(`${phase}: secondary controls lost 32px height`);
  assertPlayerIdentity(state, currentEpisode, failures, phase);

  if (viewport.width > 1180) {
    if (state.layoutDisplay !== "grid" || !state.workspace || !closeEnough(state.workspace.width, 624)) failures.push(`${phase}: wide main pane is not fixed at 624px: ${JSON.stringify({ display: state.layoutDisplay, workspace: state.workspace, grid: state.gridTemplateColumns })}`);
    if (!state.workspace || !state.pane || !closeEnough(Math.abs(state.pane.x - state.workspace.right), 8) && !closeEnough(Math.abs(state.workspace.x - state.pane.right), 8)) failures.push(`${phase}: wide pane seam is not 8px: ${JSON.stringify({ workspace: state.workspace, pane: state.pane })}`);
    const outer = state.layoutClass.includes("is-reversed") ? state.workspace : state.pane;
    if (outer && !closeEnough(state.viewport.width - outer.right, 8)) failures.push(`${phase}: wide right safe edge is not 8px: ${JSON.stringify(outer)}`);
    const exactRects = {
      cover: [96, 96, 13],
      title: [state.card.width - 18, 24, 117],
      track: [state.card.width - 18, 8, 155],
      times: [state.card.width - 18, 20, 167],
      actions: [384, 100, 191],
      primary: [384, 48, 191],
      secondary: [384, 32, 255],
    };
    for (const [name, [width, height, yOffset]] of Object.entries(exactRects)) {
      const value = state[name];
      if (!value || !closeEnough(value.width, width) || !closeEnough(value.height, height) || !closeEnough(value.y - state.card.y, yOffset)) failures.push(`${phase}: ${name} geometry differs: ${JSON.stringify(value)}`);
    }
  } else if (state.pane && state.panePosition !== "fixed") {
    failures.push(`${phase}: compact player pane is not a fixed overlay`);
  }
}

async function runViewport(browser, episodes, viewport) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    hasTouch: viewport.width <= 768,
    isMobile: viewport.width <= 768,
    reducedMotion: "reduce",
    colorScheme: "light",
  });
  await context.addInitScript(() => {
    localStorage.setItem("shengzhi-locale", "zh");
    localStorage.setItem("shengzhi-theme", "light");
    localStorage.setItem("shengzhi-content-size", "m");
  });
  const page = await context.newPage();
  const failures = [];
  const runtimeErrors = [];
  const paidBoundaryRequests = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  page.on("request", (request) => {
    if (request.method() !== "GET" && /\/(?:process|asr|ai)(?:\/|$)/i.test(new URL(request.url()).pathname)) paidBoundaryRequests.push({ method: request.method(), url: request.url() });
  });
  await page.route("**/api/episodes/*/state", async (route) => {
    if (route.request().method() === "PUT") {
      await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
      return;
    }
    await route.continue();
  });
  try {
    const ownership = await openCurrentEpisodeAndRoute(page, episodes);
    if (!ownership.currentEpisode.id || ownership.currentEpisode.id !== ownership.routeEpisode.id) failures.push(`fixture did not create same player/route ownership: ${JSON.stringify(ownership)}`);
    const playingDetail = await fetchJson(`/api/episodes/${encodeURIComponent(ownership.currentEpisode.id)}`);
    const initial = await readState(page);
    assertSurface(initial, viewport, ownership.currentEpisode, failures, "initial");
    await page.screenshot({ path: join(outputDir, `${viewport.name}-player.png`), fullPage: false });

    const originalTitle = await page.locator(".workspace-player-card .expanded-player-title").textContent();
    await page.locator(".workspace-player-card .expanded-player-title").evaluate((element) => {
      element.textContent = "0811 豆包推荐的酒店要收佣金、雪佛兰暂停在华新车销售、百花奖揭晓获奖名单、《肖申克的救赎》将首次内地公映；这是用于锁定桌面双栏两行标题自然增高且底排按钮不被裁切的回归标题。";
    });
    await page.waitForTimeout(40);
    const wrappedTitle = await readState(page);
    const wrappedExpectedHeight = 296 + Math.max(0, (wrappedTitle.title?.height || 24) - 24);
    if (!wrappedTitle.title || wrappedTitle.title.height <= 24) failures.push(`long-title fixture did not wrap: ${JSON.stringify(wrappedTitle.title)}`);
    if (!wrappedTitle.card || !closeEnough(wrappedTitle.card.height, wrappedExpectedHeight)) failures.push(`long-title card stayed fixed instead of growing: ${JSON.stringify({ card: wrappedTitle.card, title: wrappedTitle.title, wrappedExpectedHeight })}`);
    if (!wrappedTitle.card || !wrappedTitle.secondary || wrappedTitle.secondary.bottom > wrappedTitle.card.bottom - 8) failures.push(`long-title card clips its secondary controls: ${JSON.stringify({ card: wrappedTitle.card, secondary: wrappedTitle.secondary })}`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-long-title.png`), fullPage: false });
    await page.locator(".workspace-player-card .expanded-player-title").evaluate((element, title) => { element.textContent = title; }, originalTitle || ownership.currentEpisode.title);
    await page.waitForTimeout(40);

    const settings = page.getByRole("button", { name: /播放设置|Playback settings/i });
    await settings.click();
    await page.getByRole("dialog").waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(230);
    const settingsFocus = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") || "");
    if (!/播放设置|Playback settings/i.test(settingsFocus) || await page.locator(".player-settings-dialog").count()) failures.push(`Settings Escape/focus restoration failed: ${settingsFocus}`);

    const playButton = page.locator(".workspace-player-card .expanded-player-play");
    if (/暂停|Pause/i.test(await playButton.getAttribute("aria-label") || "")) {
      await playButton.click();
      await page.waitForTimeout(80);
    }
    const beforeJump = await readState(page);
    await page.getByRole("button", { name: /后退 15 秒|Back 15 seconds/i }).click();
    await page.waitForTimeout(60);
    const afterBack = await readState(page);
    await page.getByRole("button", { name: /前进 30 秒|Forward 30 seconds/i }).click();
    await page.waitForTimeout(60);
    const afterForward = await readState(page);
    if (!/播放|Play/i.test(afterBack.playLabel) || !/播放|Play/i.test(afterForward.playLabel)) failures.push(`15/30 second controls toggled playback: ${afterBack.playLabel}/${afterForward.playLabel}`);
    if (afterBack.timeText === beforeJump.timeText && beforeJump.timeText !== "0:00") failures.push(`Back 15 seconds did not change time from ${beforeJump.timeText}`);
    if (afterForward.timeText === afterBack.timeText) failures.push(`Forward 30 seconds did not change time from ${afterBack.timeText}`);
    await playButton.click();
    await page.waitForTimeout(80);
    if (!/暂停|Pause/i.test(await playButton.getAttribute("aria-label") || "")) failures.push("Play did not enter the playing state");
    const playingState = await readState(page);
    if (playingState.audioPaused) failures.push("Play label changed without real audio playback");
    if (playingState.coverImageMotion && (playingState.coverImageMotion.animationName !== "none" || playingState.coverImageMotion.transform !== "none")) failures.push(`playing workspace cover is animated: ${JSON.stringify(playingState.coverImageMotion)}`);
    await playButton.click();

    const queue = page.locator(".workspace-player-card .expanded-player-secondary-controls button").filter({ hasText: /队列|Queue/i });
    await queue.click();
    await page.locator(".queue-drawer").waitFor({ state: "visible" });
    await page.getByRole("button", { name: /关闭播放队列|Close playback queue/i }).click();
    await page.waitForTimeout(80);
    if (!/队列|Queue/i.test(await page.evaluate(() => document.activeElement?.textContent?.trim() || ""))) failures.push("Queue close did not restore its workspace trigger focus");

    if (viewport.width > 1180) {
      await page.locator(".workspace-pane-swap").click();
      await page.waitForTimeout(180);
      const reversed = await readState(page);
      assertSurface(reversed, viewport, ownership.currentEpisode, failures, "reversed");
      if (!reversed.layoutClass.includes("is-reversed")) failures.push("swap did not enter reversed layout");
    }

    const leftTranscriptTab = page.locator(".workspace-tabs [role='tab']:has(svg.lucide-captions)");
    if (viewport.width > 1180) await leftTranscriptTab.click();
    else await leftTranscriptTab.evaluate((element) => (element instanceof HTMLElement ? element.click() : undefined));
    await page.locator(".workspace-content-transcript .sentence-transcript").waitFor({ state: "attached", timeout: 10_000 });
    const directTranscript = await readState(page);
    if (directTranscript.workspaceTabCount !== 7 || directTranscript.transcriptTabSelected !== "true") failures.push(`direct left Transcript did not become the selected seventh tab: ${JSON.stringify({ count: directTranscript.workspaceTabCount, selected: directTranscript.transcriptTabSelected })}`);
    if (!directTranscript.card || directTranscript.pageTranscriptCount !== 1 || directTranscript.sideTranscriptCount !== 0) failures.push(`direct left Transcript changed player ownership: ${JSON.stringify({ card: directTranscript.card, page: directTranscript.pageTranscriptCount, side: directTranscript.sideTranscriptCount })}`);
    const summaryTab = page.locator(".workspace-tabs [role='tab']").first();
    if (viewport.width > 1180) await summaryTab.click();
    else await summaryTab.evaluate((element) => (element instanceof HTMLElement ? element.click() : undefined));
    await page.locator(".workspace-content-summary").waitFor({ state: "visible", timeout: 10_000 });

    const beforeInPlaceTranscript = await readState(page);
    const transcript = page.locator(".workspace-player-card .expanded-player-secondary-controls button").filter({ hasText: /逐字稿|Transcript/i });
    await transcript.click();
    await page.locator(".workspace-content-transcript .sentence-transcript").waitFor({ state: "attached", timeout: 10_000 });
    await page.locator(".workspace-content-transcript .transcript-visual-block.located").waitFor({ state: "visible", timeout: 10_000 });
    await page.waitForTimeout(100);
    const inPlaceTranscript = await readState(page);
    const inPlaceUrl = new URL(page.url());
    const expectedLocated = nearestTranscriptSentence(playingDetail, beforeInPlaceTranscript.audioCurrentTime);
    if (inPlaceUrl.pathname !== `/dashboard/episodes/${ownership.currentEpisode.id}` || inPlaceUrl.searchParams.get("layout") !== "player" || inPlaceUrl.searchParams.get("tab") !== "transcript") failures.push(`same-episode Transcript changed the player-split destination: ${inPlaceUrl}`);
    if (!inPlaceTranscript.card || inPlaceTranscript.pageTranscriptCount !== 1 || inPlaceTranscript.sideTranscriptCount !== 0) failures.push(`same-episode Transcript unmounted the player or used the side pane: ${JSON.stringify({ card: inPlaceTranscript.card, page: inPlaceTranscript.pageTranscriptCount, side: inPlaceTranscript.sideTranscriptCount })}`);
    if (inPlaceTranscript.workspaceTabCount !== 7 || inPlaceTranscript.transcriptTabSelected !== "true") failures.push(`same-episode Transcript lost the seven-tab player layout: ${JSON.stringify({ count: inPlaceTranscript.workspaceTabCount, selected: inPlaceTranscript.transcriptTabSelected })}`);
    if (expectedLocated) assertLocateFeedback(inPlaceTranscript.pageLocateFeedback, expectedLocated.id, failures, "same-episode Transcript");
    else failures.push(`same-episode Transcript has no expected sentence for ${beforeInPlaceTranscript.audioCurrentTime}`);
    if (inPlaceTranscript.audioPaused !== beforeInPlaceTranscript.audioPaused || !closeEnough(inPlaceTranscript.audioCurrentTime, beforeInPlaceTranscript.audioCurrentTime, 0.35)) failures.push(`same-episode Transcript changed paused media state: ${JSON.stringify({ before: beforeInPlaceTranscript, after: inPlaceTranscript })}`);
    await page.waitForTimeout(2050);
    const inPlaceTranscriptExit = await readState(page);
    if (inPlaceTranscriptExit.pageLocateFeedback.count !== 0 || inPlaceTranscriptExit.pageLocateFeedback.childLocatedCount !== 0) failures.push(`same-episode locate feedback did not clear after about two seconds: ${JSON.stringify(inPlaceTranscriptExit.pageLocateFeedback)}`);
    if (inPlaceTranscriptExit.audioPaused !== beforeInPlaceTranscript.audioPaused || !closeEnough(inPlaceTranscriptExit.audioCurrentTime, beforeInPlaceTranscript.audioCurrentTime, 0.35)) failures.push(`same-episode locate feedback exit changed paused media state: ${JSON.stringify({ before: beforeInPlaceTranscript, after: inPlaceTranscriptExit })}`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-player-transcript.png`), fullPage: false });

    const differentRouteEpisode = ownership.currentEpisode.id === episodes.route.id ? episodes.playing : episodes.route;
    await openDistinctRouteInPlayerSplit(page, differentRouteEpisode);
    const mismatch = await readState(page);
    assertSurface(mismatch, viewport, ownership.currentEpisode, failures, "different-route");
    if (new URL(mismatch.url).pathname !== `/dashboard/episodes/${differentRouteEpisode.id}`) failures.push(`different-route fixture opened ${mismatch.url}`);
    const crossRoutePlay = page.locator(".workspace-player-card .expanded-player-play");
    if (/播放|Play/i.test(await crossRoutePlay.getAttribute("aria-label") || "")) {
      await crossRoutePlay.click();
      await page.waitForTimeout(180);
    }
    const continuityToken = `${viewport.name}-${Date.now()}`;
    await page.locator("audio").first().evaluate((audio, token) => {
      if (audio instanceof HTMLMediaElement) audio.dataset.playerContinuity = token;
    }, continuityToken);
    const beforeCrossRouteTranscript = await readState(page);
    if (beforeCrossRouteTranscript.audioPaused || beforeCrossRouteTranscript.audioReadyState < 1 || !(beforeCrossRouteTranscript.audioDuration > 0)) failures.push(`cross-route fixture is not playing real media: ${JSON.stringify(beforeCrossRouteTranscript)}`);
    const crossRouteTranscript = page.locator(".workspace-player-card .expanded-player-secondary-controls button").filter({ hasText: /逐字稿|Transcript/i });
    await crossRouteTranscript.click();
    await page.locator(".workspace-pane-card .sentence-transcript").waitFor({ state: "attached", timeout: 10_000 });
    await page.locator(".workspace-pane-card .transcript-visual-block.located").waitFor({ state: "visible", timeout: 10_000 });
    await page.waitForTimeout(100);
    const crossRouteEntry = await readState(page);
    const transcriptUrl = new URL(page.url());
    const expectedCrossLocate = Number(transcriptUrl.searchParams.get("locate"));
    const expectedCrossSentence = nearestTranscriptSentence(playingDetail, expectedCrossLocate);
    if (
      transcriptUrl.pathname !== `/dashboard/episodes/${ownership.currentEpisode.id}`
      || transcriptUrl.searchParams.get("layout") !== "transcript"
      || !Number.isFinite(expectedCrossLocate)
      || expectedCrossLocate < beforeCrossRouteTranscript.audioCurrentTime - 0.05
      || expectedCrossLocate > beforeCrossRouteTranscript.audioCurrentTime + 0.75
    ) failures.push(`cross-route Transcript destination is ${transcriptUrl}`);
    if (crossRouteEntry.card || crossRouteEntry.workspaceTabCount !== 6 || crossRouteEntry.pageTranscriptCount !== 0 || crossRouteEntry.sideTranscriptCount !== 1) failures.push(`cross-route transcript split has the wrong owners: ${JSON.stringify({ card: crossRouteEntry.card, tabs: crossRouteEntry.workspaceTabCount, page: crossRouteEntry.pageTranscriptCount, side: crossRouteEntry.sideTranscriptCount })}`);
    if (expectedCrossSentence) assertLocateFeedback(crossRouteEntry.sideLocateFeedback, expectedCrossSentence.id, failures, "cross-route Transcript");
    else failures.push(`cross-route Transcript has no expected sentence for ${expectedCrossLocate}`);
    await page.waitForTimeout(2050);
    const crossRouteState = await readState(page);
    if (crossRouteState.sideLocateFeedback.count !== 0 || crossRouteState.sideLocateFeedback.childLocatedCount !== 0) failures.push(`cross-route locate feedback did not clear after about two seconds: ${JSON.stringify(crossRouteState.sideLocateFeedback)}`);
    if (crossRouteState.audioContinuityToken !== continuityToken) failures.push(`cross-route Transcript replaced the persistent audio element: ${JSON.stringify({ before: beforeCrossRouteTranscript.audioContinuityToken, after: crossRouteState.audioContinuityToken })}`);
    if (crossRouteState.audioSrc !== beforeCrossRouteTranscript.audioSrc) failures.push(`cross-route Transcript replaced the media source: ${JSON.stringify({ before: beforeCrossRouteTranscript.audioSrc, after: crossRouteState.audioSrc })}`);
    if (crossRouteState.audioPaused) failures.push("cross-route Transcript paused the current episode");
    if (crossRouteState.audioCurrentTime <= beforeCrossRouteTranscript.audioCurrentTime + 0.25) failures.push(`cross-route Transcript did not preserve an advancing playback clock: ${JSON.stringify({ before: beforeCrossRouteTranscript.audioCurrentTime, after: crossRouteState.audioCurrentTime })}`);

    if (paidBoundaryRequests.length) failures.push(`player split triggered AI/ASR/process requests: ${JSON.stringify(paidBoundaryRequests)}`);
    if (runtimeErrors.length) failures.push(`runtime errors: ${JSON.stringify(runtimeErrors)}`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-transcript.png`), fullPage: false });
    return { viewport, ownership, initial, wrappedTitle, afterBack, afterForward, playingState, directTranscript, inPlaceTranscript, inPlaceTranscriptExit, mismatch, beforeCrossRouteTranscript, crossRouteEntry, crossRouteState, transcriptUrl: transcriptUrl.toString(), paidBoundaryRequests, runtimeErrors, failures };
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
    return { viewport, paidBoundaryRequests, runtimeErrors, failures };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const episodes = await resolveEpisodes();
const browser = await chromium.launch({ headless: true, executablePath: browserPath });
const results = [];
try {
  for (const viewport of viewports) results.push(await runViewport(browser, episodes, viewport));
} finally {
  await browser.close();
}

const report = { baseUrl, episodes, viewports, results };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
const failures = results.flatMap((result) => result.failures.map((failure) => `${result.viewport.name}: ${failure}`));
console.log(JSON.stringify({ outputDir, episodes: { playing: episodes.playing.id, route: episodes.route.id }, viewports: results.length, failures }, null, 2));
if (failures.length) process.exitCode = 1;
