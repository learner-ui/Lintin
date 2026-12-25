#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const labRoot = resolve(scriptDir, "..");
const artifactRoot = join(labRoot, "artifacts");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://localhost:3000";
if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseUrl).hostname)) {
  throw new Error("Processing fixtures only run against a local server.");
}
const browserPath = process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const runStamp = new Date().toISOString().replace(/[:.]/g, "-");
const outputDir = join(artifactRoot, `${runStamp}-episode-processing-matrix`);

const viewports = [
  { name: "phone-320", width: 320, height: 700 },
  { name: "phone-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "desktop-1024", width: 1024, height: 768 },
  { name: "desktop-1440", width: 1440, height: 900 },
];

const tabs = ["摘要", "思维导图", "逐字稿", "片段", "关键词", "高亮", "节目说明"];

async function fetchJson(path) {
  const response = await fetch(new URL(path, baseUrl));
  if (!response.ok) throw new Error(`Preflight ${path} returned HTTP ${response.status}.`);
  return response.json();
}

async function resolveEpisodes() {
  const episodes = await fetchJson("/api/episodes?sort=newest&limit=100");
  let processed = null;
  let unprocessed = null;
  for (const episode of episodes) {
    const detail = await fetchJson(`/api/episodes/${encodeURIComponent(episode.id)}`);
    if (detail.quality?.workspace_ready && !processed) processed = episode;
    if (detail.quality?.workspace_ready === false && !detail.quality.has_corrected && !unprocessed) unprocessed = episode;
    if (processed && unprocessed) break;
  }
  if (!processed) throw new Error("Episode processing matrix needs one processed episode fixture.");
  if (!unprocessed) throw new Error("Episode processing matrix needs one unprocessed episode fixture.");
  return { processed, unprocessed };
}

async function processingContext(browser, viewport) {
  const context = await browser.newContext({
    viewport, deviceScaleFactor: 1, reducedMotion: "reduce",
    hasTouch: viewport.width <= 768, isMobile: viewport.width <= 390,
  });
  await context.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== new URL(baseUrl).origin) {
      return request.resourceType() === "image" ? route.continue() : route.abort();
    }
    if (url.pathname === "/api/episodes" && url.searchParams.get("state") === "history") {
      return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    }
    if (request.method() === "GET") return route.continue();
    if (request.method() === "PUT" && /\/api\/episodes\/\d+\/state$/.test(url.pathname)) {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ is_read: true }) });
    }
    return route.abort();
  });
  return context;
}

async function settle(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
  });
  await page.waitForTimeout(120);
}

function closeEnough(actual, expected, tolerance = 0.75) {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance;
}

async function readLockedTerminalState(page) {
  return page.evaluate(() => {
    const root = document.querySelector(".episode-unprocessed");
    const shownotes = root?.querySelector(".shownotes");
    const relatedHeading = document.querySelector(".related-heading");
    const shownotesRect = shownotes?.getBoundingClientRect();
    const relatedRect = relatedHeading?.getBoundingClientRect();
    return {
      rootPresent: Boolean(root),
      shownotesPresent: Boolean(shownotes),
      relatedPresent: Boolean(relatedHeading),
      terminalGap: shownotesRect && relatedRect ? relatedRect.top - shownotesRect.bottom : null,
      chatTriggerCount: document.querySelectorAll(".episode-ask-fab").length,
      chatPanelCount: document.querySelectorAll("#episode-chat-panel").length,
    };
  });
}

function checkLockedTerminalState(state, failures, label) {
  if (!state.rootPresent || !state.shownotesPresent || !state.relatedPresent) failures.push(`${label}: terminal content anchors are incomplete`);
  if (!closeEnough(state.terminalGap, 64)) failures.push(`${label}: Shownotes to Related gap is ${state.terminalGap}px instead of 64px`);
  if (state.chatTriggerCount || state.chatPanelCount) failures.push(`${label}: Episode Chat mounted before workspace readiness`);
}

async function installProcessingFixture(page, episodeId, status) {
  const running = status === "RUNNING";
  const job = {
    job_id: `ui-processing-${status.toLowerCase()}`,
    episode_id: episodeId,
    kind: "ASR_EPISODE_TRANSCRIPTION",
    status,
    stage: running ? "transcribing" : "queued",
    progress: running ? 25 : 0,
    progress_is_estimate: true,
    activity: running ? "transcribing" : "queued",
    error_message: null,
  };
  const audit = { runReads: 0, processRequests: 0, audioRequests: 0 };
  const fulfill = (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(job) });
  await page.route(`**/api/episodes/${episodeId}/processing`, fulfill);
  await page.route(`**/api/jobs/${job.job_id}`, fulfill);
  await page.route(new RegExp(`/api/episodes/${episodeId}/asr-runs(?:\\?.*)?$`), (route) => {
    audit.runReads += 1;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([{
      id: `run-${status.toLowerCase()}`,
      attempt: 1,
      purpose: "EPISODE_TRANSCRIPTION",
      provider_profile_name: "ElevenLabs Fixture",
      provider_type: "elevenlabs",
      model: "scribe_v2",
      status,
      request_outcome: status === "RUNNING" ? "accepted" : null,
      audio_duration_seconds: 640,
      network_request_performed: status === "RUNNING",
      audio_uploaded: status === "RUNNING",
      audio_sha256: "a".repeat(64),
      config_sha256: "b".repeat(64),
      created_at: "2026-08-20T12:00:00Z",
      started_at: "2026-08-20T12:00:02Z",
      processing_status: status,
      processing_stage: job.stage,
    }]) });
  });
  await page.route(`**/api/episodes/${episodeId}/process`, (route) => {
    audit.processRequests += 1;
    return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "unexpected process request" }) });
  });
  await page.route(`**/api/episodes/${episodeId}/audio`, (route) => {
    audit.audioRequests += 1;
    return route.abort();
  });
  return audit;
}

