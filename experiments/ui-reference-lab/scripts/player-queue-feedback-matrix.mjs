#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const labRoot = resolve(scriptDir, "..");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const browserPath = process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const outputDir = join(labRoot, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-player-queue-feedback-matrix`);
const fixtureImageUrl = new URL("/favicon.svg", baseUrl).toString();
const viewports = [
  { name: "phone-320", width: 320, height: 700, hasTouch: true, isMobile: true },
  { name: "phone-390", width: 390, height: 844, hasTouch: true, isMobile: true },
  { name: "tablet-768", width: 768, height: 1024, hasTouch: true, isMobile: false },
  { name: "desktop-1024", width: 1024, height: 768, hasTouch: false, isMobile: false },
  { name: "desktop-1440", width: 1440, height: 900, hasTouch: false, isMobile: false },
];

async function fetchJson(path) {
  const response = await fetch(new URL(path, baseUrl));
  if (!response.ok) throw new Error(`Preflight ${path} returned HTTP ${response.status}.`);
  return response.json();
}

async function resolveProcessedEpisode() {
  const episodes = await fetchJson("/api/episodes?sort=newest&limit=100");
  for (const episode of episodes) {
    const detail = await fetchJson(`/api/episodes/${encodeURIComponent(episode.id)}`);
    if (detail.quality?.workspace_ready) return { episode, detail };
  }
  throw new Error("Queue feedback matrix needs one processed episode fixture.");
}

async function settle(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
  });
  await page.waitForTimeout(180);
}

async function restoreTop(page) {
  await page.evaluate(async () => {
    const htmlBehavior = document.documentElement.style.scrollBehavior;
    const bodyBehavior = document.body.style.scrollBehavior;
    document.documentElement.style.scrollBehavior = "auto";
    document.body.style.scrollBehavior = "auto";
    window.scrollTo(0, 0);
    await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
    document.documentElement.style.scrollBehavior = htmlBehavior;
    document.body.style.scrollBehavior = bodyBehavior;
  });
  await page.waitForFunction(() => Math.abs(window.scrollY) < 0.5);
}

async function installFixtures(page, source, imageUrl = fixtureImageUrl) {
  let state = {
    ...source.detail.state,
    completed: 0,
    queued: 0,
    starred: 0,
    list_name: null,
    play_position_seconds: 61,
  };
  let failNextQueue = false;
  const fixtureEpisode = {
    ...source.episode,
    podcast_image_url: imageUrl,
    media: source.detail.media,
    ...state,
  };
  const fixtureDetail = {
    ...source.detail,
    episode: { ...source.detail.episode, podcast_image_url: imageUrl },
    state,
  };

  await page.route((url) => url.pathname === `/api/episodes/${source.episode.id}`, (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(fixtureDetail),
  }));
  await page.route(`**/api/episodes/${source.episode.id}/state`, async (route) => {
    const update = route.request().postDataJSON() || {};
    if (failNextQueue && update.queued) {
      failNextQueue = false;
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "queue feedback failure fixture" }) });
      return;
    }
    state = {
      ...state,
      ...update,
      queued: update.queued === undefined ? state.queued : Number(Boolean(update.queued)),
    };
    fixtureDetail.state = state;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(state) });
  });
  await page.route("**/api/episodes?*", async (route) => {
    const url = new URL(route.request().url());
    const requestedState = url.searchParams.get("state");
    if (requestedState === "history") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([{ ...fixtureEpisode, ...state }]) });
      return;
    }
    if (requestedState === "queued") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(state.queued ? [{ ...fixtureEpisode, ...state }] : []) });
      return;
    }
    await route.continue();
  });

  return {
    failNextQueue() {
      failNextQueue = true;
    },
  };
}

function closeEnough(actual, expected, tolerance = 1) {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance;
}

