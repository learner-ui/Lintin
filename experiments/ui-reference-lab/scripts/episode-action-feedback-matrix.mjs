#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const labRoot = resolve(scriptDir, "..");
const artifactRoot = join(labRoot, "artifacts");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://localhost:3000";
const browserPath = process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const runStamp = new Date().toISOString().replace(/[:.]/g, "-");
const outputDir = join(artifactRoot, `${runStamp}-episode-action-feedback-matrix`);

const viewports = [
  { name: "phone-320", width: 320, height: 700, hasTouch: true, isMobile: true },
  { name: "phone-390", width: 390, height: 844, hasTouch: true, isMobile: true },
  { name: "phone-boundary-639", width: 639, height: 844, hasTouch: true, isMobile: true },
  { name: "tablet-boundary-640", width: 640, height: 844, hasTouch: true, isMobile: false },
  { name: "tablet-768", width: 768, height: 1024, hasTouch: true, isMobile: false },
  { name: "desktop-1024", width: 1024, height: 768, hasTouch: false, isMobile: false },
  { name: "desktop-pressure-1089", width: 1089, height: 800, hasTouch: false, isMobile: false },
  { name: "desktop-pressure-1090", width: 1090, height: 800, hasTouch: false, isMobile: false },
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
  throw new Error("Episode action feedback matrix needs one processed episode fixture.");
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

function closeEnough(actual, expected, tolerance = 0.75) {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance;
}

function sameRect(actual, expected, tolerance = 0.75) {
  return actual && expected
    && closeEnough(actual.x, expected.x, tolerance)
    && closeEnough(actual.y, expected.y, tolerance)
    && closeEnough(actual.width, expected.width, tolerance)
    && closeEnough(actual.height, expected.height, tolerance);
}

async function installSuccessFixtures(page, episode) {
  let state = {
    ...episode.detail.state,
    completed: 0,
    queued: 0,
    starred: 0,
    list_name: null,
  };
  await page.route((url) => url.pathname === `/api/episodes/${episode.episode.id}`, (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ ...episode.detail, state }),
  }));
  await page.route(`**/api/episodes/${episode.episode.id}/state`, async (route) => {
    const update = route.request().postDataJSON() || {};
    state = {
      ...state,
      ...update,
      completed: update.completed === undefined ? state.completed : Number(Boolean(update.completed)),
      queued: update.queued === undefined ? state.queued : Number(Boolean(update.queued)),
      starred: update.starred === undefined ? state.starred : Number(Boolean(update.starred)),
    };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(state) });
  });
  await page.route("**/api/episodes?*", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("state") === "history") {
      await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
      return;
    }
    if (url.searchParams.get("state") !== "queued") return route.continue();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(state.queued ? [{ ...episode.episode, ...state }] : []),
    });
  });
  await page.route("**/api/lists", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
}

async function installFailureFixtures(page, episode) {
  const state = {
    ...episode.detail.state,
    completed: 0,
    queued: 0,
    starred: 0,
    list_name: null,
  };
  await page.route((url) => url.pathname === `/api/episodes/${episode.episode.id}`, (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ ...episode.detail, state }),
  }));
  await page.route(`**/api/episodes/${episode.episode.id}/state`, (route) => route.fulfill({
    status: 500,
    contentType: "application/json",
    body: JSON.stringify({ detail: "UI matrix state failure" }),
  }));
  await page.route("**/api/episodes?*", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("state") !== "history") return route.continue();
    await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
  });
}