async function installProcessStartFixture(page, episodeId) {
  const profile = {
    id: 901,
    provider_type: "elevenlabs",
    display_name: "ElevenLabs Fixture",
    base_url: "https://api.elevenlabs.io/v1",
    selected_model: "scribe_v2",
    enabled: true,
    adapter_status: "available",
    capabilities: ["transcription", "word_timestamps", "segment_timestamps", "speaker_diarization"],
    active_for_tasks: ["episode_processing"],
    last_probe_at: null,
    last_probe_status: null,
    last_probe_message: null,
    builtin: true,
    credentials: [],
    ready_credential_count: 1,
  };
  const aiProvider = {
    id: 801,
    provider_name: "LLM Fixture",
    base_url: "https://example.test/v1",
    api_mode: "responses",
    reasoning_effort: "default",
    model: "summary-fixture",
    enabled: true,
    is_active: true,
    has_api_key: true,
  };
  const job = {
    job_id: "ui-processing-start",
    episode_id: episodeId,
    kind: "ASR_EPISODE_TRANSCRIPTION",
    status: "RUNNING",
    stage: "transcribing",
    progress: 0,
    progress_is_estimate: true,
    activity: "transcribing",
    started_at: new Date().toISOString(),
    error_message: null,
  };
  const audit = {
    processRequests: [],
    audioRequests: 0,
    asrPlanRequests: 0,
    aiPlanRequests: 0,
    runReads: 0,
    planState: "ready",
    job,
    jobReads: 0,
    concurrentReads: 0,
    maxConcurrentReads: 0,
    jobDelay: 0,
    failNextPoll: false,
  };
  let requested = false;
  let failFirst = true;
  await page.route("**/api/asr/providers", (route) => {
    audit.asrPlanRequests += 1;
    const nextProfile = audit.planState === "missing-asr"
      ? { ...profile, active_for_tasks: [] }
      : profile;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([nextProfile]),
    });
  });
  await page.route("**/api/ai/providers", (route) => {
    audit.aiPlanRequests += 1;
    const nextProvider = audit.planState === "missing-llm"
      ? { ...aiProvider, has_api_key: false }
      : aiProvider;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([nextProvider]),
    });
  });
  await page.route(`**/api/episodes/${episodeId}/audio`, (route) => {
    audit.audioRequests += 1;
    return route.abort();
  });
  await page.route(new RegExp(`/api/episodes/${episodeId}/asr-runs(?:\\?.*)?$`), (route) => {
    audit.runReads += 1;
    return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });
  await page.route(`**/api/episodes/${episodeId}/processing`, (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(requested ? job : null),
  }));
  await page.route(`**/api/episodes/${episodeId}/process`, async (route) => {
    const payload = route.request().postDataJSON();
    audit.processRequests.push(payload);
    const shouldFail = failFirst;
    failFirst = false;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 120));
    if (shouldFail) {
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ detail: "fixture response unavailable" }),
      });
    }
    requested = true;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ job_id: job.job_id }) });
  });
  await page.route(`**/api/jobs/${job.job_id}`, async (route) => {
    audit.jobReads += 1;
    audit.concurrentReads += 1;
    audit.maxConcurrentReads = Math.max(audit.maxConcurrentReads, audit.concurrentReads);
    const snapshot = { ...job };
    try {
      if (audit.jobDelay) await new Promise((done) => setTimeout(done, audit.jobDelay));
      if (audit.failNextPoll) {
        audit.failNextPoll = false;
        return await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "fixture progress temporarily unavailable" }) });
      }
      return await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(snapshot) });
    } finally {
      audit.concurrentReads -= 1;
    }
  });
  return audit;
}

