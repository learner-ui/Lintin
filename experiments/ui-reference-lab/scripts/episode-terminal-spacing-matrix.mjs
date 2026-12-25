#!/usr/bin/env node

import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { mindmapFixtureDetail } from "./mindmap-browser-fixture.mjs";

const scriptDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const labRoot = resolve(scriptDir, "..");
const repoRoot = resolve(labRoot, "../..");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const episodeId = 942101;
const runName = `${new Date().toISOString().replace(/[:.]/g, "-")}-episode-terminal-spacing-matrix`;
const outputDir = join(labRoot, "artifacts", runName);
const referenceSpec = join(
  labRoot,
  "artifacts",
  "2026-08-31T-episode-terminal-spacing-fix",
  "behavior-spec.md",
);
const audioPath = join(
  repoRoot,
  "data/audio/2026-03-15__f9fd05fcf0__特斯拉预告芯片工厂,亚马逊联手Cerebras,英伟达加码Nebius,中国推进AI就业.m4a",
);

const viewports = [
  { name: "phone-320", width: 320, height: 720, hasTouch: true, isMobile: true },
  { name: "phone-390", width: 390, height: 844, hasTouch: true, isMobile: true },
  { name: "tablet-768", width: 768, height: 1024, hasTouch: true, isMobile: false },
  { name: "desktop-1024", width: 1024, height: 900, hasTouch: false, isMobile: false },
  { name: "desktop-1440", width: 1440, height: 900, hasTouch: false, isMobile: false },
];

const baseDetail = structuredClone(mindmapFixtureDetail);
baseDetail.episode.id = episodeId;
baseDetail.episode.title = "Terminal spacing fixture";
baseDetail.episode.duration_seconds = 129.8;
baseDetail.episode.podcast_image_url = null;
baseDetail.media = { kind: "audio", source_url: null, youtube_video_id: null };
baseDetail.quality = {
  ...baseDetail.quality,
  has_audio: true,
  can_stream: true,
  audio_source: "local",
  workspace_ready: true,
};

const detail = { ...baseDetail, related: [] };
const related = Array.from({ length: 8 }, (_, index) => ({
  id: episodeId + 100 + index,
  title: `Related episode ${index + 1} with a deliberately long title for wrapping`,
  podcast_title: "Architecture Lab",
  podcast_image_url: null,
  published_at: "2026-08-29T00:00:00Z",
  duration_seconds: 300 + index,
}));

