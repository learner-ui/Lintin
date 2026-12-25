#!/usr/bin/env node

import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const labRoot = resolve(scriptDir, "..");
const specSource = join(labRoot, "artifacts", "2026-08-31T-episode-player-fidelity-continue", "behavior-spec.md");
const outputDir = join(labRoot, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-episode-load-performance`);
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const apiOrigin = process.env.UI_LAB_API_ORIGIN ? new URL(process.env.UI_LAB_API_ORIGIN).origin : null;
const localHost = new URL(baseUrl).hostname;

const defaultEpisodes = [
  { id: 3963, label: "short-cjk" },
  { id: 3880, label: "long-latin" },
  { id: 682, label: "long-cjk" },
];
const requestedEpisodeIds = (process.env.UI_LAB_EPISODES || "")
  .split(",")
  .map((value) => Number(value.trim()))
  .filter((value) => Number.isInteger(value) && value > 0);
const episodes = requestedEpisodeIds.length
  ? requestedEpisodeIds.map((id) => ({ id, label: `episode-${id}` }))
  : defaultEpisodes;

const viewports = [
  { name: "phone-320", width: 320, height: 720, hasTouch: true, isMobile: true },
  { name: "phone-390", width: 390, height: 844, hasTouch: true, isMobile: true },
  { name: "tablet-768", width: 768, height: 1024, hasTouch: true, isMobile: false },
  { name: "desktop-1024", width: 1024, height: 768, hasTouch: false, isMobile: false },
  { name: "desktop-1440", width: 1440, height: 900, hasTouch: false, isMobile: false },
];

const delay = (milliseconds) => new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));
const elapsed = (started) => Number((Number(process.hrtime.bigint() - started) / 1e6).toFixed(1));

function exactPath(id) {
  return `/api/episodes/${id}`;
}

function isEpisodeRequest(item, id, suffix = "") {
  return item.method === "GET" && item.path === `${exactPath(id)}${suffix}`;
}

function captureDom() {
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
  const visible = (selector) => isVisible(document.querySelector(selector));
  const root = document.querySelector(".episode-workspace:not(.episode-workspace-loading)");
  const transcript = [...document.querySelectorAll(".workspace-content-transcript, .workspace-side-panel .transcript-variant-panel")]
    .find((element) => isVisible(element) && element.querySelector(".transcript-turn"))
    || null;
  const sentenceNodes = transcript?.querySelectorAll("[data-transcript-id]") || [];
  const visualBlocks = transcript?.querySelectorAll(".transcript-turn") || [];
  const text = transcript?.textContent || "";
  const paintEntries = performance.getEntriesByType("paint");
  return {
    loadingVisible: visible(".episode-workspace-loading"),
    heroVisible: visible(".episode-hero:not(.episode-loading-hero)"),
    workspaceVisible: visible(".episode-workspace:not(.episode-workspace-loading)"),
    tabsVisible: visible(".workspace-tabs"),
    firstTranscriptVisible: Boolean(transcript && isVisible(transcript.querySelector(".transcript-turn"))),
    visualBlocks: visualBlocks.length,
    sentenceNodes: sentenceNodes.length,
    transcriptTextChars: text.length,
    rootScrollHeight: root?.scrollHeight ?? null,
    transcriptScrollHeight: transcript?.scrollHeight ?? null,
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    visualWidth: window.visualViewport?.width ?? window.innerWidth,
    paints: Object.fromEntries(paintEntries.map((entry) => [entry.name, Number(entry.startTime.toFixed(1))])),
  };
}

async function fetchPayloadStats(id) {
  const started = process.hrtime.bigint();
  const responseOrigin = apiOrigin || baseUrl;
  const response = await fetch(`${responseOrigin}/api/episodes/${id}?include_related=false`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const body = new TextDecoder().decode(bytes);
  let payload = null;
  try {
    payload = JSON.parse(body);
  } catch {
    // The status and byte count below still make a malformed response visible.
  }
  return {
    status: response.status,
    elapsedMs: Number((Number(process.hrtime.bigint() - started) / 1e6).toFixed(1)),
    bytes: bytes.byteLength,
    sections: payload?.sections?.length ?? null,
    segments: payload?.segments?.length ?? null,
    sentences: payload?.sentences?.length ?? null,
    markdownChars: payload?.transcript_markdown?.length ?? null,
  };
}

function attachNetworkAudit(page, started, id) {
  const requests = [];
  const byRequest = new Map();
  const externalRequests = [];
  const mutations = [];
  const consoleErrors = [];
  const record = (request) => {
    const url = new URL(request.url());
    const at = elapsed(started);
    if (["http:", "https:"].includes(url.protocol) && url.hostname !== localHost && url.hostname !== "127.0.0.1" && url.hostname !== "localhost" && url.hostname !== "::1") {
      externalRequests.push({ method: request.method(), resourceType: request.resourceType(), origin: url.origin, path: url.pathname });
      return;
    }
    if (request.method() !== "GET" && !url.pathname.startsWith("/__nextjs_")) {
      mutations.push({ method: request.method(), path: url.pathname });
    }
    if (!url.pathname.startsWith("/api/")) return;
    const item = {
      method: request.method(),
      path: url.pathname,
      search: url.search,
      startMs: at,
      responseMs: null,
      endMs: null,
      status: null,
      contentLength: null,
      failure: null,
    };
    requests.push(item);
    byRequest.set(request, item);
  };
  page.on("request", record);
  page.on("response", (response) => {
    const item = byRequest.get(response.request());
    if (!item) return;
    item.responseMs = elapsed(started);
    item.status = response.status();
    const length = response.headers()["content-length"];
    item.contentLength = length ? Number(length) : null;
  });
  page.on("requestfinished", (request) => {
    const item = byRequest.get(request);
    if (item) item.endMs = elapsed(started);
  });
  page.on("requestfailed", (request) => {
    const item = byRequest.get(request);
    if (!item) return;
    item.endMs = elapsed(started);
    item.failure = request.failure()?.errorText || "failed";
  });
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  return { requests, externalRequests, mutations, consoleErrors, byRequest, id };
}

async function waitForTranscript(page, started) {
  const marks = {};
  let previousSignature = null;
  let stableSamples = 0;
  let lastState = null;
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const state = await page.evaluate(captureDom);
    lastState = state;
    for (const [name, value] of Object.entries({
      loading: state.loadingVisible,
      hero: state.heroVisible,
      workspace: state.workspaceVisible,
      tabs: state.tabsVisible,
      firstTranscript: state.firstTranscriptVisible,
    })) {
      if (value && marks[name] === undefined) marks[name] = elapsed(started);
    }
    const signature = state.firstTranscriptVisible
      ? [state.visualBlocks, state.sentenceNodes, state.transcriptTextChars, state.rootScrollHeight].join(":")
      : null;
    if (signature && signature === previousSignature) stableSamples += 1;
    else stableSamples = 0;
    previousSignature = signature;
    if (stableSamples >= 4) {
      marks.transcriptStable = elapsed(started);
      return { marks, state, timedOut: false };
    }
    await delay(25);
  }
  return { marks, state: lastState, timedOut: true };
}

async function waitForRelated(requests, id) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const related = requests.find((item) => isEpisodeRequest(item, id, "/related"));
    if (related && related.endMs !== null) return;
    await delay(25);
  }
}

function requestSummary(requests, id) {
  return requests
    .filter((item) => item.path === "/api/episodes" || item.path.startsWith(exactPath(id)))
    .map(({ method, path, search, startMs, responseMs, endMs, status, contentLength, failure }) => ({
      method,
      path,
      search,
      startMs,
      responseMs,
      endMs,
      status,
      contentLength,
      failure,
    }));
}

async function exerciseViewState(page, requests, id) {
  const detailBefore = requests.filter((item) => isEpisodeRequest(item, id)).length;
  const tabs = page.locator('.workspace-tabs [role="tab"]');
  await tabs.nth(0).click();
  await delay(100);
  await tabs.nth(2).click();
  await page.locator(".workspace-content-transcript .transcript-turn, .workspace-side-panel .transcript-turn").first().waitFor({ state: "visible", timeout: 30_000 });
  const splitButton = page.locator('.workspace-view-controls button').nth(1);
  await splitButton.click();
  await page.waitForFunction(() => new URL(window.location.href).searchParams.get("layout") === "transcript", null, { timeout: 30_000 });
  await delay(200);
  const detailAfter = requests.filter((item) => isEpisodeRequest(item, id)).length;
  return {
    detailBefore,
    detailAfter,
    addedDetailRequests: detailAfter - detailBefore,
    mutationRequests: requests.filter((item) => item.method !== "GET"),
    url: await page.url(),
    splitPanelVisible: await page.locator(".workspace-side-panel").count() > 0,
  };
}

async function runCase(browser, episode, viewport, query, { exercise = false, screenshot = false } = {}) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    hasTouch: viewport.hasTouch,
    isMobile: viewport.isMobile,
  });
  const page = await context.newPage();
  if (apiOrigin) {
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const requestUrl = new URL(request.url());
      if (request.method() !== "GET") {
        await route.abort("blockedbyclient");
        return;
      }
      const response = await fetch(`${apiOrigin}${requestUrl.pathname}${requestUrl.search}`);
      const body = Buffer.from(await response.arrayBuffer());
      await route.fulfill({
        status: response.status,
        headers: { "content-type": response.headers.get("content-type") || "application/json" },
        body,
      });
    });
  }
  const started = process.hrtime.bigint();
  const audit = attachNetworkAudit(page, started, episode.id);
  const navigationStart = elapsed(started);
  await page.goto(`${baseUrl}/dashboard/episodes/${episode.id}${query}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
  const navigationDone = elapsed(started);
  const loaded = await waitForTranscript(page, started);
  await waitForRelated(audit.requests, episode.id);
  const finalState = await page.evaluate(captureDom);
  const payload = await fetchPayloadStats(episode.id);
  const viewState = exercise ? await exerciseViewState(page, audit.requests, episode.id) : null;
  if (screenshot) await page.screenshot({ path: join(outputDir, `${episode.id}-${viewport.name}.png`), fullPage: false });
  const related = audit.requests.find((item) => isEpisodeRequest(item, episode.id, "/related"));
  const result = {
    episode: { id: episode.id, label: episode.label },
    viewport,
    query,
    timing: {
      navigationStart,
      navigationDone,
      ...loaded.marks,
      completed: elapsed(started),
      firstPaint: finalState.paints["first-paint"] ?? null,
      firstContentfulPaint: finalState.paints["first-contentful-paint"] ?? null,
    },
    payload,
    state: loaded.state,
    finalState,
    relatedStartedAfterWorkspace: Boolean(related && loaded.marks.workspace !== undefined && related.startMs >= loaded.marks.workspace - 25),
    requests: requestSummary(audit.requests, episode.id),
    externalRequests: audit.externalRequests,
    mutations: audit.mutations,
    consoleErrors: audit.consoleErrors,
    viewState,
  };
  await context.close();
  return result;
}