async function readProcessingState(page) {
  return page.evaluate(() => {
    const rect = (element) => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return { x: value.x, y: value.y, width: value.width, height: value.height, top: value.top, bottom: value.bottom };
    };
    const root = document.querySelector(".episode-unprocessed-progress");
    const ring = document.querySelector(".episode-ai-loading");
    const copy = document.querySelector(".episode-unprocessed-progress-copy");
    const message = copy?.querySelector("p:first-child");
    const value = document.querySelector(".episode-unprocessed-progress-value");
    const track = document.querySelector(".episode-unprocessed-progress-track");
    const fill = track?.firstElementChild;
    const heroNotice = document.querySelector(".episode-hero > .inline-message");
    return {
      rootClass: root?.className || "",
      ring: rect(ring),
      copy: rect(copy),
      message: { rect: rect(message), text: message?.textContent?.trim() || "" },
      value: value?.textContent?.trim() || null,
      track: rect(track),
      progressNow: track?.getAttribute("aria-valuenow") || null,
      fillTransform: fill?.style.transform || null,
      fillTransition: fill ? getComputedStyle(fill).transitionDuration : null,
      fillTiming: fill ? getComputedStyle(fill).transitionTimingFunction : null,
      ringAnimation: ring ? getComputedStyle(ring).animationName : null,
      viewport: { width: innerWidth, visibleWidth: visualViewport?.width, touch: navigator.maxTouchPoints },
      heroNotice: heroNotice ? { rect: rect(heroNotice), text: heroNotice.textContent?.trim() || "" } : null,
      lockedTabs: document.querySelectorAll(".episode-sticky-nav [role=tab]").length,
      exportVisible: [...document.querySelectorAll("button")].some((button) => button.textContent?.trim() === "导出"),
      translateVisible: [...document.querySelectorAll("button")].some((button) => button.textContent?.trim() === "翻译"),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

async function runProcessingState(browser, episode, viewport, status) {
  const context = await processingContext(browser, viewport);
  const page = await context.newPage();
  const failures = [];
  try {
    const audit = await installProcessingFixture(page, episode.id, status);
    await page.goto(new URL(`/dashboard/episodes/${episode.id}`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    if (audit.runReads !== 0) failures.push(`${status}: page requested hidden run history`);
    const state = await readProcessingState(page);
    const terminal = await readLockedTerminalState(page);
    checkLockedTerminalState(terminal, failures, status);
    if (!state.rootClass.includes(status === "RUNNING" ? "is-running" : "is-pending")) failures.push(`${status}: wrong state class ${state.rootClass}`);
    if (!state.ring || !closeEnough(state.ring.width, 50) || !closeEnough(state.ring.height, 50)) failures.push(`${status}: loading ring is not 50×50`);
    if (!state.message.text) failures.push(`${status}: processing message is missing`);
    if (state.heroNotice) failures.push(`${status}: processing state leaked an inline hero notice`);
    if (state.lockedTabs !== 0 || state.exportVisible || state.translateVisible) failures.push(`${status}: locked workspace actions became visible`);
    if (state.overflow > 0.5) failures.push(`${status}: horizontal overflow ${state.overflow}px`);
    if (status === "PENDING") {
      if (state.track || state.value) failures.push("PENDING: progress bar or percentage is visible before the job starts");
    } else {
      if (!state.track || !closeEnough(state.track.height, 16)) failures.push("RUNNING: progress track is not 16px high");
      if (state.value !== "预计进度 25%" || state.progressNow !== "25") failures.push(`RUNNING: progress value is ${state.value}/${state.progressNow}`);
      if (state.fillTransform !== "translateX(-75%)") failures.push(`RUNNING: fill transform is ${state.fillTransform}`);
      if (state.ringAnimation !== "none" || state.fillTransition !== "0s") failures.push("RUNNING: reduced motion is not respected");
      if (!state.copy || !state.track || !closeEnough(state.copy.width, state.track.width)) failures.push("RUNNING: progress track does not span the reading column");
    }
    if (await page.getByRole("button", { name: "处理记录", exact: true }).count()) failures.push(`${status}: processing history control is visible`);
    if (audit.runReads || audit.processRequests || audit.audioRequests) failures.push(`${status}: passive processing state made unexpected requests`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-${status.toLowerCase()}.png`), fullPage: false });
    return { state, terminal, audit, failures };
  } finally {
    await context.close();
  }
}

async function installCompletedWorkspaceFailureFixture(page, episodeId, status) {
  const job = {
    job_id: `ui-completed-${status.toLowerCase()}`,
    episode_id: episodeId,
    kind: "ASR_EPISODE_TRANSCRIPTION",
    status,
    stage: "failed",
    progress: 100,
    error_message: "AssemblyAI upload transport failed without retry",
  };
  const audit = { jobReads: 0, processRequests: 0, audioRequests: 0 };
  await page.route(`**/api/episodes/${episodeId}/processing`, (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(job),
  }));
  await page.route(`**/api/jobs/${job.job_id}`, (route) => {
    audit.jobReads += 1;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(job) });
  });
  await page.route(`**/api/episodes/${episodeId}/process`, (route) => {
    audit.processRequests += 1;
    return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "unexpected process request" }) });
  });
  await page.route(`**/api/episodes/${episodeId}/audio`, (route) => {
    audit.audioRequests += 1;
    return route.abort();
  });
  return audit;
}

async function runCompletedWorkspaceHistoricalFailure(browser, episode, viewport, status) {
  const context = await processingContext(browser, viewport);
  const page = await context.newPage();
  const failures = [];
  try {
    const audit = await installCompletedWorkspaceFailureFixture(page, episode.id, status);
    await page.goto(new URL(`/dashboard/episodes/${episode.id}`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await page.getByRole("tab", { name: "逐字稿", exact: true }).click();
    await page.waitForTimeout(80);
    const state = await page.evaluate(() => ({
      transcriptProcessingCount: document.querySelectorAll(".transcript-processing").length,
      transcriptBlockCount: document.querySelectorAll(".transcript-visual-block").length,
      historicalFailureVisible: document.body.textContent?.includes("AssemblyAI upload transport failed without retry") || false,
      unfinishedCopyVisible: document.body.textContent?.includes("这期节目尚未处理完成") || false,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    if (state.transcriptProcessingCount || state.historicalFailureVisible || state.unfinishedCopyVisible) {
      failures.push(`${status}: completed workspace mounted a historical processing error`);
    }
    if (!state.transcriptBlockCount) failures.push(`${status}: completed workspace lost its transcript while hiding the historical failure`);
    if (state.overflow > 0.5) failures.push(`${status}: horizontal overflow ${state.overflow}px`);
    if (audit.jobReads || audit.processRequests || audit.audioRequests) failures.push(`${status}: completed workspace historical failure caused an unexpected request`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-completed-${status.toLowerCase()}-hidden.png`), fullPage: false });
    return { status, state, audit, failures };
  } finally {
    await context.close();
  }
}

async function runProcessStart(browser, episode, viewport) {
  const context = await processingContext(browser, viewport);
  const page = await context.newPage();
  const failures = [];
  try {
    const audit = await installProcessStartFixture(page, episode.id);
    await page.goto(new URL(`/dashboard/episodes/${episode.id}`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await page.getByRole("button", { name: "AI 处理", exact: true }).waitFor({ state: "visible", timeout: 20_000 });
    await page.locator(".episode-unprocessed .shownotes").waitFor({ state: "attached", timeout: 20_000 });
    await page.locator(".related-heading").waitFor({ state: "attached", timeout: 20_000 });
    const initialTerminal = await readLockedTerminalState(page);
    checkLockedTerminalState(initialTerminal, failures, "unprocessed");
    if (await page.getByRole("button", { name: "处理记录", exact: true }).count()) failures.push("processing history control is visible");
    if (audit.runReads || audit.processRequests.length || audit.audioRequests) failures.push("unprocessed page made unexpected history/process/audio requests");
    const openDialog = async () => {
      const previousASRReads = audit.asrPlanRequests;
      const previousAIReads = audit.aiPlanRequests;
      await page.getByRole("button", { name: "AI 处理", exact: true }).click();
      await page.getByRole("alertdialog").waitFor({ state: "visible" });
      await page.locator(".episode-process-description").filter({ hasText: "ElevenLabs Fixture" }).waitFor({ state: "visible" });
      await page.waitForFunction(() => {
        const button = document.querySelector(".episode-process-continue");
        return button instanceof HTMLButtonElement && !button.disabled;
      });
      await page.waitForFunction(() => document.activeElement?.matches(".episode-process-cancel"));
      if (audit.asrPlanRequests <= previousASRReads || audit.aiPlanRequests <= previousAIReads) failures.push("opening confirmation did not refresh both Developer provider plans");
    };

    await openDialog();
    const dialogState = await page.evaluate(() => {
      const dialog = document.querySelector(".episode-process-dialog");
      const rect = dialog?.getBoundingClientRect();
      return {
        text: dialog?.textContent || "",
        width: rect?.width || null,
        height: rect?.height || null,
        right: rect?.right || null,
        visualWidth: window.visualViewport?.width || document.documentElement.clientWidth,
        bodyOverflow: getComputedStyle(document.body).overflow,
        activeClass: document.activeElement?.className || null,
        selectCount: dialog?.querySelectorAll("select").length || 0,
        paragraphCount: dialog?.querySelectorAll("p").length || 0,
        actions: Array.from(dialog?.querySelectorAll(".episode-process-actions button") || []).map((button) => {
          const buttonRect = button.getBoundingClientRect();
          return { className: button.className, x: buttonRect.x, y: buttonRect.y, width: buttonRect.width, height: buttonRect.height };
        }),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    for (const expected of ["AI 处理", "ElevenLabs Fixture", "LLM Fixture", "可能产生第三方费用"]) {
      if (!dialogState.text.includes(expected)) failures.push(`confirmation is missing ${expected}`);
    }
    for (const forbidden of ["UNKNOWN", "ACCEPTED", "raw transcript", "自动换 Key", "每次确认最多提交一次", "scribe_v2", "summary-fixture"]) {
      if (dialogState.text.includes(forbidden)) failures.push(`confirmation leaked implementation detail ${forbidden}`);
    }
    if (dialogState.bodyOverflow !== "hidden") failures.push("confirmation did not lock body scroll");
    if (!String(dialogState.activeClass).includes("episode-process-cancel")) failures.push(`confirmation did not focus Cancel: ${dialogState.activeClass}`);
    if (dialogState.selectCount !== 0) failures.push(`confirmation contains ${dialogState.selectCount} provider selector(s)`);
    if (dialogState.paragraphCount !== 1) failures.push(`confirmation contains ${dialogState.paragraphCount} explanatory paragraphs`);
    if (dialogState.actions.length !== 2
      || !dialogState.actions[0]?.className.includes("episode-process-continue")
      || !dialogState.actions[1]?.className.includes("episode-process-cancel")) failures.push("confirmation actions do not preserve Confirm then Cancel order");
    if (dialogState.actions.some((action) => action.width < (dialogState.width || 0) - 52 || action.height !== 40)) failures.push("confirmation actions are not full-width 40px controls");
    if (dialogState.actions[1] && dialogState.actions[0] && dialogState.actions[1].y <= dialogState.actions[0].y) failures.push("Cancel is not stacked below Confirm");
    const compactHeightLimit = viewport.width <= 600 ? 480 : 400;
    if ((dialogState.height ?? 0) > compactHeightLimit) failures.push(`confirmation height ${dialogState.height}px exceeds compact limit ${compactHeightLimit}px`);
    if (dialogState.overflow > 0.5 || (dialogState.right ?? 0) > dialogState.visualWidth + 0.5) failures.push("confirmation exceeds the visual viewport");
    await page.screenshot({ path: join(outputDir, `${viewport.name}-confirmation.png`), fullPage: false });

    await page.keyboard.press("Shift+Tab");
    if (!(await page.locator(".episode-process-continue").evaluate((button) => button === document.activeElement))) failures.push("Shift+Tab did not wrap focus to Confirm");
    await page.keyboard.press("Tab");
    if (!(await page.locator(".episode-process-cancel").evaluate((button) => button === document.activeElement))) failures.push("Tab did not wrap focus to Cancel");

    await page.keyboard.press("Escape");
    await page.getByRole("alertdialog").waitFor({ state: "hidden" });
    if (audit.processRequests.length || audit.audioRequests) failures.push("Escape created a process or audio request");
    await page.waitForFunction(() => {
      const active = document.activeElement;
      return active instanceof HTMLButtonElement && active.textContent?.includes("AI 处理");
    }, undefined, { timeout: 1_000 }).catch(() => undefined);
    if (!(await page.getByRole("button", { name: "AI 处理", exact: true }).evaluate((button) => button === document.activeElement))) failures.push("Escape did not restore focus to AI Process");

    await openDialog();
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await page.getByRole("alertdialog").waitFor({ state: "hidden" });
    if (audit.processRequests.length || audit.audioRequests) failures.push("Cancel created a process or audio request");

    await openDialog();
    await page.locator(".episode-process-backdrop").click({ position: { x: 1, y: 1 } });
    await page.getByRole("alertdialog").waitFor({ state: "hidden" });
    if (audit.processRequests.length || audit.audioRequests) failures.push("backdrop created a process or audio request");

    audit.planState = "missing-asr";
    await page.getByRole("button", { name: "AI 处理", exact: true }).click();
    await page.getByText("没有可用的单集处理 ASR。").waitFor({ state: "visible" });
    if (await page.locator(".episode-process-continue").isEnabled()) failures.push("missing ASR left Confirm enabled");
    if (!(await page.locator('a[href*="provider=asr"]').isVisible())) failures.push("missing ASR did not link to Developer ASR settings");
    await page.getByRole("button", { name: "取消", exact: true }).click();
    if (audit.processRequests.length || audit.audioRequests) failures.push("missing ASR state created a process or audio request");

    audit.planState = "missing-llm";
    await page.getByRole("button", { name: "AI 处理", exact: true }).click();
    await page.getByText("当前 LLM 档案未启用、缺少 Key 或模型。").waitFor({ state: "visible" });
    if (await page.locator(".episode-process-continue").isEnabled()) failures.push("missing LLM left Confirm enabled");
    if (!(await page.locator('a[href*="provider=llm"]').isVisible())) failures.push("missing LLM did not link to Developer LLM settings");
    await page.getByRole("button", { name: "取消", exact: true }).click();
    if (audit.processRequests.length || audit.audioRequests) failures.push("missing LLM state created a process or audio request");

    audit.planState = "ready";
    await openDialog();
    await page.evaluate(() => {
      const button = document.querySelector(".episode-process-continue");
      button?.click();
      button?.click();
    });
    await page.locator(".episode-process-status.is-error").filter({ hasText: "fixture response unavailable" }).waitFor({ state: "visible" });
    if (audit.processRequests.length !== 1) failures.push(`double Confirm created ${audit.processRequests.length} requests`);
    const firstPayload = audit.processRequests[0] || {};
    if (firstPayload.asr_profile_id !== 901 || firstPayload.confirm_asr !== true) failures.push("Confirm payload omitted the ASR profile or explicit confirmation");
    if (firstPayload.include_ai !== true || firstPayload.provider_id !== 801) failures.push("Confirm payload did not use the active Developer LLM for the full pipeline");
    if (!String(firstPayload.confirmation_id || "").startsWith(`episode-${episode.id}-`)) failures.push("Confirm payload omitted the episode-scoped confirmation ID");

    await page.getByRole("button", { name: "继续", exact: true }).click();
    await page.locator(".episode-unprocessed-progress.is-running").waitFor({ state: "visible", timeout: 10_000 });
    const state = await readProcessingState(page);
    if (state.progressNow !== "0" || state.value !== "预计进度 0%") failures.push(`new task must start at 0%, got ${state.value}`);
    if (audit.processRequests.length !== 2) failures.push(`manual retry produced ${audit.processRequests.length} total requests`);
    if (audit.processRequests[0]?.confirmation_id !== audit.processRequests[1]?.confirmation_id) failures.push("manual retry changed confirmation_id");
    if (audit.audioRequests) failures.push("browser fetched episode audio during confirmation paths");
    if (state.heroNotice) failures.push(`process start leaked an inline hero notice: ${state.heroNotice.text}`);
    if (!state.rootClass.includes("is-running")) failures.push(`process start did not enter RUNNING: ${state.rootClass}`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-process-start.png`), fullPage: false });
    const lifecycle = await runProgressLifecycle(page, audit, episode, viewport, failures);
    return { dialogState, initialTerminal, audit, state, lifecycle, failures };
  } finally {
    await context.close();
  }
}

async function runProgressLifecycle(page, audit, episode, viewport, failures) {
  const states = [];
  const observe = async (name, progress) => {
    await page.waitForFunction((value) => document.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow") === String(value), progress, { timeout: 10_000 });
    const state = await readProcessingState(page);
    states.push({ name, ...state });
    if (state.overflow > 0.5) failures.push(`${name}: processing content overflowed`);
    return state;
  };
  audit.job.progress = 3;
  await observe("early", 3);
  await page.reload({ waitUntil: "domcontentloaded" });
  await observe("refresh", 3);
  if (audit.processRequests.length !== 2) failures.push("refresh resubmitted processing");

  // A request slower than the polling interval must not overlap a newer read.
  audit.jobDelay = 1800;
  Object.assign(audit.job, { progress: 28, stage: "cleaning_transcript", activity: "cleaning_transcript", batch_index: 2, batch_count: 5, batch_completed: 1 });
  const cleanup = await observe("cleanup", 28);
  if (!cleanup.message.text.includes("第 2/5 批")) failures.push("cleanup batch detail is missing");
  audit.job.progress = 31;
  await observe("slow-poll", 31);
  audit.jobDelay = 0;
  if (audit.maxConcurrentReads !== 1) failures.push(`polls overlapped: ${audit.maxConcurrentReads}`);

  Object.assign(audit.job, { progress: 45, stage: "generating_knowledge", activity: "planning_content", batch_index: null, batch_count: null, batch_completed: null });
  await observe("plan", 45);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  Object.assign(audit.job, { progress: 62, activity: "editing_content", batch_index: 3, batch_count: 9, batch_completed: 2 });
  const editing = await observe("edit", 62);
  if (!editing.message.text.includes("校订本集内容 · 第 3/9 批")) failures.push("reading editor batch is missing");
  if (editing.fillTransition !== "0.15s" || editing.fillTiming !== "cubic-bezier(0.4, 0, 0.2, 1)") failures.push("progress transition does not match measured 150ms easing");
  const spinStart = await page.locator(".episode-ai-loading").evaluate((e) => getComputedStyle(e).transform);
  await page.waitForTimeout(130);
  const spinEnd = await page.locator(".episode-ai-loading").evaluate((e) => getComputedStyle(e).transform);
  if (spinStart === spinEnd) failures.push("loading ring did not animate");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.screenshot({ path: join(outputDir, `${viewport.name}-editing-progress.png`) });

  audit.failNextPoll = true;
  await page.getByText("fixture progress temporarily unavailable", { exact: true }).waitFor({ timeout: 10_000 });
  Object.assign(audit.job, { progress: 76, activity: "summarizing_content", batch_index: null, batch_count: null });
  await observe("recovered-poll", 76);
  Object.assign(audit.job, { status: "FAILED", stage: "failed", activity: "failed", error_message: "fixture processing stopped" });
  await page.getByRole("button", { name: "重新处理", exact: true }).waitFor({ timeout: 10_000 });
  if (await page.getByRole("progressbar").count()) failures.push("failure kept a moving progress bar");
  const readsAfterFailure = audit.jobReads;
  await page.waitForTimeout(1700);
  if (audit.jobReads !== readsAfterFailure) failures.push("failed processing kept polling");

  // A new attempt may reuse its job ID, but must restart from zero.
  await page.getByRole("button", { name: "重新处理", exact: true }).click();
  await page.locator(".episode-process-continue:enabled").waitFor();
  Object.assign(audit.job, { status: "RUNNING", stage: "transcribing", activity: "transcribing", progress: 0, error_message: null, started_at: new Date().toISOString() });
  await page.getByRole("button", { name: "继续", exact: true }).click();
  await observe("retry", 0);
  if (audit.processRequests.length !== 3) failures.push("explicit retry did not create exactly one request");

  const detail = await fetchJson(`/api/episodes/${episode.id}?include_related=false`);
  let detailReads = 0;
  let detailFailures = 0;
  // Release a delayed success response with a genuine saved detail fixture;
  // it remains isolated and does not write derived content to the local library.
  const readyDetail = structuredClone(readyDetailFixture);
  readyDetail.episode = { ...readyDetail.episode, id: episode.id, title: episode.title };
  readyDetail.title = episode.title;
  readyDetail.state.is_read = true;
  await page.route(new RegExp(`/api/episodes/${episode.id}(?:\\?.*)?$`), async (route) => {
    detailReads += 1;
    await new Promise((done) => setTimeout(done, 400));
    if (detailReads === 1) {
      detailFailures += 1;
      return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "fixture result reload failed" }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(readyDetail) });
  });
  Object.assign(audit.job, { status: "SUCCEEDED", stage: "completed", activity: "completed", progress: 100, progress_is_estimate: false, finished_at: new Date().toISOString() });
  await page.getByText("AI 处理已完成，正在载入内容…", { exact: true }).waitFor({ timeout: 10_000 });
  await page.getByText("fixture result reload failed", { exact: true }).waitFor();
  if (await page.getByRole("button", { name: "AI 处理", exact: true }).count()) failures.push("completion flashed a new processing action");
  await page.getByRole("button", { name: "重新载入", exact: true }).click();
  await page.getByRole("tab", { name: "摘要", exact: true }).waitFor({ timeout: 15_000 });
  const completed = await page.locator(".episode-sticky-nav [role=tab]").count();
  if (completed !== 7 || detailFailures !== 1) failures.push("completion did not recover and unlock all seven content tabs");
  if (audit.audioRequests || audit.processRequests.length !== 3) failures.push("result reload started extra processing or audio");
  return { states, spinStart, spinEnd, completedTabs: completed, detailReads, originalWorkspaceReady: detail.quality.workspace_ready };
}

async function installRunAuditFixture(page, episodeId, variant) {
  const status = variant === "succeeded" ? "SUCCEEDED" : variant === "failed" ? "FAILED" : "STOPPED";
  const requestOutcome = variant === "failed" ? "rejected" : variant === "stopped-unknown" ? "unknown" : "accepted";
  const audioHash = "c".repeat(64);
  const configHash = "d".repeat(64);
  const runs = [{
    id: `run-${variant}`,
    attempt: 2,
    purpose: "EPISODE_TRANSCRIPTION",
    provider_profile_name: "ElevenLabs Fixture",
    provider_type: "elevenlabs",
    model: "scribe_v2",
    status,
    request_outcome: requestOutcome,
    error_category: status === "SUCCEEDED" ? null : "provider_failure",
    requested_language: "zho",
    detected_language: "zho",
    audio_duration_seconds: 640.28,
    latency_ms: 19496,
    network_request_performed: variant !== "failed",
    audio_uploaded: variant !== "failed",
    provider_request_id_hint: variant === "failed" ? null : "…fixture",
    transcript_sha256: status === "SUCCEEDED" ? "e".repeat(64) : null,
    word_count: status === "SUCCEEDED" ? 3323 : null,
    segment_count: status === "SUCCEEDED" ? 1 : null,
    speaker_count: status === "SUCCEEDED" ? 1 : null,
    audio_sha256: audioHash,
    config_sha256: configHash,
    created_at: "2026-08-20T12:00:00Z",
    started_at: "2026-08-20T12:00:02Z",
    finished_at: "2026-08-20T12:00:22Z",
    error_message: status === "SUCCEEDED" ? null : "Fixture failure with a deliberately long redacted explanation that must wrap inside the reading column without exposing any credential or raw provider response.",
    processing_status: status === "SUCCEEDED" ? "SUCCEEDED" : "FAILED",
    processing_stage: status === "SUCCEEDED" ? "completed" : "failed",
  }, {
    id: "run-prior",
    attempt: 1,
    purpose: "EPISODE_TRANSCRIPTION",
    provider_profile_name: "Local Fixture",
    provider_type: "local",
    model: "whisper-fixture",
    status: "FAILED",
    request_outcome: "not_submitted",
    audio_duration_seconds: 640.28,
    network_request_performed: false,
    audio_uploaded: false,
    audio_sha256: "f".repeat(64),
    config_sha256: "0".repeat(64),
    created_at: "2026-08-19T12:00:00Z",
    processing_status: "FAILED",
    processing_stage: "failed",
  }];
  const profile = {
    id: 901,
    provider_type: "elevenlabs",
    display_name: "ElevenLabs Fixture",
    base_url: "https://api.elevenlabs.io/v1",
    selected_model: "scribe_v2",
    enabled: true,
    adapter_status: "available",
    capabilities: ["transcription"],
    active_for_tasks: ["episode_processing"],
    credentials: [],
    ready_credential_count: 1,
  };
  const aiProvider = {
    id: 801,
    provider_name: "LLM Fixture",
    model: "summary-fixture",
    enabled: true,
    is_active: true,
    has_api_key: true,
  };
  const audit = { runReads: 0, processRequests: 0, audioRequests: 0, asrPlanRequests: 0, aiPlanRequests: 0 };
  await page.route(`**/api/episodes/${episodeId}/processing`, (route) => route.fulfill({ status: 200, contentType: "application/json", body: "null" }));
  await page.route(new RegExp(`/api/episodes/${episodeId}/asr-runs(?:\\?.*)?$`), (route) => {
    audit.runReads += 1;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(runs) });
  });
  await page.route(`**/api/episodes/${episodeId}/process`, (route) => {
    audit.processRequests += 1;
    return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "unexpected process request" }) });
  });
  await page.route(`**/api/episodes/${episodeId}/audio`, (route) => {
    audit.audioRequests += 1;
    return route.abort();
  });
  await page.route("**/api/asr/providers", (route) => {
    audit.asrPlanRequests += 1;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([profile]) });
  });
  await page.route("**/api/ai/providers", (route) => {
    audit.aiPlanRequests += 1;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([aiProvider]) });
  });
  return { audit, audioHash, configHash };
}

async function runAuditRecoveryState(browser, episode, viewport, variant) {
  const context = await processingContext(browser, viewport);
  const page = await context.newPage();
  const failures = [];
  try {
    const { audit } = await installRunAuditFixture(page, episode.id, variant);
    await page.goto(new URL(`/dashboard/episodes/${episode.id}`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    const terminal = await readLockedTerminalState(page);
    checkLockedTerminalState(terminal, failures, `audit-${variant}`);
    if (await page.getByRole("button", { name: "处理记录", exact: true }).count()) failures.push(`${variant}: processing history control is visible`);
    if (await page.locator(".episode-asr-audit").count()) failures.push(`${variant}: processing history panel is mounted`);
    if (audit.runReads || audit.processRequests || audit.audioRequests || audit.asrPlanRequests || audit.aiPlanRequests) failures.push(`${variant}: hidden history state made unexpected requests`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-no-audit-${variant}.png`), fullPage: false });
    return { variant, terminal, audit, failures };
  } finally {
    await context.close();
  }
}

async function runContentGaps(browser, episode, viewport) {
  const context = await processingContext(browser, viewport);
  const page = await context.newPage();
  const failures = [];
  const states = {};
  try {
    await page.goto(new URL(`/dashboard/episodes/${episode.id}`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    for (const tab of tabs) {
      await page.getByRole("tab", { name: tab, exact: true }).click();
      await page.waitForTimeout(80);
      const state = await page.evaluate(() => {
        const nav = document.querySelector(".episode-sticky-nav");
        const content = document.querySelector(".workspace-content");
        const navRect = nav?.getBoundingClientRect();
        const contentRect = content?.getBoundingClientRect();
        const relatedRect = document.querySelector(".related-heading")?.getBoundingClientRect();
        const paddingTop = content ? Number.parseFloat(getComputedStyle(content).paddingTop) : Number.NaN;
        return {
          navBottom: navRect?.bottom ?? null,
          contentTop: contentRect?.top ?? null,
          paddingTop,
          visualContentTop: contentRect ? contentRect.top + paddingTop : null,
          gap: navRect && contentRect ? contentRect.top + paddingTop - navRect.bottom : null,
          terminalGap: contentRect && relatedRect ? relatedRect.top - contentRect.bottom : null,
          className: content?.className || "",
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      states[tab] = state;
      if (!closeEnough(state.paddingTop, 16) || !closeEnough(state.gap, 16)) failures.push(`${tab}: content starts ${state.gap}px after the tabs with ${state.paddingTop}px padding`);
      if (!closeEnough(state.terminalGap, 64)) failures.push(`${tab}: content ends ${state.terminalGap}px before Related instead of 64px`);
      if (state.overflow > 0.5) failures.push(`${tab}: horizontal overflow ${state.overflow}px`);
    }
    await page.getByRole("tab", { name: "摘要", exact: true }).click();
    await page.screenshot({ path: join(outputDir, `${viewport.name}-content-gap.png`), fullPage: false });
    return { states, failures };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const episodes = await resolveEpisodes();
const readyDetailFixture = await fetchJson(`/api/episodes/${episodes.processed.id}?include_related=false`);
const browser = await chromium.launch({ headless: true, executablePath: browserPath });
const results = [];
try {
  for (const viewport of viewports) {
    const start = await runProcessStart(browser, episodes.unprocessed, viewport);
    const pending = await runProcessingState(browser, episodes.unprocessed, viewport, "PENDING");
    const running = await runProcessingState(browser, episodes.unprocessed, viewport, "RUNNING");
    const audits = [];
    for (const variant of ["succeeded", "failed", "stopped-unknown", "stopped-accepted"]) {
      audits.push(await runAuditRecoveryState(browser, episodes.unprocessed, viewport, variant));
    }
    const completedHistoricalFailures = [];
    for (const status of ["FAILED", "STALE"]) {
      completedHistoricalFailures.push(await runCompletedWorkspaceHistoricalFailure(browser, episodes.processed, viewport, status));
    }
    const gaps = await runContentGaps(browser, episodes.processed, viewport);
    results.push({ viewport: viewport.name, start, pending, running, audits, completedHistoricalFailures, gaps });
  }
} finally {
  await browser.close();
}

const report = { baseUrl, episodes, results };
writeFileSync(join(outputDir, "results.json"), `${JSON.stringify(report, null, 2)}\n`);
const failures = results.flatMap((result) => [
  ...result.start.failures.map((failure) => `${result.viewport}/start: ${failure}`),
  ...result.pending.failures.map((failure) => `${result.viewport}/pending: ${failure}`),
  ...result.running.failures.map((failure) => `${result.viewport}/running: ${failure}`),
  ...result.audits.flatMap((audit) => audit.failures.map((failure) => `${result.viewport}/audit-${audit.variant}: ${failure}`)),
  ...result.completedHistoricalFailures.flatMap((state) => state.failures.map((failure) => `${result.viewport}/completed-${state.status.toLowerCase()}: ${failure}`)),
  ...result.gaps.failures.map((failure) => `${result.viewport}/content: ${failure}`),
]);
console.log(JSON.stringify({ outputDir, viewports: results.length, failures }, null, 2));
if (failures.length) process.exitCode = 1;