function json(route, body, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

function recordBox(element) {
  if (!element) return null;
  const box = element.getBoundingClientRect();
  return {
    x: Number(box.x.toFixed(2)),
    y: Number(box.y.toFixed(2)),
    right: Number(box.right.toFixed(2)),
    bottom: Number(box.bottom.toFixed(2)),
    width: Number(box.width.toFixed(2)),
    height: Number(box.height.toFixed(2)),
  };
}

async function readState(page, phase) {
  return page.evaluate((currentPhase) => {
    const visible = (element) => {
      if (!element) return false;
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && Number(style.opacity) > 0
        && box.width > 0
        && box.height > 0;
    };
    const box = (element) => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return {
        x: Number(value.x.toFixed(2)),
        y: Number(value.y.toFixed(2)),
        right: Number(value.right.toFixed(2)),
        bottom: Number(value.bottom.toFixed(2)),
        width: Number(value.width.toFixed(2)),
        height: Number(value.height.toFixed(2)),
      };
    };
    const surface = (selector) => {
      const element = document.querySelector(selector);
      if (!visible(element)) return null;
      const style = getComputedStyle(element);
      return {
        rect: box(element),
        position: style.position,
        zIndex: style.zIndex,
        padding: style.padding,
        margin: style.margin,
        borderRadius: style.borderRadius,
        backgroundColor: style.backgroundColor,
        transform: style.transform,
        display: style.display,
        overflow: style.overflow,
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        scrollLeft: Number(element.scrollLeft.toFixed(2)),
      };
    };
    const layout = document.querySelector(".episode-layout");
    const splitWorkspace = document.querySelector(".episode-layout.is-split .episode-workspace");
    const splitWorkspaceStyle = splitWorkspace ? getComputedStyle(splitWorkspace) : null;
    const workspaceOwnsScroll = Boolean(
      splitWorkspace
      && splitWorkspaceStyle
      && /(auto|scroll)/.test(splitWorkspaceStyle.overflowY)
      && splitWorkspace.scrollHeight > splitWorkspace.clientHeight + 1,
    );
    const scrollOwner = workspaceOwnsScroll ? splitWorkspace : (document.scrollingElement || document.documentElement);
    const related = document.querySelector(".related-episodes");
    const track = document.querySelector(".related-episodes-track");
    const cards = [...(track?.querySelectorAll(":scope > a") || [])];
    const lastCard = cards.at(-1);
    const fixedLayer = [
      document.querySelector(".global-player"),
      document.querySelector(".expanded-player"),
    ].find((element) => visible(element)) || null;
    const nav = document.querySelector(".mobile-nav");
    const scrollTop = workspaceOwnsScroll ? splitWorkspace.scrollTop : window.scrollY;
    const scrollHeight = scrollOwner.scrollHeight;
    const clientHeight = scrollOwner.clientHeight;
    const stackAt = (x, y) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return [];
      return document.elementsFromPoint(x, y).slice(0, 8).map((element) => ({
        tag: element.tagName,
        className: typeof element.className === "string" ? element.className : "",
        zIndex: getComputedStyle(element).zIndex,
      }));
    };
    const layerBox = fixedLayer?.getBoundingClientRect();
    const trackBox = track?.getBoundingClientRect();
    const relatedBox = related?.getBoundingClientRect();
    const lastCardBox = lastCard?.getBoundingClientRect();
    const audio = document.querySelector("audio");
    return {
      phase: currentPhase,
      layoutClass: layout?.className || "",
      split: Boolean(layout?.classList.contains("is-split")),
      modePlayer: Boolean(layout?.classList.contains("mode-player")),
      scrollOwner: workspaceOwnsScroll ? "episode-workspace" : "document",
      workspace: box(splitWorkspace),
      workspaceStyle: splitWorkspace ? {
        overflowY: splitWorkspaceStyle?.overflowY || "",
        paddingBottom: splitWorkspaceStyle?.paddingBottom || "",
        boxSizing: splitWorkspaceStyle?.boxSizing || "",
      } : null,
      viewport: {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        visualWidth: Number((window.visualViewport?.width ?? window.innerWidth).toFixed(2)),
        visualHeight: Number((window.visualViewport?.height ?? window.innerHeight).toFixed(2)),
        offsetLeft: Number((window.visualViewport?.offsetLeft ?? 0).toFixed(2)),
      },
      scroll: {
        top: Number(scrollTop.toFixed(2)),
        height: Number(scrollHeight.toFixed(2)),
        clientHeight: Number(clientHeight.toFixed(2)),
        max: Number(Math.max(0, scrollHeight - clientHeight).toFixed(2)),
      },
      document: {
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        bodyPaddingBottom: getComputedStyle(document.body).paddingBottom,
        framePaddingBottom: getComputedStyle(document.querySelector(".page-frame") || document.body).paddingBottom,
      },
      related: surface(".related-episodes"),
      heading: surface(".related-heading"),
      track: surface(".related-episodes-track"),
      firstCard: box(cards[0]),
      lastCard: box(lastCard),
      cardCount: cards.length,
      cardScroll: track ? {
        scrollWidth: track.scrollWidth,
        clientWidth: track.clientWidth,
        scrollLeft: Number(track.scrollLeft.toFixed(2)),
      } : null,
      player: surface(".global-player"),
      expanded: surface(".expanded-player"),
      nav: surface(".mobile-nav"),
      gapToPlayer: layerBox && trackBox
        ? Number((layerBox.top - trackBox.bottom).toFixed(2))
        : null,
      gapToPlayerFromLastCard: layerBox && lastCardBox
        ? Number((layerBox.top - lastCardBox.bottom).toFixed(2))
        : null,
      gapToPlayerFromRelated: layerBox && relatedBox
        ? Number((layerBox.top - relatedBox.bottom).toFixed(2))
        : null,
      stacks: {
        trackBottom: trackBox ? stackAt(trackBox.left + Math.min(20, trackBox.width / 2), Math.min(window.innerHeight - 1, trackBox.bottom - 1)) : [],
        playerTop: layerBox ? stackAt(layerBox.left + layerBox.width / 2, Math.min(window.innerHeight - 1, layerBox.top + 1)) : [],
      },
      audio: audio ? {
        readyState: audio.readyState,
        paused: audio.paused,
        currentTime: Number(audio.currentTime.toFixed(3)),
        duration: Number.isFinite(audio.duration) ? Number(audio.duration.toFixed(3)) : 0,
      } : null,
    };
  }, phase);
}