function sameRect(actual, expected, tolerance = 0.75) {
  return actual && expected
    && closeEnough(actual.x, expected.x, tolerance)
    && closeEnough(actual.y, expected.y, tolerance)
    && closeEnough(actual.width, expected.width, tolerance)
    && closeEnough(actual.height, expected.height, tolerance);
}

async function readFeedback(page) {
  return page.evaluate(() => {
    const node = document.querySelector("[data-player-queue-feedback]");
    if (!node) return null;
    const anchor = document.querySelector("[data-player-queue-feedback-anchor]");
    const root = anchor?.closest(".global-player, .expanded-player");
    const queueButton = root?.querySelector(".compact-player-queue, .expanded-player-secondary-controls > button:last-child");
    const rectOf = (element) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    };
    const style = getComputedStyle(node);
    const feedbackRect = node.getBoundingClientRect();
    const askButton = document.querySelector(".episode-ask-fab");
    const askRect = askButton?.getBoundingClientRect();
    const overlapLeft = askRect ? Math.max(feedbackRect.left, askRect.left) : 0;
    const overlapTop = askRect ? Math.max(feedbackRect.top, askRect.top) : 0;
    const overlapRight = askRect ? Math.min(feedbackRect.right, askRect.right) : 0;
    const overlapBottom = askRect ? Math.min(feedbackRect.bottom, askRect.bottom) : 0;
    let askOverlap = null;
    if (askButton && overlapRight > overlapLeft && overlapBottom > overlapTop) {
      const x = (overlapLeft + overlapRight) / 2;
      const y = (overlapTop + overlapBottom) / 2;
      const previousPointerEvents = node.style.getPropertyValue("pointer-events");
      const previousPriority = node.style.getPropertyPriority("pointer-events");
      node.style.setProperty("pointer-events", "auto", "important");
      const visualOwner = document.elementFromPoint(x, y);
      if (previousPointerEvents) node.style.setProperty("pointer-events", previousPointerEvents, previousPriority);
      else node.style.removeProperty("pointer-events");
      const pointerOwner = document.elementFromPoint(x, y);
      askOverlap = {
        width: overlapRight - overlapLeft,
        height: overlapBottom - overlapTop,
        feedbackPaintsAboveAsk: visualOwner === node || node.contains(visualOwner),
        askReceivesPointer: pointerOwner === askButton || askButton.contains(pointerOwner),
      };
    }
    return {
      state: node.getAttribute("data-state"),
      ariaHidden: node.getAttribute("aria-hidden"),
      rect: rectOf(node),
      anchor: rectOf(anchor),
      root: rectOf(root),
      queueButton: rectOf(queueButton),
      parentIsBody: node.parentElement === document.body,
      zIndex: style.zIndex,
      askOverlap,
      opacity: Number(style.opacity),
      translate: style.translate,
      pointerEvents: style.pointerEvents,
      borderColor: style.borderColor,
      borderRadius: style.borderRadius,
      borderWidth: style.borderWidth,
      transitionDuration: style.transitionDuration,
      transitionTimingFunction: style.transitionTimingFunction,
      imageSrc: node.querySelector("img")?.getAttribute("src") || null,
      fallback: node.querySelector(".mini-cover")?.textContent?.trim() || null,
    };
  });
}