async function readState(page) {
  return page.evaluate(() => {
    const rect = (element) => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return { x: value.x, y: value.y, width: value.width, height: value.height };
    };
    const notice = document.querySelector(".episode-action-notice");
    const noticeStyle = notice ? getComputedStyle(notice) : null;
    const meta = document.querySelector(".episode-meta");
    const metaStyle = meta ? getComputedStyle(meta) : null;
    const playbackMeta = document.querySelector(".episode-playback-meta");
    const completedMeta = document.querySelector(".episode-completed-meta");
    const completedMetaStyle = completedMeta ? getComputedStyle(completedMeta) : null;
    const completedIcon = completedMeta?.querySelector(":scope > svg") || null;
    const queuedMeta = document.querySelector(".episode-queue-meta");
    const queuedMetaStyle = queuedMeta ? getComputedStyle(queuedMeta) : null;
    const queuedIcon = queuedMeta?.querySelector(":scope > svg") || null;
    const queuedLabel = queuedMeta?.querySelector(".episode-queue-label") || null;
    const queuedLabelStyle = queuedLabel ? getComputedStyle(queuedLabel) : null;
    const completionAction = document.querySelector(".episode-action-complete");
    const completionActionStyle = completionAction ? getComputedStyle(completionAction) : null;
    const actionButtons = [...document.querySelectorAll(".episode-actions button")]
      .filter((button) => {
        const bounds = button.getBoundingClientRect();
        return bounds.width > 0 && bounds.height > 0 && getComputedStyle(button).visibility !== "hidden";
      })
      .map((button) => {
        const bounds = button.getBoundingClientRect();
        const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        return {
          element: button,
          name: button.getAttribute("aria-label") || button.textContent?.trim() || button.className,
          bounds,
          hit: hit?.closest("button") === button,
        };
      });
    const actionOverlaps = [];
    for (let index = 0; index < actionButtons.length; index += 1) {
      for (let nextIndex = index + 1; nextIndex < actionButtons.length; nextIndex += 1) {
        const first = actionButtons[index];
        const second = actionButtons[nextIndex];
        const overlapX = Math.min(first.bounds.right, second.bounds.right) - Math.max(first.bounds.left, second.bounds.left);
        const overlapY = Math.min(first.bounds.bottom, second.bounds.bottom) - Math.max(first.bounds.top, second.bounds.top);
        if (overlapX > 0.5 && overlapY > 0.5) actionOverlaps.push(`${first.name}/${second.name}`);
      }
    }
    return {
      hero: rect(document.querySelector(".episode-hero")),
      actions: rect(document.querySelector(".episode-primary-actions")),
      inlineHeroNotice: Boolean(document.querySelector(".episode-hero > .inline-message")),
      notice: notice ? {
        rect: rect(notice),
        role: notice.getAttribute("role"),
        text: notice.textContent?.trim() || "",
        position: noticeStyle?.position || "",
        zIndex: noticeStyle?.zIndex || "",
      } : null,
      queuedMeta: queuedMeta ? {
        ariaLabel: queuedMeta.getAttribute("aria-label"),
        rect: rect(queuedMeta),
        iconRect: rect(queuedIcon),
        labelRect: rect(queuedLabel),
        labelText: queuedLabel?.textContent?.trim() || "",
        labelDisplay: queuedLabelStyle?.display || "",
        labelPosition: queuedLabelStyle?.position || "",
        labelOverflow: queuedLabelStyle?.overflow || "",
        labelClipPath: queuedLabelStyle?.clipPath || "",
        labelWhiteSpace: queuedLabelStyle?.whiteSpace || "",
        paddingLeft: queuedMetaStyle?.paddingLeft || "",
        paddingRight: queuedMetaStyle?.paddingRight || "",
      } : null,
      playbackMeta: Boolean(playbackMeta),
      completedMeta: completedMeta ? {
        ariaLabel: completedMeta.getAttribute("aria-label"),
        rect: rect(completedMeta),
        iconRect: rect(completedIcon),
        backgroundColor: completedMetaStyle?.backgroundColor || "",
        borderRadius: completedMetaStyle?.borderRadius || "",
        color: completedMetaStyle?.color || "",
        paddingLeft: completedMetaStyle?.paddingLeft || "",
        paddingRight: completedMetaStyle?.paddingRight || "",
      } : null,
      meta: meta ? {
        rect: rect(meta),
        clientWidth: meta.clientWidth,
        scrollWidth: meta.scrollWidth,
        flexWrap: metaStyle?.flexWrap || "",
      } : null,
      starred: document.querySelector(".episode-action-star")?.getAttribute("aria-pressed") || null,
      completed: document.querySelector(".episode-action-complete")?.getAttribute("aria-pressed") || null,
      completionActionText: completionAction?.textContent?.trim() || "",
      completionActionSurface: completionActionStyle ? {
        backgroundColor: completionActionStyle.backgroundColor,
        borderColor: completionActionStyle.borderColor,
        boxShadow: completionActionStyle.boxShadow,
        color: completionActionStyle.color,
        transform: completionActionStyle.transform,
      } : null,
      blockedActions: actionButtons.filter((button) => !button.hit).map((button) => button.name),
      actionOverlaps,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

function contained(inner, outer, tolerance = 0.75) {
  return inner && outer
    && inner.x >= outer.x - tolerance
    && inner.y >= outer.y - tolerance
    && inner.x + inner.width <= outer.x + outer.width + tolerance
    && inner.y + inner.height <= outer.y + outer.height + tolerance;
}

function sameSurface(actual, expected) {
  return actual && expected && Object.keys(expected).every((key) => actual[key] === expected[key]);
}

function checkCompletionState(state, expected, viewport, label, failures) {
  if (state.playbackMeta !== Boolean(expected.current && !expected.completed)) failures.push(`${label} has the wrong playback Meta visibility`);
  if (Boolean(state.completedMeta) !== expected.completed) failures.push(`${label} has the wrong completed Meta visibility`);
  if (Boolean(state.queuedMeta) !== expected.queued) failures.push(`${label} has the wrong queue Meta visibility`);
  if (state.meta?.flexWrap !== "nowrap") failures.push(`${label} allows the Hero Meta row to wrap`);
  if (state.meta && state.meta.scrollWidth > state.meta.clientWidth + 0.5) failures.push(`${label} overflows the Hero Meta row`);
  if (expected.queued && state.queuedMeta) {
    const phone = viewport.width <= 639;
    if (state.queuedMeta.ariaLabel !== "已加入播放队列") failures.push(`${label} has the wrong queue accessible name`);
    if (state.queuedMeta.labelText !== "队列中") failures.push(`${label} lost the localized queue label in the DOM`);
    if (!closeEnough(state.queuedMeta.rect?.height, 16)) failures.push(`${label} queue Meta is not 16px high`);
    if (!contained(state.queuedMeta.iconRect, state.queuedMeta.rect)) failures.push(`${label} queue icon escapes its status pill`);
    if (phone) {
      if (!closeEnough(state.queuedMeta.rect?.width, 24)) failures.push(`${label} phone queue Meta is not 24px wide`);
      if (!closeEnough(state.queuedMeta.iconRect?.width, 12) || !closeEnough(state.queuedMeta.iconRect?.height, 12)) failures.push(`${label} phone queue icon is not 12px`);
      if (!state.queuedMeta.labelRect || state.queuedMeta.labelRect.width > 1.5 || state.queuedMeta.labelRect.height > 1.5) failures.push(`${label} exposes visible Queue label geometry on phone`);
      if (state.queuedMeta.labelPosition !== "absolute" || state.queuedMeta.labelOverflow !== "hidden" || state.queuedMeta.labelClipPath !== "inset(50%)" || state.queuedMeta.labelWhiteSpace !== "nowrap") failures.push(`${label} phone Queue label is not visually hidden accessibly`);
      if (state.queuedMeta.paddingLeft !== "6px" || state.queuedMeta.paddingRight !== "6px") failures.push(`${label} phone Queue pill lost its 6px inset`);
    } else {
      if (!state.queuedMeta.labelRect || state.queuedMeta.labelRect.width <= 1.5 || state.queuedMeta.labelRect.height <= 1.5) failures.push(`${label} hides the Queue label at ${viewport.width}px`);
      if (state.queuedMeta.labelDisplay === "none" || state.queuedMeta.labelPosition === "absolute") failures.push(`${label} keeps the Queue label out of desktop flow`);
    }
  }
  if (!expected.completed || !state.completedMeta) return;
  if (state.completedMeta.ariaLabel !== "已完成") failures.push(`${label} has the wrong completed accessible name`);
  if (!closeEnough(state.completedMeta.rect?.width, 22) || !closeEnough(state.completedMeta.rect?.height, 16)) failures.push(`${label} completed Meta is not 22x16px`);
  if (!closeEnough(state.completedMeta.iconRect?.width, 14) || !closeEnough(state.completedMeta.iconRect?.height, 14)) failures.push(`${label} completed icon is not 14px`);
  if (!contained(state.completedMeta.iconRect, state.completedMeta.rect)) failures.push(`${label} completed icon escapes its status pill`);
  if (state.completedMeta.borderRadius !== "999px") failures.push(`${label} completed Meta lost its full radius`);
  if (state.completedMeta.paddingLeft !== "4px" || state.completedMeta.paddingRight !== "4px") failures.push(`${label} completed Meta lost its horizontal padding`);
  if (!state.completedMeta.color || state.completedMeta.backgroundColor === "rgba(0, 0, 0, 0)") failures.push(`${label} completed Meta lost its accent surface`);
}

function checkActionLayout(state, label, failures) {
  if (state.blockedActions.length) failures.push(`${label} has blocked action centers: ${state.blockedActions.join(", ")}`);
  if (state.actionOverlaps.length) failures.push(`${label} has overlapping action buttons: ${state.actionOverlaps.join(", ")}`);
}

async function clickAction(page, viewport, name) {
  if (viewport.width >= 1024) {
    await page.getByRole("button", { name, exact: true }).click();
    return;
  }
  await page.locator("#episode-action-menu").waitFor({ state: "detached", timeout: 1_000 }).catch(() => {});
  await page.getByRole("button", { name: "更多操作", exact: true }).click();
  const menu = page.locator("#episode-action-menu");
  await page.getByRole("menuitem", { name, exact: true }).click();
  await menu.waitFor({ state: "detached", timeout: 1_000 });
}

async function clearActionHover(page, viewport) {
  if (viewport.width < 1024) return;
  await page.mouse.move(viewport.width - 2, 2);
  await page.waitForTimeout(180);
}

async function openListDialog(page, viewport) {
  if (viewport.width >= 1024) {
    await page.getByRole("button", { name: "加入列表", exact: true }).click();
  } else {
    await page.getByRole("button", { name: "更多操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "加入列表", exact: true }).click();
  }
  await page.locator(".episode-list-dialog").waitFor({ state: "visible" });
}

async function runSuccess(browser, episode, viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
    hasTouch: viewport.hasTouch,
    isMobile: viewport.isMobile,
  });
  const page = await context.newPage();
  const failures = [];
  try {
    await installSuccessFixtures(page, episode);
    await page.goto(new URL(`/dashboard/episodes/${episode.episode.id}`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    const initial = await readState(page);
    checkActionLayout(initial, "initial", failures);
    checkCompletionState(initial, { completed: false, current: false, queued: false }, viewport, "initial", failures);
    if (initial.completionActionText !== "标记完成") failures.push(`initial completion action text is ${initial.completionActionText}`);

    await clickAction(page, viewport, "接着播放");
    await page.waitForTimeout(120);
    await restoreTop(page);
    const queued = await readState(page);
    checkActionLayout(queued, "queued", failures);
    checkCompletionState(queued, { completed: false, current: false, queued: true }, viewport, "queued", failures);
    if (queued.inlineHeroNotice || queued.notice) failures.push("Play Next created a notice instead of using persistent queue state");
    if (!queued.queuedMeta) failures.push("Play Next did not expose the queued state in episode metadata");
    if (!sameRect(queued.hero, initial.hero) || !sameRect(queued.actions, initial.actions)) failures.push("Play Next shifted Hero or action geometry");

    await clickAction(page, viewport, "收藏");
    await page.waitForTimeout(120);
    await restoreTop(page);
    const starred = await readState(page);
    checkActionLayout(starred, "starred", failures);
    if (starred.inlineHeroNotice || starred.notice) failures.push("Star created a transient notice");
    if (starred.starred !== "true") failures.push(`Star aria-pressed is ${starred.starred}`);
    if (!sameRect(starred.hero, initial.hero) || !sameRect(starred.actions, initial.actions)) failures.push("Star shifted Hero or action geometry");

    await page.locator(".play-button").click();
    await page.locator(".episode-playback-meta").waitFor({ state: "visible" });
    await restoreTop(page);
    const current = await readState(page);
    checkActionLayout(current, "current", failures);
    checkCompletionState(current, { completed: false, current: true, queued: true }, viewport, "current", failures);

    await clickAction(page, viewport, "标记完成");
    await page.waitForTimeout(120);
    await clearActionHover(page, viewport);
    await restoreTop(page);
    const completed = await readState(page);
    checkActionLayout(completed, "completed", failures);
    checkCompletionState(completed, { completed: true, current: true, queued: true }, viewport, "completed-current", failures);
    if (completed.inlineHeroNotice || completed.notice) failures.push("Mark Complete created a transient notice");
    if (completed.completed !== "true") failures.push(`Mark Complete aria-pressed is ${completed.completed}`);
    if (completed.completionActionText !== "标记未完成") failures.push(`completed action text is ${completed.completionActionText}`);
    if (!sameSurface(completed.completionActionSurface, initial.completionActionSurface)) failures.push("Mark Complete changed the neutral action surface");
    if (!sameRect(completed.hero, initial.hero) || !sameRect(completed.actions, initial.actions)) failures.push("Mark Complete shifted Hero or action geometry");
    await page.screenshot({ path: join(outputDir, `${viewport.name}-completed-current.png`), fullPage: false });

    await page.reload({ waitUntil: "domcontentloaded" });
    await settle(page);
    await restoreTop(page);
    const completedWithoutPlayer = await readState(page);
    checkActionLayout(completedWithoutPlayer, "completed-without-player", failures);
    checkCompletionState(completedWithoutPlayer, { completed: true, current: false, queued: true }, viewport, "completed-without-player", failures);
    if (completedWithoutPlayer.completed !== "true") failures.push(`reloaded completed aria-pressed is ${completedWithoutPlayer.completed}`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-completed-without-player.png`), fullPage: false });

    await clickAction(page, viewport, "标记未完成");
    await page.waitForTimeout(120);
    await restoreTop(page);
    const incompleteWithoutPlayer = await readState(page);
    checkActionLayout(incompleteWithoutPlayer, "incomplete-without-player", failures);
    checkCompletionState(incompleteWithoutPlayer, { completed: false, current: false, queued: true }, viewport, "incomplete-without-player", failures);
    if (incompleteWithoutPlayer.completed !== "false") failures.push(`final Mark Incomplete aria-pressed is ${incompleteWithoutPlayer.completed}`);

    await openListDialog(page, viewport);
    const listOpen = await readState(page);
    if (listOpen.inlineHeroNotice || listOpen.notice) failures.push("Add to List opened with an unrelated notice");
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await restoreTop(page);

    await page.getByRole("button", { name: "导出", exact: true }).click();
    await page.locator(".episode-export-dialog").waitFor({ state: "visible" });
    const exportOpen = await readState(page);
    if (exportOpen.inlineHeroNotice || exportOpen.notice) failures.push("Export opened with an unrelated notice");
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await restoreTop(page);

    await page.getByRole("button", { name: "翻译", exact: true }).click();
    await page.getByRole("dialog", { name: "翻译", exact: true }).waitFor({ state: "visible" });
    const translateOpen = await readState(page);
    if (translateOpen.inlineHeroNotice || translateOpen.notice) failures.push("Translate opened with an unrelated notice");
    await page.getByRole("button", { name: "关闭", exact: true }).click();
    await restoreTop(page);

    await page.getByRole("button", { name: "更多操作", exact: true }).click();
    await page.getByRole("menu").waitFor({ state: "visible" });
    const moreOpen = await readState(page);
    if (moreOpen.inlineHeroNotice || moreOpen.notice) failures.push("More opened with an unrelated notice");
    await page.getByRole("menu").focus();
    await page.keyboard.press("Escape");
    await page.locator("#episode-action-menu").waitFor({ state: "detached", timeout: 1_000 });

    const final = await readState(page);
    checkActionLayout(final, "final", failures);
    if (final.overflow > 0.5) failures.push(`horizontal overflow ${final.overflow}px`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-success.png`), fullPage: false });
    return { initial, queued, starred, current, completed, completedWithoutPlayer, incompleteWithoutPlayer, final, failures };
  } finally {
    await context.close();
  }
}

async function runFailure(browser, episode, viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
    hasTouch: viewport.hasTouch,
    isMobile: viewport.isMobile,
  });
  const page = await context.newPage();
  const failures = [];
  try {
    await installFailureFixtures(page, episode);
    await page.goto(new URL(`/dashboard/episodes/${episode.episode.id}`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    const initial = await readState(page);
    checkCompletionState(initial, { completed: false, current: false, queued: false }, viewport, "failure-initial", failures);
    await clickAction(page, viewport, "标记完成");
    await page.locator(".episode-action-notice.is-error").waitFor({ state: "visible", timeout: 5_000 });
    await clearActionHover(page, viewport);
    await restoreTop(page);
    const error = await readState(page);
    checkCompletionState(error, { completed: false, current: false, queued: false }, viewport, "failed-completion", failures);
    if (error.completed !== "false") failures.push(`failed Mark Complete changed aria-pressed to ${error.completed}`);
    if (error.completionActionText !== "标记完成") failures.push(`failed Mark Complete changed action text to ${error.completionActionText}`);
    if (error.inlineHeroNotice) failures.push("failed state update leaked an inline Hero notice");
    if (!error.notice || error.notice.role !== "alert" || error.notice.position !== "fixed") failures.push("failed state update did not create a fixed alert notice");
    if (!sameRect(error.hero, initial.hero) || !sameRect(error.actions, initial.actions)) failures.push("error notice shifted Hero or action geometry");
    const expectedWidth = viewport.width <= 639 ? viewport.width - 32 : 356;
    if (!error.notice?.rect || !closeEnough(error.notice.rect.width, expectedWidth, 1)) failures.push(`error notice width is ${error.notice?.rect?.width}`);
    if (error.overflow > 0.5) failures.push(`error notice caused ${error.overflow}px horizontal overflow`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-error.png`), fullPage: false });
    await page.waitForTimeout(5_100);
    const dismissed = await readState(page);
    if (dismissed.notice) failures.push("error notice did not dismiss after its timeout");
    return { initial, error, dismissed, failures };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const episode = await resolveProcessedEpisode();
const browser = await chromium.launch({ headless: true, executablePath: browserPath });
const results = [];
try {
  for (const viewport of viewports) {
    const success = await runSuccess(browser, episode, viewport);
    const failure = await runFailure(browser, episode, viewport);
    results.push({ viewport: viewport.name, success, failure });
  }
} finally {
  await browser.close();
}

const report = { baseUrl, episode: episode.episode, results };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
const failures = results.flatMap((result) => [
  ...result.success.failures.map((failure) => `${result.viewport}/success: ${failure}`),
  ...result.failure.failures.map((failure) => `${result.viewport}/failure: ${failure}`),
]);
console.log(JSON.stringify({ outputDir, viewports: results.length, failures }, null, 2));
if (failures.length) process.exitCode = 1;