async function settle(page) {
  await page.locator(".workspace-tabs").waitFor({ state: "visible", timeout: 20_000 });
  await page.locator(".related-episodes").waitFor({ state: "visible", timeout: 20_000 });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
  });
  await page.waitForTimeout(120);
}

async function scrollToBottom(page) {
  let previousMax = -1;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await page.evaluate(() => {
      // The split pane owns its vertical range, but a layout handoff can leave
      // a short outer-page offset. Keep fixed-player and pane coordinates
      // aligned for every terminal measurement.
      window.scrollTo(0, 0);
      const owner = document.querySelector(".episode-layout.is-split .episode-workspace");
      const ownerStyle = owner ? getComputedStyle(owner) : null;
      const ownsScroll = Boolean(owner && ownerStyle && /(auto|scroll)/.test(ownerStyle.overflowY) && owner.scrollHeight > owner.clientHeight + 1);
      const target = ownsScroll ? owner : (document.scrollingElement || document.documentElement);
      target.style.scrollBehavior = "auto";
      target.scrollTop = target.scrollHeight;
      if (!ownsScroll) window.scrollTo(0, target.scrollHeight);
    });
    await page.waitForTimeout(80);
    const metrics = await page.evaluate(() => {
      const owner = document.querySelector(".episode-layout.is-split .episode-workspace");
      const ownerStyle = owner ? getComputedStyle(owner) : null;
      const ownsScroll = Boolean(owner && ownerStyle && /(auto|scroll)/.test(ownerStyle.overflowY) && owner.scrollHeight > owner.clientHeight + 1);
      const target = ownsScroll ? owner : (document.scrollingElement || document.documentElement);
      return {
        top: target.scrollTop,
        max: Math.max(0, target.scrollHeight - target.clientHeight),
      };
    });
    if (metrics.top >= metrics.max - 1 && Math.abs(metrics.max - previousMax) <= 0.5) return;
    previousMax = metrics.max;
  }
}

async function scrollTrackToEnd(page) {
  await page.evaluate(() => {
    const track = document.querySelector(".related-episodes-track");
    if (track) {
      track.style.scrollBehavior = "auto";
      track.scrollLeft = track.scrollWidth;
    }
  });
  await page.waitForTimeout(40);
}

async function openTranscriptSplitFromPlayer(page, selector) {
  const trigger = page.locator(selector);
  await trigger.waitFor({ state: "visible", timeout: 10_000 });
  await trigger.click();
  await page.locator(".episode-layout.is-split").waitFor({ state: "attached", timeout: 10_000 });
  await page.locator(".workspace-side-panel").waitFor({ state: "visible", timeout: 15_000 });
}

async function closeTranscriptSplit(page) {
  const close = page.locator('.workspace-side-panel button[aria-label="关闭逐字稿侧栏"]');
  await close.waitFor({ state: "visible", timeout: 10_000 });
  await close.click();
  await page.waitForFunction(() => !document.querySelector(".episode-layout.is-split"), { timeout: 10_000 });
  await settle(page);
}