function validate(result) {
  const failures = [];
  const detail = result.requests.filter((item) => isEpisodeRequest(item, result.episode.id));
  const processing = result.requests.filter((item) => isEpisodeRequest(item, result.episode.id, "/processing"));
  const related = result.requests.filter((item) => isEpisodeRequest(item, result.episode.id, "/related"));
  if (result.payload.status !== 200) failures.push(`detail status ${result.payload.status}`);
  if (detail.length !== 1 || !detail[0].search.includes("include_related=false")) failures.push(`expected one fast detail request, got ${JSON.stringify(detail)}`);
  if (processing.length !== 1) failures.push(`expected one processing request, got ${processing.length}`);
  if (related.length !== 1) failures.push(`expected one related request, got ${related.length}`);
  if (result.timing.workspace === undefined || result.timing.hero === undefined || result.timing.firstTranscript === undefined) failures.push("usable hero/workspace/transcript did not mount");
  if (result.timing.transcriptStable === undefined || result.timing.transcriptStable > 120_000) failures.push("transcript did not reach a stable mounted state");
  if (result.payload.sentences !== result.finalState.sentenceNodes) failures.push(`transcript sentence count mismatch: API ${result.payload.sentences}, DOM ${result.finalState.sentenceNodes}`);
  if (!result.relatedStartedAfterWorkspace) failures.push("related request started before usable workspace");
  if (result.finalState.scrollWidth !== result.finalState.clientWidth) failures.push(`horizontal overflow ${result.finalState.scrollWidth - result.finalState.clientWidth}px`);
  if (result.mutations.length) failures.push(`mutation requests ${JSON.stringify(result.mutations)}`);
  if (result.externalRequests.some((item) => item.resourceType !== "image" && item.resourceType !== "favicon")) failures.push(`unexpected external requests ${JSON.stringify(result.externalRequests)}`);
  if (result.consoleErrors.length) failures.push(`console errors ${JSON.stringify(result.consoleErrors)}`);
  if (result.viewState && result.viewState.addedDetailRequests !== 0) failures.push(`view-only interaction added ${result.viewState.addedDetailRequests} detail requests`);
  return { ...result, passed: failures.length === 0, failures };
}

