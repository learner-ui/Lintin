#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const labRoot = resolve(scriptDir, "..");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const browserPath = process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const youtubeEpisodeId = Number(process.env.UI_LAB_YOUTUBE_EPISODE_ID || 327);
const transcriptEpisodeId = Number(process.env.UI_LAB_TRANSCRIPT_EPISODE_ID || youtubeEpisodeId);
const outputDir = join(labRoot, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-youtube-video-transcript-matrix`);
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

function nearestSentence(sentences, seconds) {
  const sentenceCandidates = sentences.filter((sentence) => sentence.kind === "sentence");
  const candidates = sentenceCandidates.length ? sentenceCandidates : sentences;
  return candidates.reduce((nearest, sentence) => {
    if (!nearest) return sentence;
    return Math.abs(sentence.start_seconds - seconds) < Math.abs(nearest.start_seconds - seconds) ? sentence : nearest;
  }, null);
}

function closeEnough(actual, expected, tolerance = 1) {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance;
}

async function installYouTubeStub(context) {
  await context.addInitScript(() => {
    window.__youtubeTestStats = { created: 0, destroyed: 0 };
    class DeterministicYouTubePlayer {
      constructor(element, options) {
        this.instanceId = ++window.__youtubeTestStats.created;
        this.element = element;
        this.options = options;
        this.seconds = 0;
        this.startedAt = 0;
        this.playing = false;
        this.iframe = document.createElement("iframe");
        this.iframe.src = "about:blank";
        this.iframe.title = "Deterministic YouTube regression surface";
        this.iframe.dataset.youtubeTestSurface = "true";
        this.iframe.dataset.youtubeTestInstance = String(this.instanceId);
        element.appendChild(this.iframe);
        window.__youtubeTestPlayer = this;
        requestAnimationFrame(() => options.events.onReady({ target: this, data: 5 }));
      }
      currentTime() {
        return this.playing ? this.seconds + (performance.now() - this.startedAt) / 1000 : this.seconds;
      }
      getCurrentTime() { return this.currentTime(); }
      getDuration() { return 540; }
      playVideo() {
        if (!this.playing) {
          this.startedAt = performance.now();
          this.playing = true;
        }
        this.options.events.onStateChange({ target: this, data: 1 });
      }
      pauseVideo() {
        if (this.playing) this.seconds = this.currentTime();
        this.playing = false;
        this.options.events.onStateChange({ target: this, data: 2 });
      }
      seekTo(seconds) {
        this.seconds = Math.max(0, Number(seconds) || 0);
        this.startedAt = performance.now();
      }
      destroy() {
        window.__youtubeTestStats.destroyed += 1;
        this.iframe.remove();
        if (window.__youtubeTestPlayer === this) delete window.__youtubeTestPlayer;
      }
    }
    window.YT = {
      Player: DeterministicYouTubePlayer,
      PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2 },
    };
  });
}

async function readState(page) {
  return page.evaluate(() => {
    const rect = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return {
        x: +value.x.toFixed(2),
        y: +value.y.toFixed(2),
        width: +value.width.toFixed(2),
        height: +value.height.toFixed(2),
        bottom: +value.bottom.toFixed(2),
        display: getComputedStyle(element).display,
      };
    };
    const transcriptScroll = document.querySelector(".episode-layout.is-split .episode-workspace");
    const wordCount = (value) => value.match(/[\p{Letter}\p{Number}]+(?:['’][\p{Letter}\p{Number}]+)*/gu)?.length || 0;
    const visualRows = [...document.querySelectorAll(".workspace-content-transcript .transcript-visual-block")].map((block) => ({
      words: wordCount(block.querySelector(".transcript-turn-copy")?.textContent || ""),
      speaker: Boolean(block.querySelector("[data-transcript-speaker]")),
      spans: block.querySelectorAll("[data-transcript-id]").length,
    }));
    const locatedBlock = document.querySelector(".workspace-content-transcript .transcript-visual-block.located");
    const fab = document.querySelector(".episode-ask-fab");
    const fabRect = fab?.getBoundingClientRect();
    const fabHit = fabRect ? document.elementFromPoint(fabRect.x + fabRect.width / 2, fabRect.y + fabRect.height / 2) : null;
    const sortedVisualWords = visualRows.map((row) => row.words).sort((left, right) => left - right);
    const visualPercentile = (fraction) => sortedVisualWords[Math.min(sortedVisualWords.length - 1, Math.floor((sortedVisualWords.length - 1) * fraction))] || 0;
    return {
      url: location.href,
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      aiTrigger: { exists: Boolean(fab), ownsHit: Boolean(fab && fabHit && fab.contains(fabHit)), rect: fabRect?.toJSON() },
      iframeCount: document.querySelectorAll("iframe[data-youtube-test-surface='true']").length,
      playerInstanceId: document.querySelector("iframe[data-youtube-test-surface='true']")?.dataset.youtubeTestInstance || "",
      playerCreateCount: window.__youtubeTestStats?.created || 0,
      playerDestroyCount: window.__youtubeTestStats?.destroyed || 0,
      globalPlayer: rect(".global-player"),
      compactVideo: rect(".compact-youtube-player"),
      expandedPlayer: rect(".expanded-player"),
      expandedVideo: rect(".expanded-player .expanded-youtube-player"),
      workspaceCard: rect(".workspace-player-card"),
      workspaceVideo: rect(".workspace-player-card .expanded-youtube-player"),
      videoPressed: document.querySelector(".compact-player-video-toggle")?.getAttribute("aria-pressed") || "",
      audioSrc: document.querySelector("audio")?.getAttribute("src") || "",
      audioPaused: document.querySelector("audio")?.paused ?? true,
      playerSeconds: window.__youtubeTestPlayer?.currentTime() || 0,
      playerPlaying: window.__youtubeTestPlayer?.playing ?? false,
      workspaceTabCount: document.querySelectorAll(".workspace-tabs [role='tab']").length,
      transcriptSelected: document.querySelector(".workspace-tabs [role='tab']:has(svg.lucide-captions)")?.getAttribute("aria-selected") || "",
      transcriptCount: document.querySelectorAll(".workspace-content-transcript .sentence-transcript").length,
      transcriptTurnCount: visualRows.length,
      timedSpanCount: document.querySelectorAll(".workspace-content-transcript [data-transcript-id]").length,
      visualTimeCount: document.querySelectorAll(".workspace-content-transcript .transcript-turn-time").length,
      visualWordStats: sortedVisualWords.length ? {
        min: sortedVisualWords[0],
        p25: visualPercentile(.25),
        median: visualPercentile(.5),
        p75: visualPercentile(.75),
        p90: visualPercentile(.9),
        max: sortedVisualWords.at(-1),
      } : null,
      microBlocksWithoutSpeaker: visualRows.filter((row) => row.words <= 5 && !row.speaker).length,
      emptyVisualBlocks: visualRows.filter((row) => row.spans === 0).length,
      speakerHeadingCount: document.querySelectorAll(".workspace-content-transcript .transcript-speaker-heading").length,
      turnsWithRepeatedSpeakerHeadings: Array.from(document.querySelectorAll(".workspace-content-transcript .transcript-turn")).filter((turn) => turn.querySelectorAll(".transcript-speaker-heading").length > 1).length,
      locatedId: Number(locatedBlock?.getAttribute("data-located-sentence-id") || 0),
      activeId: Number(document.querySelector(".workspace-content-transcript [data-transcript-id].active")?.getAttribute("data-transcript-id") || 0),
      activeSentence: rect(".workspace-content-transcript [data-transcript-id].active"),
      followLocator: rect(".workspace-content-transcript .transcript-follow-locator"),
      followToast: document.querySelector(".workspace-content-transcript .transcript-follow-toast")?.textContent?.trim() || "",
      stickyNav: rect(".episode-sticky-nav"),
      transcriptScroll: rect(".episode-layout.is-split .episode-workspace"),
      transcriptScrollTop: transcriptScroll?.scrollTop || 0,
    };
  });
}

async function runViewport(browser, fixture, viewport) {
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
  await installYouTubeStub(context);
  const page = await context.newPage();
  const failures = [];
  const runtimeErrors = [];
  const mutationRequests = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (request.method() !== "GET" && /\/(?:process|asr|ai)(?:\/|$)/i.test(pathname)) mutationRequests.push({ method: request.method(), pathname });
  });
  await page.route(new RegExp(`/api/episodes/${youtubeEpisodeId}(?:\\?.*)?$`), async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(fixture) });
      return;
    }
    await route.continue();
  });
  await page.route("**/api/episodes/*/state", async (route) => {
    if (route.request().method() === "PUT") {
      await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
      return;
    }
    await route.continue();
  });

  try {
    await page.goto(`${baseUrl}/dashboard/episodes/${youtubeEpisodeId}`, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.locator(".episode-primary-actions .play-button").click();
    await page.locator(".compact-youtube-player iframe").waitFor({ state: "attached", timeout: 10_000 });
    await page.waitForTimeout(550);
    const compact = await readState(page);
    if (!compact.globalPlayer || !compact.compactVideo || compact.iframeCount !== 1) failures.push(`compact YouTube surface is incomplete: ${JSON.stringify(compact)}`);
    if (viewport.width < 1024 && (!compact.aiTrigger.exists || compact.aiTrigger.ownsHit)) failures.push(`mobile AI trigger paints above visible video: ${JSON.stringify(compact.aiTrigger)}`);
    if (compact.audioSrc || !compact.audioPaused) failures.push(`YouTube leaked into the audio element: ${JSON.stringify({ src: compact.audioSrc, paused: compact.audioPaused })}`);
    if (viewport.width >= 1024 && compact.globalPlayer && compact.compactVideo && (!closeEnough(compact.globalPlayer.width, 768) || !closeEnough(compact.compactVideo.height, 279))) failures.push(`desktop compact video geometry differs: ${JSON.stringify({ player: compact.globalPlayer, video: compact.compactVideo })}`);

    await page.getByRole("button", { name: /隐藏视频|Hide video/i }).click();
    await page.waitForTimeout(650);
    const hidden = await readState(page);
    if (!hidden.compactVideo || hidden.compactVideo.display !== "none" || hidden.compactVideo.width !== 0 || hidden.videoPressed !== "false") failures.push(`video toggle did not hide only the visual surface: ${JSON.stringify(hidden)}`);
    if (viewport.width < 1024 && !hidden.aiTrigger.ownsHit) failures.push(`hidden video did not restore the AI trigger: ${JSON.stringify(hidden.aiTrigger)}`);
    if (hidden.playerSeconds <= compact.playerSeconds + 0.3 || !hidden.playerPlaying) failures.push(`hidden video stopped or reset playback: ${JSON.stringify({ before: compact.playerSeconds, after: hidden.playerSeconds, playing: hidden.playerPlaying })}`);
    await page.getByRole("button", { name: /显示视频|Show video/i }).click();
    await page.waitForTimeout(80);
    const shown = await readState(page);
    if (!shown.compactVideo || shown.compactVideo.display === "none" || shown.iframeCount !== 1 || shown.videoPressed !== "true") failures.push(`video toggle did not restore the same surface: ${JSON.stringify(shown)}`);

    await page.locator(".compact-player-title").click();
    await page.locator(".expanded-player").waitFor({ state: "visible" });
    const expanded = await readState(page);
    if (!expanded.expandedPlayer || !expanded.expandedVideo || expanded.iframeCount !== 1) failures.push(`expanded YouTube surface is incomplete: ${JSON.stringify(expanded)}`);
    if (viewport.width < 1024 && expanded.aiTrigger.ownsHit) failures.push("mobile AI trigger paints above expanded video");
    if (expanded.playerInstanceId !== shown.playerInstanceId || expanded.playerCreateCount !== shown.playerCreateCount || expanded.playerDestroyCount !== shown.playerDestroyCount) failures.push(`compact to expanded replaced the YouTube player instance: ${JSON.stringify({shown, expanded})}`);
    if (!expanded.playerPlaying || expanded.playerSeconds <= shown.playerSeconds) failures.push(`compact to expanded interrupted playback time: ${JSON.stringify({shown: {seconds: shown.playerSeconds, playing: shown.playerPlaying}, expanded: {seconds: expanded.playerSeconds, playing: expanded.playerPlaying}})}`);
    if (viewport.width > 1023 && (!closeEnough(expanded.expandedPlayer.width, 768) || !closeEnough(expanded.expandedPlayer.height, 519) || !closeEnough(expanded.expandedVideo.height, 279))) failures.push(`desktop expanded geometry differs: ${JSON.stringify({ player: expanded.expandedPlayer, video: expanded.expandedVideo })}`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-expanded.png`), fullPage: false });

    await page.getByRole("button", { name: /收起播放器|Collapse player/i }).click();
    await page.locator(".global-player").waitFor({ state: "visible" });
    await page.waitForTimeout(350);
    const collapsed = await readState(page);
    if (!collapsed.compactVideo || collapsed.iframeCount !== 1) failures.push(`collapsed YouTube surface is incomplete: ${JSON.stringify(collapsed)}`);
    if (collapsed.playerInstanceId !== expanded.playerInstanceId || collapsed.playerCreateCount !== expanded.playerCreateCount || collapsed.playerDestroyCount !== expanded.playerDestroyCount) failures.push(`expanded to compact replaced the YouTube player instance: ${JSON.stringify({expanded, collapsed})}`);
    if (!collapsed.playerPlaying || collapsed.playerSeconds <= expanded.playerSeconds + 0.2) failures.push(`expanded to compact interrupted playback time: ${JSON.stringify({expanded: {seconds: expanded.playerSeconds, playing: expanded.playerPlaying}, collapsed: {seconds: collapsed.playerSeconds, playing: collapsed.playerPlaying}})}`);
    const playerSplit = page.locator(".workspace-view-controls button").last();
    if (await playerSplit.isVisible()) await playerSplit.click();
    else await playerSplit.evaluate((element) => element.click());
    await page.locator(".workspace-player-card iframe").waitFor({ state: "attached", timeout: 10_000 });
    await page.waitForTimeout(120);
    const split = await readState(page);
    if (!split.workspaceCard || !split.workspaceVideo || split.iframeCount !== 1 || (split.globalPlayer && split.globalPlayer.display !== "none")) failures.push(`player split does not have exactly one video owner: ${JSON.stringify(split)}`);
    if (split.playerInstanceId !== collapsed.playerInstanceId || split.playerCreateCount !== collapsed.playerCreateCount || split.playerDestroyCount !== collapsed.playerDestroyCount) failures.push(`compact to player split replaced the YouTube player instance: ${JSON.stringify({collapsed, split})}`);
    if (!split.playerPlaying || split.playerSeconds <= collapsed.playerSeconds + 0.05) failures.push(`compact to player split interrupted playback time: ${JSON.stringify({collapsed: {seconds: collapsed.playerSeconds, playing: collapsed.playerPlaying}, split: {seconds: split.playerSeconds, playing: split.playerPlaying}})}`);
    if (split.workspaceTabCount !== 7) failures.push(`player split removed Transcript from its seven tabs: ${split.workspaceTabCount}`);
    if (split.scrollWidth - split.clientWidth > 0.5) failures.push(`player split has ${split.scrollWidth - split.clientWidth}px horizontal overflow`);
    if (viewport.width > 1180 && split.workspaceCard && (!closeEnough(split.workspaceCard.y, 48) || !closeEnough(split.workspaceCard.width, split.workspaceVideo.width + 2))) failures.push(`wide player-split card geometry differs: ${JSON.stringify({ card: split.workspaceCard, video: split.workspaceVideo })}`);

    const transcriptTab = page.locator(".workspace-tabs [role='tab']:has(svg.lucide-captions)");
    if (viewport.width > 1180 && await transcriptTab.isVisible()) await transcriptTab.click();
    else await transcriptTab.evaluate((element) => element.click());
    await page.locator(".workspace-content-transcript .sentence-transcript").waitFor({ state: "attached" });
    const transcript = await readState(page);
    if (!transcript.workspaceCard || transcript.iframeCount !== 1 || transcript.transcriptCount !== 1 || transcript.transcriptSelected !== "true") failures.push(`left Transcript unmounted the video player: ${JSON.stringify(transcript)}`);
    if (transcript.timedSpanCount !== fixture.sentences.length) failures.push(`Transcript lost canonical timed spans: ${JSON.stringify({expected: fixture.sentences.length, actual: transcript.timedSpanCount})}`);
    if (!(transcript.visualTimeCount > 0 && transcript.visualTimeCount === transcript.transcriptTurnCount && transcript.visualTimeCount < transcript.timedSpanCount)) failures.push(`visual blocks were not separated from timed spans: ${JSON.stringify({spans: transcript.timedSpanCount, blocks: transcript.transcriptTurnCount, times: transcript.visualTimeCount})}`);
    if (transcript.microBlocksWithoutSpeaker || transcript.emptyVisualBlocks) failures.push(`visual grouping emitted an empty or speakerless micro block: ${JSON.stringify({micro: transcript.microBlocksWithoutSpeaker, empty: transcript.emptyVisualBlocks, stats: transcript.visualWordStats})}`);
    if (!transcript.visualWordStats || transcript.visualWordStats.max > 55 || transcript.visualWordStats.p75 < 30) failures.push(`visual block reading density differs from the reference envelope: ${JSON.stringify(transcript.visualWordStats)}`);
    if (transcript.speakerHeadingCount > transcript.transcriptTurnCount || transcript.turnsWithRepeatedSpeakerHeadings) failures.push(`continuous speaker turns repeat their speaker heading: ${JSON.stringify({turns: transcript.transcriptTurnCount, headings: transcript.speakerHeadingCount, repeated: transcript.turnsWithRepeatedSpeakerHeadings})}`);

    const turnButton = page.locator(".workspace-content-transcript .transcript-turn-time").nth(Math.min(1, await page.locator(".workspace-content-transcript .transcript-turn-time").count() - 1));
    const seekLabel = await turnButton.getAttribute("aria-label") || "";
    const seekMatch = seekLabel.match(/(\d+):(\d+)/);
    const expectedSeek = seekMatch ? Number(seekMatch[1]) * 60 + Number(seekMatch[2]) : 0;
    const seekSentence = fixture.sentences.find((sentence) => closeEnough(sentence.start_seconds, expectedSeek, 0.51));
    await page.evaluate(() => window.__youtubeTestPlayer?.pauseVideo());
    if (viewport.width > 1180) await turnButton.click();
    else await turnButton.evaluate((element) => element.click());
    if (seekSentence) {
      await page.waitForFunction((id) => Number(document.querySelector(".workspace-content-transcript [data-transcript-id].active")?.getAttribute("data-transcript-id") || 0) === id, seekSentence.id);
    }
    const afterSeek = await readState(page);
    if (!closeEnough(afterSeek.playerSeconds, expectedSeek, 1.25)) failures.push(`Transcript timestamp did not seek video: ${JSON.stringify({ label: seekLabel, expectedSeek, actual: afterSeek.playerSeconds })}`);
    if (!seekSentence || afterSeek.activeId !== seekSentence.id) failures.push(`Transcript seek did not activate only the selected sentence: ${JSON.stringify({expected: seekSentence?.id || 0, actual: afterSeek.activeId})}`);

    const sentenceCandidates = fixture.sentences.filter((sentence) => sentence.kind === "sentence");
    const seekSentenceIndex = sentenceCandidates.findIndex((sentence) => sentence.id === afterSeek.activeId);
    const advanceIndex = sentenceCandidates.findIndex((sentence, index) => (
      index > seekSentenceIndex
      && index < sentenceCandidates.length - 1
      && sentenceCandidates[index + 1].start_seconds - sentence.start_seconds > 1.5
    ));
    if (advanceIndex >= 0) {
      const advanceSentence = sentenceCandidates[advanceIndex];
      await page.evaluate((seconds) => {
        window.__youtubeTestPlayer?.seekTo(seconds);
        window.__youtubeTestPlayer?.playVideo();
      }, advanceSentence.start_seconds + 0.05);
      await page.waitForFunction((id) => Number(document.querySelector(".workspace-content-transcript [data-transcript-id].active")?.getAttribute("data-transcript-id") || 0) === id, advanceSentence.id);
      const advancedState = await readState(page);
      if (advancedState.activeId !== advanceSentence.id || advancedState.activeId === afterSeek.activeId) failures.push(`playback time did not advance the sentence-level active state: ${JSON.stringify({expected: advanceSentence.id, actual: advancedState.activeId, prior: afterSeek.activeId})}`);
    }

    const summaryTab = page.locator(".workspace-tabs [role='tab']").first();
    if (viewport.width > 1180 && await summaryTab.isVisible()) await summaryTab.click();
    else await summaryTab.evaluate((element) => element.click());
    const beforeLocate = await readState(page);
    await page.locator(".workspace-player-card .expanded-player-secondary-controls button").filter({ hasText: /逐字稿|Transcript/i }).click();
    await page.waitForTimeout(120);
    const located = await readState(page);
    const expectedLocated = nearestSentence(fixture.sentences, beforeLocate.playerSeconds);
    if (!located.workspaceCard || located.iframeCount !== 1 || located.transcriptSelected !== "true" || located.transcriptCount !== 1) failures.push(`right Transcript changed video ownership: ${JSON.stringify(located)}`);
    if (located.playerInstanceId !== split.playerInstanceId || located.playerCreateCount !== split.playerCreateCount || located.playerDestroyCount !== split.playerDestroyCount) failures.push(`right Transcript replaced the player-split YouTube instance: ${JSON.stringify({split, located})}`);
    if (!expectedLocated || located.locatedId !== expectedLocated.id) failures.push(`right Transcript did not locate video time ${beforeLocate.playerSeconds}: ${JSON.stringify({ expected: expectedLocated?.id || 0, actual: located.locatedId })}`);

    let unfollowed = null;
    if (viewport.width > 1180) {
      await page.locator(".episode-layout.is-split .episode-workspace").evaluate((element) => {
        element.scrollTop = element.scrollHeight;
        element.dispatchEvent(new WheelEvent("wheel", { deltaY: 500, bubbles: true }));
      });
      await page.waitForTimeout(100);
      unfollowed = await readState(page);
      if (!unfollowed.followLocator) failures.push(`manual transcript scroll did not expose restore-follow control: ${JSON.stringify(unfollowed)}`);
      if (unfollowed.followLocator) {
        await page.locator(".workspace-content-transcript .transcript-follow-locator").click();
        await page.waitForFunction(() => {
          const active = document.querySelector(".workspace-content-transcript [data-transcript-id].active")?.getBoundingClientRect();
          const scroll = document.querySelector(".episode-layout.is-split .episode-workspace")?.getBoundingClientRect();
          const sticky = document.querySelector(".episode-sticky-nav")?.getBoundingClientRect();
          return Boolean(active && scroll && sticky && active.top >= sticky.bottom + 60 && active.bottom < scroll.bottom);
        }, null, { timeout: 5_000 });
        const restored = await readState(page);
        if (!/同步|Sync/i.test(restored.followToast)) failures.push(`restore-follow did not confirm synchronization: ${JSON.stringify(restored)}`);
        if (!restored.activeSentence || !restored.transcriptScroll || !restored.stickyNav || restored.activeSentence.y < restored.stickyNav.bottom + 60 || restored.activeSentence.bottom >= restored.transcriptScroll.bottom) failures.push(`restore-follow did not return the active sentence to the safe transcript reading area: ${JSON.stringify({active: restored.activeSentence, sticky: restored.stickyNav, scroll: restored.transcriptScroll, scrollTop: restored.transcriptScrollTop})}`);
        if (restored.transcriptScrollTop >= unfollowed.transcriptScrollTop) failures.push(`restore-follow did not move away from the user's end-of-transcript position: ${JSON.stringify({before: unfollowed.transcriptScrollTop, after: restored.transcriptScrollTop})}`);
      }
    }
    await page.screenshot({ path: join(outputDir, `${viewport.name}-player-transcript.png`), fullPage: false });

    if (mutationRequests.length) failures.push(`video/transcript flow triggered paid processing: ${JSON.stringify(mutationRequests)}`);
    if (runtimeErrors.length) failures.push(`runtime errors: ${JSON.stringify(runtimeErrors)}`);
    return { viewport, compact, hidden, shown, expanded, collapsed, split, transcript, afterSeek, located, unfollowed, mutationRequests, runtimeErrors, failures };
  } catch (error) {
    failures.push(error instanceof Error ? error.stack || error.message : String(error));
    return { viewport, mutationRequests, runtimeErrors, failures };
  } finally {
    await context.unrouteAll({ behavior: "ignoreErrors" });
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const [youtubeDetail, transcriptDetail] = await Promise.all([
  fetchJson(`/api/episodes/${youtubeEpisodeId}`),
  fetchJson(`/api/episodes/${transcriptEpisodeId}`),
]);
if (youtubeDetail.media?.kind !== "youtube" || !youtubeDetail.media?.youtube_video_id) throw new Error(`Episode ${youtubeEpisodeId} is not a YouTube episode.`);
if (!transcriptDetail.quality?.workspace_ready || !transcriptDetail.sentences?.length) throw new Error(`Episode ${transcriptEpisodeId} is not a processed transcript fixture.`);
const fixture = {
  ...transcriptDetail,
  episode: { ...transcriptDetail.episode, ...youtubeDetail.episode },
  state: {
    ...(transcriptDetail.state || {}),
    episode_id: youtubeEpisodeId,
    play_position_seconds: 0,
  },
  title: youtubeDetail.title,
  description: youtubeDetail.description,
  podcast_title: youtubeDetail.podcast_title,
  podcast_image_url: youtubeDetail.podcast_image_url,
  original_url: youtubeDetail.original_url,
  source_type: youtubeDetail.source_type,
  media: youtubeDetail.media,
  quality: { ...transcriptDetail.quality, can_stream: true, workspace_ready: true },
};
const browser = await chromium.launch({ executablePath: browserPath, headless: true });
const results = [];
try {
  for (const viewport of viewports) {
    results.push(await runViewport(browser, fixture, viewport));
    writeFileSync(join(outputDir, "report.json"), JSON.stringify({ baseUrl, youtubeEpisodeId, transcriptEpisodeId, viewports, results }, null, 2));
  }
} finally {
  await browser.close();
}
const report = { baseUrl, youtubeEpisodeId, transcriptEpisodeId, viewports, results };
writeFileSync(join(outputDir, "report.json"), JSON.stringify(report, null, 2));
const failures = results.flatMap((result) => result.failures.map((failure) => `${result.viewport.name}: ${failure}`));
console.log(JSON.stringify({ outputDir, youtubeEpisodeId, transcriptEpisodeId, viewports: results.length, failures }, null, 2));
if (failures.length) process.exitCode = 1;