async function installRoutes(page, audit) {
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (request.method() !== "GET") {
      audit.interceptedMutations.push({ method: request.method(), path });
      return json(route, {});
    }
    if (path === `/api/episodes/${episodeId}`) return json(route, detail);
    if (path === `/api/episodes/${episodeId}/related`) return json(route, related);
    if (path === `/api/episodes/${episodeId}/translations`) return json(route, []);
    if (path === `/api/episodes/${episodeId}/processing`) return json(route, null);
    if (path === `/api/episodes/${episodeId}/audio`) {
      return route.fulfill({ status: 200, contentType: "audio/mp4", path: audioPath });
    }
    if (path === `/api/episodes/${episodeId}/export/vtt`) {
      return route.fulfill({ status: 200, contentType: "text/vtt", body: "WEBVTT\\n\\n" });
    }
    if (path === "/api/episodes" || path === "/api/lists" || path === "/api/ai/providers") return json(route, []);
    return json(route, {});
  });
}

async function runViewport(browser, viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    hasTouch: viewport.hasTouch,
    isMobile: viewport.isMobile,
  });
  const page = await context.newPage();
  const audit = { interceptedMutations: [] };
  await installRoutes(page, audit);
  const states = [];
  try {
    const episodeUrl = `${baseUrl}/dashboard/episodes/${episodeId}`;
    const transcriptLayoutUrl = `${episodeUrl}?layout=transcript`;

    // The split control is intentionally hidden below the wide desktop
    // breakpoint. Use the public route state there instead of forcing a
    // hidden button; the player path below still exercises the real locate
    // affordance that opens split mode while preserving playback.
    await page.goto(viewport.width >= 1181 ? episodeUrl : transcriptLayoutUrl, { waitUntil: "domcontentloaded" });
    await settle(page);
    if (viewport.width >= 1181) {
      const splitButton = page.locator(".workspace-view-controls button").nth(1);
      await splitButton.waitFor({ state: "visible", timeout: 10_000 });
      await splitButton.click();
    }
    await page.locator(".episode-layout.is-split").waitFor({ state: "attached", timeout: 10_000 });
    await page.locator(".workspace-side-panel").waitFor({ state: "visible", timeout: 15_000 });
    await settle(page);
    states.push(await readState(page, "idle-top"));
    await scrollToBottom(page);
    states.push(await readState(page, "idle-bottom-track-start"));
    await scrollTrackToEnd(page);
    states.push(await readState(page, "idle-bottom-track-end"));

    // Return to the unobstructed single-column route before starting media.
    await page.goto(episodeUrl, { waitUntil: "domcontentloaded" });
    await settle(page);
    await page.locator(".episode-actions .play-button").click();
    await page.waitForFunction(() => {
      const audio = document.querySelector("audio");
      return Boolean(
        audio
        && audio.readyState >= 1
        && Number.isFinite(audio.duration)
        && audio.duration > 0
        && !audio.paused
        && document.querySelector(".global-player"),
      );
    }, { timeout: 10_000 });
    await openTranscriptSplitFromPlayer(page, ".global-player .compact-player-locate");
    await settle(page);
    await scrollToBottom(page);
    states.push(await readState(page, "playing-bottom"));

    // On overlay breakpoints the Transcript panel legitimately sits above
    // the fixed player. Close it before changing playback, then reopen the
    // split view through the same player affordance for the paused sample.
    if (viewport.width < 1181) await closeTranscriptSplit(page);
    await page.locator(".global-player .compact-player-cover").click();
    await page.waitForFunction(() => document.querySelector("audio")?.paused === true, null, { timeout: 5_000 });
    await page.waitForTimeout(180);
    if (viewport.width < 1181) await openTranscriptSplitFromPlayer(page, ".global-player .compact-player-locate");
    await settle(page);
    await scrollToBottom(page);
    states.push(await readState(page, "paused-bottom"));

    if (viewport.width < 1181) {
      // The overlay panel owns the higher layer on narrow screens, and its
      // navigation handler intentionally collapses the expanded surface.
      // Measure the reachable expanded/player endpoint in the unobstructed
      // single-column view, then return to split through the compact player.
      await closeTranscriptSplit(page);
      await page.locator(".global-player .compact-player-title").click();
      await page.locator(".expanded-player").waitFor({ state: "visible", timeout: 5_000 });
      await settle(page);
      await scrollToBottom(page);
      states.push(await readState(page, "expanded-bottom"));
      await page.locator(".collapse-player").click();
      await page.locator(".global-player").waitFor({ state: "visible", timeout: 5_000 });
      await openTranscriptSplitFromPlayer(page, ".global-player .compact-player-locate");
    } else {
      await page.locator(".global-player .compact-player-title").click();
      await page.locator(".expanded-player").waitFor({ state: "visible", timeout: 5_000 });
    }
    await settle(page);
    if (viewport.width >= 1181) {
      await scrollToBottom(page);
      states.push(await readState(page, "expanded-bottom"));
      await page.locator(".collapse-player").click();
      await page.locator(".global-player").waitFor({ state: "visible", timeout: 5_000 });
    }
    await settle(page);
    await scrollToBottom(page);
    states.push(await readState(page, "collapsed-bottom"));
    if (viewport.width >= 1181) {
      await page.locator(".episode-layout.is-split .workspace-pane-swap").first().click();
      await page.waitForTimeout(180);
      await scrollToBottom(page);
      states.push(await readState(page, "reversed-collapsed-bottom"));
    }
    await page.screenshot({ path: join(outputDir, `${viewport.name}.png`), fullPage: false });
    return { viewport, passed: true, failures: [], states, audit };
  } catch (error) {
    return {
      viewport,
      passed: false,
      failures: [error instanceof Error ? error.message : String(error)],
      states,
      audit,
    };
  } finally {
    await context.close();
  }
}