mkdirSync(outputDir, { recursive: true });
if (existsSync(specSource)) copyFileSync(specSource, join(outputDir, "behavior-spec.md"));
writeFileSync(join(outputDir, "reference-notes.md"), `# Episode load performance notes\n\n- Current live Podwise geometry is not recorded in this run because Chrome tab control timed out after tab discovery.\n- Local observations are labeled as candidate evidence only; this matrix does not claim Podwise equivalence.\n- The matrix reads counts and geometry but never stores transcript text, browser storage, credentials, or response bodies.\n`);

const browser = await chromium.launch({ headless: true, channel: process.env.UI_LAB_BROWSER_CHANNEL || "chrome" });
const results = [];
try {
  for (const viewport of viewports) {
    for (const episode of episodes) {
      const result = validate(await runCase(browser, episode, viewport, "?tab=transcript", {
        exercise: episode.id === 682 && viewport.name === "desktop-1440",
        screenshot: episode.id === 682 && ["phone-390", "desktop-1440"].includes(viewport.name),
      }));
      results.push(result);
      console.log(JSON.stringify({
        episode: episode.id,
        viewport: viewport.name,
        passed: result.passed,
        failures: result.failures,
        timing: result.timing,
        counts: {
          payloadSentences: result.payload.sentences,
          domSentences: result.finalState.sentenceNodes,
          visualBlocks: result.finalState.visualBlocks,
        },
      }));
    }
  }
  const viewStateEpisode = episodes.find((episode) => episode.id === 682) || episodes.at(-1);
  for (const query of ["?tab=transcript&t=42", "?tab=transcript&locate=42", "?tab=transcript&layout=transcript"]) {
    const result = validate(await runCase(browser, viewStateEpisode, viewports[4], query));
    results.push(result);
    console.log(JSON.stringify({ episode: viewStateEpisode.id, viewport: viewports[4].name, query, passed: result.passed, failures: result.failures }));
  }
} finally {
  await browser.close();
}

const report = {
  generatedAt: new Date().toISOString(),
  baseUrl,
  apiOrigin,
  episodes,
  fixture: "real local read-only episode detail responses; no protected data is written",
  passed: results.every((result) => result.passed),
  results,
};
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
writeFileSync(join(outputDir, "verification.md"), `# Verification\n\n- Scenarios: ${results.length}\n- Passed: ${results.filter((result) => result.passed).length}\n- Failed: ${results.filter((result) => !result.passed).length}\n- Detail/processing/related request counts, transcript completeness, view-only navigation, overflow, external requests, console errors, and mutation boundaries are recorded in report.json.\n`);
console.log(`Episode load performance matrix ${report.passed ? "passed" : "failed"} ${results.filter((result) => result.passed).length}/${results.length} scenarios.`);
console.log(`Report: ${join(outputDir, "report.json")}`);
if (!report.passed) {
  for (const failure of results.flatMap((result) => result.failures.map((item) => `${result.episode.id}/${result.viewport.name}${result.query}: ${item}`))) console.error(`- ${failure}`);
  process.exitCode = 1;
}