async function readLayout(page) {
  return page.evaluate(() => {
    const rectOf = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    };
    return {
      hero: rectOf(".episode-hero"),
      actions: rectOf(".episode-primary-actions"),
      player: rectOf(".expanded-player, .global-player"),
      notice: Boolean(document.querySelector(".episode-action-notice")),
      inlineNotice: Boolean(document.querySelector(".episode-hero > .inline-message")),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

async function clickQueueAction(page, viewport, name) {
  if (viewport.width >= 1024) {
    await page.getByRole("button", { name, exact: true }).click();
    return;
  }
  await page.getByRole("button", { name: "更多操作", exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

function validateHolding(sample, layout, expectedImage, label, failures) {
  if (!sample || sample.state !== "holding" || sample.opacity < 0.99) {
    failures.push(`${label}: feedback did not begin fully visible in the holding phase: ${JSON.stringify(sample)}`);
    return;
  }
  if (!sample.rect || !sample.root || sample.rect.width !== 32 || sample.rect.height !== 32) {
    failures.push(`${label}: feedback is not a 32px cover: ${JSON.stringify(sample?.rect)}`);
  } else {
    const expectedX = sample.root.x + sample.root.width - 41;
    const expectedY = sample.root.y - 39;
    if (!closeEnough(sample.rect.x, expectedX) || !closeEnough(sample.rect.y, expectedY)) {
      failures.push(`${label}: feedback is not anchored at player top:-40/right:8: ${JSON.stringify(sample)}`);
    }
    if (label.startsWith("compact/") && sample.queueButton && !closeEnough(sample.rect.x, sample.queueButton.x + 4, 2)) {
      failures.push(`${label}: compact feedback is not aligned over the Queue target: ${JSON.stringify(sample)}`);
    }
  }
  if (sample.pointerEvents !== "none" || sample.ariaHidden !== "true") failures.push(`${label}: feedback can intercept input or accessibility focus`);
  if (!sample.parentIsBody || sample.zIndex !== "67") failures.push(`${label}: feedback did not escape the player stacking context at z=67`);
  if (sample.borderColor !== "rgb(48, 42, 61)") failures.push(`${label}: feedback border color drifted: ${sample.borderColor}`);
  if (sample.borderRadius !== "4px" || sample.borderWidth !== "1px") failures.push(`${label}: feedback border geometry drifted`);
  if (!sample.transitionDuration.split(",").every((duration) => duration.trim() === "0.7s")) failures.push(`${label}: feedback does not use the measured 700ms exit`);
  const expectedEasing = "cubic-bezier(0.4, 0, 0.2, 1), cubic-bezier(0.4, 0, 0.2, 1)";
  if (sample.transitionTimingFunction !== expectedEasing) failures.push(`${label}: feedback easing drifted: ${sample.transitionTimingFunction}`);
  if (expectedImage && sample.imageSrc !== expectedImage) failures.push(`${label}: feedback did not use the queued podcast cover`);
  if (layout.notice || layout.inlineNotice) failures.push(`${label}: successful queue action created an unrelated notice`);
}

async function sampleQueueAnimation(page, viewport, episodeId, actionName, surface, expectedImage, outputName, failures) {
  const before = await readLayout(page);
  await Promise.all([
    page.waitForResponse((response) => response.url().includes(`/api/episodes/${episodeId}/state`) && response.status() === 200),
    clickQueueAction(page, viewport, actionName),
  ]);
  const locator = page.locator("[data-player-queue-feedback]");
  await locator.waitFor({ state: "attached", timeout: 5_000 });
  const holding = await readFeedback(page);
  validateHolding(holding, before, expectedImage, `${surface}/${actionName}/start`, failures);

  await page.waitForTimeout(70);
  const held = await readFeedback(page);
  if (!held || held.state !== "holding" || held.opacity < 0.99 || !closeEnough(held.rect?.y, holding?.rect?.y)) {
    failures.push(`${surface}/${actionName}: feedback did not hold for about 200ms: ${JSON.stringify({ holding, held })}`);
  }
  if (surface === "compact" && viewport.width <= 390) {
    if (!holding?.askOverlap) {
      failures.push(`${surface}/${actionName}: mobile fixture no longer exercises the feedback/Ask overlap`);
    } else {
      if (!holding.askOverlap.feedbackPaintsAboveAsk) failures.push(`${surface}/${actionName}: Ask button paints above the queue feedback`);
      if (!holding.askOverlap.askReceivesPointer) failures.push(`${surface}/${actionName}: decorative feedback blocks the Ask button pointer target`);
    }
    await page.screenshot({ path: join(outputDir, `${outputName}-holding.png`) });
  }

  await page.waitForFunction(() => document.querySelector("[data-player-queue-feedback]")?.getAttribute("data-state") === "leaving");
  await page.waitForTimeout(80);
  const entering = await readFeedback(page);
  if (!entering || entering.state !== "leaving" || !(entering.opacity > 0 && entering.opacity < 0.99) || !(entering.rect.y > holding.rect.y && entering.rect.y < holding.rect.y + 32)) {
    failures.push(`${surface}/${actionName}: feedback did not enter the downward fade: ${JSON.stringify(entering)}`);
  }

  await page.waitForTimeout(250);
  const leaving = await readFeedback(page);
  if (!leaving || leaving.state !== "leaving" || leaving.opacity >= entering.opacity || leaving.rect.y <= entering.rect.y) {
    failures.push(`${surface}/${actionName}: feedback did not continue easing down and out: ${JSON.stringify({ entering, leaving })}`);
  }
  await page.screenshot({ path: join(outputDir, `${outputName}-mid-exit.png`) });

  await locator.waitFor({ state: "detached", timeout: 1_000 });
  await restoreTop(page);
  const after = await readLayout(page);
  if (!sameRect(after.hero, before.hero) || !sameRect(after.actions, before.actions) || !sameRect(after.player, before.player)) {
    failures.push(`${surface}/${actionName}: feedback changed page or player geometry`);
  }
  if (after.overflow > 0.5) failures.push(`${surface}/${actionName}: feedback caused ${after.overflow}px horizontal overflow`);
  return { before, holding, held, entering, leaving, after };
}

async function runViewport(browser, source, viewport) {
  const context = await browser.newContext({
    viewport,
    hasTouch: viewport.hasTouch,
    isMobile: viewport.isMobile,
    reducedMotion: "no-preference",
    colorScheme: "light",
  });
  const page = await context.newPage();
  const failures = [];
  const consoleErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  try {
    const fixtures = await installFixtures(page, source);
    await page.goto(new URL(`/dashboard/episodes/${source.episode.id}`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await page.locator(".global-player").waitFor({ state: "visible", timeout: 10_000 });

    const compact = await sampleQueueAnimation(page, viewport, source.episode.id, "接着播放", "compact", fixtureImageUrl, `${viewport.name}-compact-play-next`, failures);

    await page.getByRole("button", { name: "展开正在播放的单集", exact: true }).click();
    await page.locator(".expanded-player").waitFor({ state: "visible", timeout: 5_000 });
    await page.waitForTimeout(240);
    const expanded = await sampleQueueAnimation(page, viewport, source.episode.id, "加入队尾", "expanded", fixtureImageUrl, `${viewport.name}-expanded-add-end`, failures);

    let rapid = null;
    if (viewport.name === "desktop-1440") {
      await clickQueueAction(page, viewport, "接着播放");
      const first = page.locator("[data-player-queue-feedback]");
      await first.waitFor({ state: "attached" });
      const firstHandle = await first.elementHandle();
      await first.evaluate((node) => node.setAttribute("data-first-instance", "true"));
      await page.waitForTimeout(80);
      await clickQueueAction(page, viewport, "加入队尾");
      await page.waitForFunction(() => {
        const feedback = document.querySelector("[data-player-queue-feedback]");
        return feedback && !feedback.hasAttribute("data-first-instance") && feedback.getAttribute("data-state") === "holding";
      });
      const firstConnected = await firstHandle?.evaluate((node) => node.isConnected);
      const restarted = await readFeedback(page);
      if (firstConnected !== false || restarted?.state !== "holding" || restarted.opacity < 0.99) {
        failures.push(`rapid queue actions did not replace and restart the feedback: ${JSON.stringify({ firstConnected, restarted })}`);
      }
      await page.locator("[data-player-queue-feedback]").waitFor({ state: "detached", timeout: 1_500 });
      rapid = { firstConnected, restarted };
    }

    const preFailureConsoleErrors = [...consoleErrors];
    consoleErrors.length = 0;
    fixtures.failNextQueue();
    await Promise.all([
      page.waitForResponse((response) => response.url().includes(`/api/episodes/${source.episode.id}/state`) && response.status() === 500),
      clickQueueAction(page, viewport, "接着播放"),
    ]);
    await page.waitForTimeout(260);
    const failureFeedback = await readFeedback(page);
    if (failureFeedback) failures.push(`failed queue request displayed success feedback: ${JSON.stringify(failureFeedback)}`);
    if (!await page.locator(".episode-action-notice.is-error").isVisible()) failures.push("failed queue request did not retain the existing error path");
    if (preFailureConsoleErrors.length) failures.push(`console errors before the expected failure fixture: ${preFailureConsoleErrors.join(" | ")}`);
    const unexpectedFailureConsoleErrors = consoleErrors.filter((message) => !message.includes("server responded with a status of 500"));
    if (unexpectedFailureConsoleErrors.length) failures.push(`unexpected console errors: ${unexpectedFailureConsoleErrors.join(" | ")}`);

    return { compact, expanded, rapid, failureFeedback, preFailureConsoleErrors, failureConsoleErrors: consoleErrors, failures };
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
    return { consoleErrors, failures };
  } finally {
    await context.close();
  }
}

async function runReducedMotionFallback(browser, source) {
  const viewport = { name: "phone-390-reduced-fallback", width: 390, height: 844, hasTouch: true, isMobile: true };
  const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true, reducedMotion: "reduce", colorScheme: "dark" });
  const page = await context.newPage();
  const failures = [];
  try {
    await installFixtures(page, source, null);
    await page.goto(new URL(`/dashboard/episodes/${source.episode.id}`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await page.locator(".global-player").waitFor({ state: "visible", timeout: 10_000 });
    await clickQueueAction(page, viewport, "加入队尾");
    await page.locator("[data-player-queue-feedback]").waitFor({ state: "attached", timeout: 5_000 });
    const holding = await readFeedback(page);
    if (holding?.fallback !== "声" || holding.imageSrc) failures.push(`missing cover did not use the player fallback: ${JSON.stringify(holding)}`);
    await page.waitForTimeout(260);
    const leaving = await readFeedback(page);
    if (!leaving || leaving.state !== "leaving" || leaving.translate !== "0px" || leaving.opacity !== 0) {
      failures.push(`reduced motion retained displacement or a transition: ${JSON.stringify(leaving)}`);
    }
    await page.locator("[data-player-queue-feedback]").waitFor({ state: "detached", timeout: 1_000 });
    return { viewport, holding, leaving, failures };
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
    return { viewport, failures };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const source = await resolveProcessedEpisode();
const browser = await chromium.launch({ headless: true, executablePath: browserPath });
const results = [];
let reducedMotionFallback;
try {
  for (const viewport of viewports) results.push({ viewport, ...(await runViewport(browser, source, viewport)) });
  reducedMotionFallback = await runReducedMotionFallback(browser, source);
} finally {
  await browser.close();
}

const failures = [
  ...results.flatMap((result) => result.failures.map((failure) => `${result.viewport.name}: ${failure}`)),
  ...reducedMotionFallback.failures.map((failure) => `${reducedMotionFallback.viewport.name}: ${failure}`),
];
const report = {
  generatedAt: new Date().toISOString(),
  baseUrl,
  episode: { id: source.episode.id, title: source.episode.title },
  viewports,
  summary: {
    scenarios: results.length + 1,
    passed: results.filter((result) => !result.failures.length).length + (reducedMotionFallback.failures.length ? 0 : 1),
    failed: results.filter((result) => result.failures.length).length + (reducedMotionFallback.failures.length ? 1 : 0),
    failures: failures.length,
  },
  results,
  reducedMotionFallback,
};
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ outputDir, episode: source.episode.id, summary: report.summary, failures }, null, 2));
if (failures.length) process.exitCode = 1;