function validate(result) {
  const failures = [...result.failures];
  const compactPhases = new Set(["playing-bottom", "paused-bottom", "collapsed-bottom", "reversed-collapsed-bottom"]);
  const expandedPhases = new Set(["expanded-bottom"]);
  const wide = result.viewport.width >= 1181;
  for (const state of result.states) {
    const splitExpected = !(state.phase === "expanded-bottom" && !wide);
    if (splitExpected && !state.split) failures.push(`${state.phase}: Transcript split layout is not mounted`);
    if (state.document.overflow > 0.5) failures.push(`${state.phase}: horizontal overflow ${state.document.overflow}px`);
    if (Math.abs(state.viewport.visualWidth - state.document.clientWidth) > 1) failures.push(`${state.phase}: visual width disagrees with client width`);
    const expectedScrollOwner = wide ? "episode-workspace" : "document";
    if (state.scrollOwner !== expectedScrollOwner) failures.push(`${state.phase}: scroll owner is ${state.scrollOwner}, expected ${expectedScrollOwner}`);
    if (state.phase.startsWith("idle") && state.workspaceStyle && Number.parseFloat(state.workspaceStyle.paddingBottom) > 0.5) {
      failures.push(`${state.phase}: idle split workspace retained player padding ${state.workspaceStyle.paddingBottom}`);
    }
    if (compactPhases.has(state.phase) || expandedPhases.has(state.phase)) {
      const layer = state.player || state.expanded;
      if (!layer) failures.push(`${state.phase}: player layer missing`);
      if (state.nav && layer && layer.rect.bottom > state.nav.rect.y + 0.5) failures.push(`${state.phase}: player crosses mobile nav`);
      if (state.lastCard && layer && state.lastCard.bottom > layer.rect.y - 6) failures.push(`${state.phase}: last related card is not above player`);
      if (wide && compactPhases.has(state.phase)) {
        const padding = Number.parseFloat(state.workspaceStyle?.paddingBottom || "0");
        if (Math.abs(padding - 56) > 0.5) failures.push(`${state.phase}: compact split reserve is ${padding}px, expected 56px`);
        if (state.gapToPlayerFromLastCard == null || state.gapToPlayerFromLastCard < 38) failures.push(`${state.phase}: last-card/player seam is too small: ${state.gapToPlayerFromLastCard}px`);
        if (state.gapToPlayerFromLastCard != null && Math.abs(state.gapToPlayerFromLastCard - 40) > 2) failures.push(`${state.phase}: last-card/player seam is ${state.gapToPlayerFromLastCard}px, expected about 40px`);
        if (state.gapToPlayer == null || state.gapToPlayer < 14) failures.push(`${state.phase}: Related track/player seam is too small: ${state.gapToPlayer}px`);
        if (state.gapToPlayer != null && Math.abs(state.gapToPlayer - 16) > 2) failures.push(`${state.phase}: Related track/player seam is ${state.gapToPlayer}px, expected about 16px`);
      }
      if (wide && expandedPhases.has(state.phase)) {
        const padding = Number.parseFloat(state.workspaceStyle?.paddingBottom || "0");
        if (padding < 300) failures.push(`${state.phase}: expanded split reserve is only ${padding}px`);
        if (state.gapToPlayerFromLastCard == null || state.gapToPlayerFromLastCard < 8) failures.push(`${state.phase}: expanded last-card/player seam is too small: ${state.gapToPlayerFromLastCard}px`);
      }
    }
  }
  const playing = result.states.find((state) => state.phase === "playing-bottom");
  const paused = result.states.find((state) => state.phase === "paused-bottom");
  const expanded = result.states.find((state) => state.phase === "expanded-bottom");
  const idle = result.states.find((state) => state.phase === "idle-bottom-track-end");
  if (!playing?.audio || playing.audio.paused) failures.push("playing-bottom: audio is not actually playing");
  if (!paused?.audio || !paused.audio.paused) failures.push("paused-bottom: audio is not paused");
  if (!expanded?.expanded?.rect) failures.push("expanded-bottom: expanded surface missing");
  if (wide && idle && playing && Math.abs((playing.scroll.max - idle.scroll.max) - 56) > 2) failures.push(`playing-bottom: split scroll range did not grow by the compact reserve (${idle.scroll.max} -> ${playing.scroll.max})`);
  if (wide && paused && expanded && expanded.scroll.max <= paused.scroll.max + 200) failures.push(`expanded-bottom: split scroll range did not switch to expanded reserve (${paused.scroll.max} -> ${expanded.scroll.max})`);
  const unexpectedMutations = (result.audit?.interceptedMutations || []).filter(({ path }) => !/\/api\/episodes\/\d+\/state$/.test(path));
  if (unexpectedMutations.length) failures.push(`unexpected API mutations: ${JSON.stringify(unexpectedMutations)}`);
  return { ...result, passed: failures.length === 0, failures };
}

mkdirSync(outputDir, { recursive: true });
if (referenceSpec) copyFileSync(referenceSpec, join(outputDir, "behavior-spec.md"));
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
});
const results = [];
for (const viewport of viewports) {
  const result = validate(await runViewport(browser, viewport));
  results.push(result);
  console.log(JSON.stringify({
    viewport: viewport.name,
    passed: result.passed,
    failures: result.failures,
    states: result.states.map((state) => ({
      phase: state.phase,
      scroll: state.scroll,
      related: state.related?.rect || null,
      track: state.track?.rect || null,
      firstCard: state.firstCard,
      lastCard: state.lastCard,
      player: state.player?.rect || null,
      expanded: state.expanded?.rect || null,
      nav: state.nav?.rect || null,
      gapToPlayer: state.gapToPlayer,
      gapToPlayerFromLastCard: state.gapToPlayerFromLastCard,
      overflow: state.document.overflow,
      cardScroll: state.cardScroll,
      audio: state.audio,
    })),
  }));
}
await browser.close();
const report = {
  generatedAt: new Date().toISOString(),
  baseUrl,
  episodeId,
  fixture: "isolated browser fixture; audio and state writes intercepted",
  passed: results.every((result) => result.passed),
  results,
};
writeFileSync(join(outputDir, "report.json"), JSON.stringify(report, null, 2));
console.log(`Report: ${join(outputDir, "report.json")}`);
if (!report.passed) process.exitCode = 1;
