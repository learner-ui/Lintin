#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const labRoot = resolve(scriptDir, "..");
const artifactRoot = join(labRoot, "artifacts");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const browserPath = process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const runStamp = new Date().toISOString().replace(/[:.]/g, "-");
const outputDir = join(artifactRoot, `${runStamp}-episode-summary-matrix`);

const viewports = [
  { name: "phone-320", width: 320, height: 844 },
  { name: "phone-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "desktop-1024", width: 1024, height: 900 },
  { name: "desktop-1440", width: 1440, height: 900 },
];

async function fetchJson(path) {
  const response = await fetch(new URL(path, baseUrl));
  if (!response.ok) throw new Error(`Preflight ${path} returned HTTP ${response.status}.`);
  return response.json();
}

async function resolveEpisode() {
  const episodes = await fetchJson("/api/episodes?sort=newest&limit=100");
  for (const episode of episodes) {
    const detail = await fetchJson(`/api/episodes/${encodeURIComponent(episode.id)}`);
    const output = detail.ai?.knowledge?.output;
    const fallback = detail.insights;
    const outline = output?.outline || fallback?.outline || [];
    const qa = output?.qa || fallback?.outline?.filter((item) => item.preview) || [];
    if (detail.quality?.workspace_ready && outline.length && qa.length) {
      return { id: episode.id, title: episode.title, source: output ? "ai" : "fallback" };
    }
  }
  throw new Error("Episode Summary matrix needs one processed episode with populated outlines and Q&A.");
}

async function settleAtTop(page) {
  await page.evaluate(() => window.scrollTo(0, 0));
  for (let attempt = 0; attempt < 6; attempt += 1) {
    await page.waitForTimeout(100);
    const state = await page.evaluate(() => ({
      scrollTop: window.scrollY,
      scrimHeight: document.querySelector(".dashboard-scroll-scrim")?.getBoundingClientRect().height || 0,
      contextOpacity: Number.parseFloat(getComputedStyle(document.querySelector(".episode-topbar-context") || document.body).opacity),
    }));
    if (Math.abs(state.scrollTop) <= 0.5 && state.scrimHeight <= 0.5 && state.contextOpacity <= 0.01) return state;
    await page.evaluate(() => window.scrollTo(0, 0));
  }
  return page.evaluate(() => ({
    scrollTop: window.scrollY,
    scrimHeight: document.querySelector(".dashboard-scroll-scrim")?.getBoundingClientRect().height || 0,
    contextOpacity: Number.parseFloat(getComputedStyle(document.querySelector(".episode-topbar-context") || document.body).opacity),
  }));
}

async function readSummary(page) {
  return page.evaluate(() => {
    const rectFromValue = (value) => {
      if (!value) return null;
      return {
        x: +value.x.toFixed(2),
        y: +value.y.toFixed(2),
        width: +value.width.toFixed(2),
        height: +value.height.toFixed(2),
        right: +value.right.toFixed(2),
        bottom: +value.bottom.toFixed(2),
      };
    };
    const rect = (element) => element ? rectFromValue(element.getBoundingClientRect()) : null;
    const style = (element, pseudo = undefined) => {
      if (!element) return null;
      const value = getComputedStyle(element, pseudo);
      return {
        color: value.color,
        background: value.backgroundColor,
        borderColor: value.borderColor,
        borderRadius: value.borderRadius,
        fontFamily: value.fontFamily,
        fontSize: value.fontSize,
        fontWeight: value.fontWeight,
        lineHeight: value.lineHeight,
        marginTop: value.marginTop,
        padding: value.padding,
        display: value.display,
        listStylePosition: value.listStylePosition,
        transitionDuration: value.transitionDuration,
      };
    };
    const summary = document.querySelector(".workspace-content-summary .summary-view");
    const lead = summary?.querySelector(".summary-lead");
    const takeawaySection = summary?.querySelector(".summary-section");
    const takeawayList = summary?.querySelector(".summary-takeaway-list");
    const takeawayItem = takeawayList?.querySelector(":scope > li");
    const takeawayCopy = takeawayItem?.querySelector(":scope > .episode-translation-source-copy") || takeawayItem?.querySelector(":scope > span") || takeawayItem;
    const headings = [...(summary?.querySelectorAll(".summary-section-heading") || [])];
    const outlineSection = summary?.querySelector(".summary-outline-section");
    const outlineHeader = summary?.querySelector(".summary-outline-header");
    const outlineToggle = outlineHeader?.querySelector(".summary-outline-toggle");
    const outlineTitle = outlineHeader?.querySelector(".summary-outline-copy > h3");
    const timestamp = outlineHeader?.querySelector(".timestamp-pill");
    const locator = outlineHeader?.querySelector(".summary-outline-locate");
    const qaSection = summary?.querySelector(".summary-qa-section");
    const qaQuestion = qaSection?.querySelector(".qa-question-row h3");
    const qaQuestionText = qaQuestion?.querySelector(":scope > span:last-child");
    const qaAnswer = qaSection?.querySelector(".qa-answer");
    const qaAnswerPrefix = qaAnswer?.querySelector(":scope .qa-answer-prefix");
    const qaAnswerSource = qaAnswer?.querySelector(":scope .episode-translation-source-copy");
    const qaAnswerSecondary = qaAnswer?.querySelector(":scope .episode-translation-secondary-copy");
    const mainStage = document.querySelector(".main-stage");
    return {
      viewport: {
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        visualWidth: window.visualViewport?.width || window.innerWidth,
      },
      scrollTop: window.scrollY,
      mainStage: rect(mainStage),
      summary: { rect: rect(summary), style: style(summary) },
      lead: { rect: rect(lead), style: style(lead) },
      takeawaySection: rect(takeawaySection),
      takeawayList: { rect: rect(takeawayList), style: style(takeawayList) },
      takeawayItem: { rect: rect(takeawayItem), style: style(takeawayItem), marker: style(takeawayItem, "::marker") },
      takeawayCopy: { rect: rect(takeawayCopy), firstLine: rectFromValue(takeawayCopy?.getClientRects?.()[0]), style: style(takeawayCopy) },
      heading: { rect: rect(headings[0]), style: style(headings[0]), icon: rect(headings[0]?.querySelector("svg")) },
      headingLabels: headings.map((heading) => (heading.querySelector("strong")?.textContent || "").trim()),
      outlineSection: rect(outlineSection),
      outlineButton: { rect: rect(outlineHeader), style: style(outlineHeader), expanded: outlineToggle?.getAttribute("aria-expanded") },
      outlineTitle: { rect: rect(outlineTitle), style: style(outlineTitle) },
      timestamp: { rect: rect(timestamp), style: style(timestamp) },
      locator: { rect: rect(locator), style: style(locator) },
      qaSection: rect(qaSection),
      qaQuestion: { rect: rect(qaQuestion), style: style(qaQuestion) },
      qaQuestionText: { rect: rect(qaQuestionText), style: style(qaQuestionText) },
      qaAnswer: { rect: rect(qaAnswer), style: style(qaAnswer) },
      qaAnswerPrefix: { rect: rect(qaAnswerPrefix), firstLine: rectFromValue(qaAnswerPrefix?.getClientRects?.()[0]), style: style(qaAnswerPrefix) },
      qaAnswerSource: { rect: rect(qaAnswerSource), firstLine: rectFromValue(qaAnswerSource?.getClientRects?.()[0]), style: style(qaAnswerSource) },
      qaAnswerSecondary: { rect: rect(qaAnswerSecondary), firstLine: rectFromValue(qaAnswerSecondary?.getClientRects?.()[0]), style: style(qaAnswerSecondary) },
      inlineModelControls: summary?.querySelectorAll("select, .summary-ai-provider, .summary-ai-cta, .ai-regenerate-controls").length || 0,
      horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

async function readOutlineInteraction(page) {
  return page.evaluate(() => {
    const toggle = document.querySelector(".summary-outline-toggle");
    const play = document.querySelector(".summary-outline-play");
    const locate = document.querySelector(".summary-outline-locate");
    const labelledBy = toggle?.getAttribute("aria-labelledby");
    const located = document.querySelector(".workspace-side-panel .transcript-visual-block.located");
    const panel = document.querySelector(".workspace-pane-scroll");
    const media = document.querySelector("audio");
    const rect = (element) => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return { top: +value.top.toFixed(2), bottom: +value.bottom.toFixed(2), height: +value.height.toFixed(2) };
    };
    return {
      expanded: toggle?.getAttribute("aria-expanded"),
      regionHidden: document.querySelector(".summary-outline-region")?.getAttribute("aria-hidden"),
      split: Boolean(document.querySelector(".workspace-side-panel")),
      playerMounted: Boolean(document.querySelector(".global-player")),
      mediaPaused: media?.paused ?? null,
      mediaReadyState: media?.readyState ?? null,
      mediaDuration: media?.duration ?? null,
      url: window.location.href,
      nestedButtons: document.querySelectorAll("button button").length,
      controls: {
        toggle: { name: labelledBy ? document.getElementById(labelledBy)?.textContent?.trim() : null, tabIndex: toggle?.tabIndex },
        play: { name: play?.getAttribute("aria-label"), tabIndex: play?.tabIndex },
        locate: { name: locate?.getAttribute("aria-label"), tabIndex: locate?.tabIndex },
      },
      located: rect(located),
      panel: rect(panel),
    };
  });
}

async function readWorkspaceAnchorState(page, anchorId = "summary-outline-0") {
  return page.evaluate((expectedAnchorId) => {
    const rect = (element) => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return {
        top: +value.top.toFixed(2),
        bottom: +value.bottom.toFixed(2),
        height: +value.height.toFixed(2),
      };
    };
    const workspace = document.querySelector(".episode-workspace");
    const split = Boolean(document.querySelector(".episode-layout.is-split"));
    const workspaceOverflow = workspace ? getComputedStyle(workspace).overflowY : null;
    const workspaceOwnsScroll = Boolean(split
      && workspace
      && /(auto|scroll)/.test(workspaceOverflow)
      && workspace.scrollHeight > workspace.clientHeight + 1);
    const anchor = document.querySelector(`[data-workspace-scroll-anchor="${expectedAnchorId}"]`);
    const transcript = document.querySelector(".workspace-pane-scroll");
    const located = document.querySelector(".workspace-side-panel .transcript-visual-block.located");
    return {
      split,
      url: window.location.href,
      anchor: rect(anchor),
      scrollOwner: workspaceOwnsScroll ? "workspace" : "window",
      scrollTop: workspaceOwnsScroll ? workspace.scrollTop : window.scrollY,
      windowScrollY: window.scrollY,
      workspaceScrollTop: workspace?.scrollTop ?? null,
      workspaceOverflowAnchor: workspace ? getComputedStyle(workspace).overflowAnchor : null,
      transcriptScrollTop: transcript?.scrollTop ?? null,
      transcript: rect(transcript),
      located: rect(located),
    };
  }, anchorId);
}

function nearly(value, target, tolerance = 0.75) {
  return Number.isFinite(value) && Math.abs(value - target) <= tolerance;
}

function pushIf(failures, condition, message) {
  if (condition) failures.push(message);
}

async function clickAtCenter(page, locator) {
  await locator.evaluate((element) => element.scrollIntoView({ behavior: "instant", block: "center", inline: "center" }));
  await page.waitForTimeout(120);
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error("Could not resolve pointer target geometry.");
  const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  const hit = await page.evaluate(({ x, y }) => {
    const element = document.elementFromPoint(x, y);
    const owner = element?.closest("button");
    return {
      tag: element?.tagName || null,
      className: typeof element?.className === "string" ? element.className : null,
      ownerClassName: typeof owner?.className === "string" ? owner.className : null,
    };
  }, point);
  await page.mouse.click(point.x, point.y);
  return hit;
}

async function clickAtVisibleCenter(page, locator) {
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error("Could not resolve visible pointer target geometry.");
  const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  const hit = await page.evaluate(({ x, y }) => {
    const element = document.elementFromPoint(x, y);
    const owner = element?.closest("button");
    return {
      tag: element?.tagName || null,
      className: typeof element?.className === "string" ? element.className : null,
      ownerClassName: typeof owner?.className === "string" ? owner.className : null,
    };
  }, point);
  await page.mouse.click(point.x, point.y);
  return hit;
}

async function runViewport(browser, episode, viewport) {
  const context = await browser.newContext({
    viewport,
    screen: viewport,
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
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  try {
    await page.goto(`${baseUrl}/dashboard/episodes/${episode.id}`, { waitUntil: "networkidle", timeout: 45_000 });
    await page.locator(".workspace-content-summary .summary-view").waitFor({ state: "visible", timeout: 15_000 });
    await page.evaluate(() => document.fonts.ready);
    const settled = await settleAtTop(page);
    const state = await readSummary(page);
    const compact = viewport.width <= 1023;
    const expectedWidth = viewport.width === 320 ? 288 : viewport.width === 390 ? 358 : viewport.width === 768 ? 720 : 672;
    const expectedTop = viewport.width <= 639 ? 274 : viewport.width <= 1023 ? 322 : 358;
    const expectedFontSize = compact ? "16px" : "18px";
    const expectedBodyLine = compact ? "24px" : "28px";
    const expectedLeadLine = compact ? "26px" : "29.25px";
    const centeredX = state.mainStage && state.summary.rect
      ? state.mainStage.x + (state.mainStage.width - state.summary.rect.width) / 2
      : Number.NaN;

    pushIf(failures, !nearly(settled.scrollTop, 0), `top state retained scrollTop ${settled.scrollTop}`);
    pushIf(failures, !nearly(settled.scrimHeight, 0), `top state retained ${settled.scrimHeight}px scrim`);
    pushIf(failures, !state.summary.rect || !nearly(state.summary.rect.width, expectedWidth), `Summary width is ${state.summary.rect?.width}, expected ${expectedWidth}`);
    pushIf(failures, !state.summary.rect || !nearly(state.summary.rect.x, centeredX), `Summary x ${state.summary.rect?.x} is not centered at ${centeredX}`);
    pushIf(failures, !state.summary.rect || !nearly(state.summary.rect.y, expectedTop, 1), `Summary top is ${state.summary.rect?.y}, expected ${expectedTop}`);
    pushIf(failures, state.summary.style?.fontSize !== expectedFontSize, `Summary font-size is ${state.summary.style?.fontSize}, expected ${expectedFontSize}`);
    pushIf(failures, state.lead.style?.fontSize !== expectedFontSize || state.lead.style?.lineHeight !== expectedLeadLine, `lead typography is ${state.lead.style?.fontSize}/${state.lead.style?.lineHeight}`);
    pushIf(failures, state.heading.style?.fontSize !== expectedFontSize || state.heading.style?.lineHeight !== expectedBodyLine, `heading typography is ${state.heading.style?.fontSize}/${state.heading.style?.lineHeight}`);
    pushIf(failures, state.heading.style?.color !== "rgb(138, 132, 146)", `heading color is ${state.heading.style?.color}`);
    pushIf(failures, !nearly(state.heading.icon?.width, 20) || !nearly(state.heading.icon?.height, 20), `heading icon is ${JSON.stringify(state.heading.icon)}`);
    pushIf(failures, state.headingLabels.join("|") !== "关键要点|内容提纲|问答", `section order is ${state.headingLabels.join("|")}`);
    pushIf(failures, !nearly(state.takeawaySection?.y - state.lead.rect?.bottom, 16), `lead → Takeaways gap is ${state.takeawaySection?.y - state.lead.rect?.bottom}`);
    pushIf(failures, state.takeawayList?.style?.listStylePosition !== "inside", `Takeaways list marker position is ${state.takeawayList?.style?.listStylePosition}`);
    pushIf(failures, state.takeawayCopy?.style?.display !== "inline", `Takeaway source copy is ${state.takeawayCopy?.style?.display}, expected inline marker flow`);
    pushIf(failures, !state.takeawayItem?.rect || !state.takeawayCopy?.firstLine || Math.abs(state.takeawayCopy.firstLine.top - state.takeawayItem.rect.top) > 4, `Takeaway marker and source copy are on different rows: ${JSON.stringify({ item: state.takeawayItem, copy: state.takeawayCopy })}`);
    pushIf(failures, !state.takeawayItem?.rect || !state.takeawayCopy?.firstLine || state.takeawayCopy.firstLine.left <= state.takeawayItem.rect.left, `Takeaway marker does not occupy the inline lead position: ${JSON.stringify({ item: state.takeawayItem, copy: state.takeawayCopy })}`);
    pushIf(failures, !nearly(state.outlineSection?.y - state.takeawaySection?.bottom, 32), `Takeaways → Outlines gap is ${state.outlineSection?.y - state.takeawaySection?.bottom}`);
    pushIf(failures, !nearly(state.qaSection?.y - state.outlineSection?.bottom, 32), `Outlines → Q&A gap is ${state.qaSection?.y - state.outlineSection?.bottom}`);
    pushIf(failures, state.outlineButton.style?.fontSize !== expectedFontSize || state.outlineButton.style?.lineHeight !== expectedBodyLine, `outline row typography is ${state.outlineButton.style?.fontSize}/${state.outlineButton.style?.lineHeight}`);
    pushIf(failures, (state.outlineButton.rect?.height || 0) < (compact ? 92 : 96) - 0.75, `outline row is too short: ${state.outlineButton.rect?.height}`);
    pushIf(failures, !nearly(state.timestamp.rect?.height, 28) || state.timestamp.style?.fontSize !== "14px" || state.timestamp.style?.lineHeight !== "20px", `timestamp geometry/type is ${JSON.stringify(state.timestamp)}`);
    pushIf(failures, !nearly(state.locator.rect?.width, 41) || !nearly(state.locator.rect?.height, 28), `locator is ${JSON.stringify(state.locator.rect)}`);
    pushIf(failures, state.qaQuestion.style?.fontSize !== expectedFontSize || state.qaQuestion.style?.lineHeight !== expectedBodyLine, `Q typography is ${state.qaQuestion.style?.fontSize}/${state.qaQuestion.style?.lineHeight}`);
    pushIf(failures, state.qaQuestionText.style?.color !== state.qaQuestion.style?.color, `Q text color ${state.qaQuestionText.style?.color} does not inherit heading color ${state.qaQuestion.style?.color}`);
    pushIf(failures, state.qaAnswer.style?.padding !== "12px" || state.qaAnswer.style?.borderRadius !== "6px" || state.qaAnswer.style?.background !== "rgb(245, 241, 234)", `answer surface is ${JSON.stringify(state.qaAnswer.style)}`);
    pushIf(failures, state.qaAnswerPrefix?.style?.display !== "inline", `answer prefix display is ${state.qaAnswerPrefix?.style?.display}, expected inline`);
    pushIf(failures, state.qaAnswerSource?.style?.display !== "inline", `answer source display is ${state.qaAnswerSource?.style?.display}, expected inline after A:`);
    pushIf(failures, !state.qaAnswerPrefix?.firstLine || !state.qaAnswerSource?.firstLine || Math.abs(state.qaAnswerPrefix.firstLine.top - state.qaAnswerSource.firstLine.top) > 2, `A: and answer source are on different rows: ${JSON.stringify({ prefix: state.qaAnswerPrefix, source: state.qaAnswerSource })}`);
    pushIf(failures, !state.qaAnswerPrefix?.rect || !state.qaAnswerSource?.firstLine || state.qaAnswerSource.firstLine.left <= state.qaAnswerPrefix.rect.right, `answer source does not follow A: inline: ${JSON.stringify({ prefix: state.qaAnswerPrefix, source: state.qaAnswerSource })}`);
    pushIf(failures, Boolean(state.qaAnswerSecondary?.style && state.qaAnswerSecondary.style.display !== "block"), `answer translation is ${state.qaAnswerSecondary?.style?.display}, expected block`);
    pushIf(failures, state.inlineModelControls !== 0, `Summary still mounts ${state.inlineModelControls} model controls`);
    pushIf(failures, Math.abs(state.horizontalOverflow) > 0.5, `horizontal overflow is ${state.horizontalOverflow}px`);
    pushIf(failures, !nearly(state.viewport.visualWidth, viewport.width, 1) || state.viewport.scrollWidth !== state.viewport.clientWidth, `visual viewport is ${JSON.stringify(state.viewport)}`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-top.png`), fullPage: false });
    const firstOutline = page.locator(".summary-outline-toggle").first();
    const firstTitle = page.locator(".summary-outline-copy > h3").first();
    const firstChevron = page.locator(".summary-outline-chevron").first();
    const firstPlay = page.locator(".summary-outline-play").first();
    const deepLocate = page.locator(".summary-outline-locate").last();
    const firstRegion = page.locator(".summary-outline-region").first();
    const initialInteraction = await readOutlineInteraction(page);
    pushIf(failures, initialInteraction.nestedButtons !== 0, `Outline has ${initialInteraction.nestedButtons} nested buttons`);
    pushIf(failures, !initialInteraction.controls.toggle.name || !initialInteraction.controls.play.name || !initialInteraction.controls.locate.name, `Outline controls lack accessible names: ${JSON.stringify(initialInteraction.controls)}`);
    pushIf(failures, new Set(Object.values(initialInteraction.controls).map((control) => control.name)).size !== 3, `Outline control names are not distinct: ${JSON.stringify(initialInteraction.controls)}`);
    pushIf(failures, Object.values(initialInteraction.controls).some((control) => control.tabIndex !== 0), `Outline controls are not independently focusable: ${JSON.stringify(initialInteraction.controls)}`);

    const titleHit = await clickAtCenter(page, firstTitle);
    pushIf(failures, titleHit.ownerClassName !== "summary-outline-toggle", `row title does not resolve to the full-row toggle: ${JSON.stringify(titleHit)}`);
    await page.waitForTimeout(80);
    const rowOpenInteraction = await readOutlineInteraction(page);
    const clickOpen = {
      expanded: await firstOutline.getAttribute("aria-expanded"),
      hidden: await firstRegion.getAttribute("aria-hidden"),
      regionHeight: await firstRegion.evaluate((element) => element.getBoundingClientRect().height),
      regionTransition: await firstRegion.evaluate((element) => getComputedStyle(element).transitionDuration),
    };
    pushIf(failures, clickOpen.expanded !== "true" || clickOpen.hidden !== "false" || clickOpen.regionHeight <= 0, `row title click did not open outline: ${JSON.stringify(clickOpen)}`);
    pushIf(failures, rowOpenInteraction.playerMounted || rowOpenInteraction.split, `row title click caused a forbidden side effect: ${JSON.stringify(rowOpenInteraction)}`);
    pushIf(failures, clickOpen.regionTransition !== "0s", `reduced-motion region transition is ${clickOpen.regionTransition}`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-outline-open.png`), fullPage: false });

    const caretHit = await clickAtCenter(page, firstChevron);
    pushIf(failures, caretHit.ownerClassName !== "summary-outline-toggle", `caret does not resolve to the full-row toggle: ${JSON.stringify(caretHit)}`);
    await page.waitForTimeout(40);
    const caretClosed = await readOutlineInteraction(page);
    pushIf(failures, caretClosed.expanded !== "false" || caretClosed.playerMounted || caretClosed.split, `caret click did not only close outline: ${JSON.stringify(caretClosed)}`);

    await firstOutline.focus();
    await firstOutline.press("Enter");
    await page.waitForTimeout(40);
    const enterInteraction = await readOutlineInteraction(page);
    pushIf(failures, enterInteraction.expanded !== "true" || enterInteraction.playerMounted || enterInteraction.split, `Enter did not only open outline: ${JSON.stringify(enterInteraction)}`);
    await firstOutline.press("Space");
    await page.waitForTimeout(40);
    const spaceInteraction = await readOutlineInteraction(page);
    pushIf(failures, spaceInteraction.expanded !== "false" || spaceInteraction.playerMounted || spaceInteraction.split, `Space did not only close outline: ${JSON.stringify(spaceInteraction)}`);

    const playHit = await clickAtCenter(page, firstPlay);
    pushIf(failures, !playHit.ownerClassName?.includes("summary-outline-play"), `Play center is not owned by Play: ${JSON.stringify(playHit)}`);
    await page.waitForFunction(() => {
      const media = document.querySelector("audio");
      return Boolean(document.querySelector(".global-player") && media && !media.paused && media.readyState >= 2 && Number.isFinite(media.duration) && media.duration > 0);
    }, null, { timeout: 15_000 });
    const playInteraction = await readOutlineInteraction(page);
    pushIf(failures, playInteraction.expanded !== "false" || playInteraction.split || !playInteraction.playerMounted || playInteraction.mediaPaused !== false, `Play did not only start playback: ${JSON.stringify(playInteraction)}`);
    pushIf(failures, (playInteraction.mediaReadyState || 0) < 2 || !Number.isFinite(playInteraction.mediaDuration) || playInteraction.mediaDuration <= 0, `Play did not load decodable media: ${JSON.stringify(playInteraction)}`);
    await page.locator('.global-player button[aria-label="暂停"]').click();
    await page.waitForFunction(() => document.querySelector("audio")?.paused === true, null, { timeout: 5_000 });

    const locateAnchorId = await deepLocate.evaluate((element) => element.closest("[data-workspace-scroll-anchor]")?.getAttribute("data-workspace-scroll-anchor"));
    if (!locateAnchorId) throw new Error("Could not resolve the deep Outline anchor id.");
    await deepLocate.evaluate((element) => element.scrollIntoView({ behavior: "instant", block: "center", inline: "center" }));
    await page.waitForTimeout(120);
    let layoutButtonContinuity = null;
    const transcriptLayoutButton = page.locator('.workspace-view-controls button[aria-label="逐字稿双栏"]');
    if (viewport.width >= 1024) {
      const layoutOpenBefore = await readWorkspaceAnchorState(page, locateAnchorId);
      const layoutOpenHit = await clickAtVisibleCenter(page, transcriptLayoutButton);
      pushIf(failures, layoutOpenHit.ownerClassName !== "", `Transcript layout center is not owned by the layout button: ${JSON.stringify(layoutOpenHit)}`);
      await page.locator(".workspace-side-panel").waitFor({ state: "visible", timeout: 10_000 });
      await page.waitForFunction(() => new URL(window.location.href).searchParams.get("layout") === "transcript", null, { timeout: 10_000 });
      const layoutOpenFrame0 = await readWorkspaceAnchorState(page, locateAnchorId);
      await page.waitForTimeout(80);
      const layoutOpenFrame80 = await readWorkspaceAnchorState(page, locateAnchorId);
      pushIf(failures, !layoutOpenBefore.anchor || !layoutOpenFrame0.anchor || !layoutOpenFrame80.anchor
        || !nearly(layoutOpenFrame0.anchor.top, layoutOpenBefore.anchor.top, 1)
        || !nearly(layoutOpenFrame80.anchor.top, layoutOpenBefore.anchor.top, 1), `Layout button open shifted the Summary anchor: ${JSON.stringify({ before: layoutOpenBefore, frame0: layoutOpenFrame0, frame80: layoutOpenFrame80 })}`);
      pushIf(failures, layoutOpenFrame0.located || layoutOpenFrame80.located, `Layout button open created a Transcript locate highlight: ${JSON.stringify({ frame0: layoutOpenFrame0, frame80: layoutOpenFrame80 })}`);
      await clickAtVisibleCenter(page, page.getByRole("button", { name: "关闭逐字稿侧栏" }));
      await page.waitForFunction(() => !document.querySelector(".workspace-side-panel") && !new URL(window.location.href).searchParams.has("layout"), null, { timeout: 10_000 });
      const layoutClose = await readWorkspaceAnchorState(page, locateAnchorId);
      pushIf(failures, layoutClose.split || !layoutClose.anchor || !nearly(layoutClose.anchor.top, layoutOpenBefore.anchor.top, 1), `Layout button close did not restore the Summary anchor: ${JSON.stringify({ before: layoutOpenBefore, close: layoutClose })}`);
      layoutButtonContinuity = {
        before: layoutOpenBefore,
        openFrames: [layoutOpenFrame0, layoutOpenFrame80],
        close: layoutClose,
      };
    } else {
      pushIf(failures, await transcriptLayoutButton.isVisible(), `Transcript layout control is unexpectedly visible at ${viewport.width}px`);
    }

    const locateAnchorBefore = await readWorkspaceAnchorState(page, locateAnchorId);
    const locateHit = await clickAtVisibleCenter(page, deepLocate);
    pushIf(failures, !locateHit.ownerClassName?.includes("summary-outline-locate"), `Locate center is not owned by Locate: ${JSON.stringify(locateHit)}`);
    await page.locator(".workspace-side-panel").waitFor({ state: "visible", timeout: 10_000 });
    await page.locator(".workspace-side-panel .transcript-visual-block.located").waitFor({ state: "attached", timeout: 10_000 });
    const locateFrame0 = await readWorkspaceAnchorState(page, locateAnchorId);
    await page.waitForTimeout(80);
    const locateFrame80 = await readWorkspaceAnchorState(page, locateAnchorId);
    await page.waitForTimeout(320);
    const locateFrame400 = await readWorkspaceAnchorState(page, locateAnchorId);
    const locateInteraction = await readOutlineInteraction(page);
    pushIf(failures, locateInteraction.expanded !== "false" || !locateInteraction.split || locateInteraction.mediaPaused !== true, `Locate did not only open paused Transcript split: ${JSON.stringify(locateInteraction)}`);
    pushIf(failures, !new URL(locateInteraction.url).searchParams.has("layout") || new URL(locateInteraction.url).searchParams.get("layout") !== "transcript", `Locate URL did not enter Transcript split: ${locateInteraction.url}`);
    pushIf(failures, !locateInteraction.located || !locateInteraction.panel || locateInteraction.located.bottom <= locateInteraction.panel.top || locateInteraction.located.top >= locateInteraction.panel.bottom, `Locate target is not visible in Transcript pane: ${JSON.stringify(locateInteraction)}`);
    pushIf(failures, !locateAnchorBefore.anchor || !locateFrame400.anchor || !nearly(locateFrame400.anchor.top, locateAnchorBefore.anchor.top, 1), `Locate shifted the Summary anchor: ${JSON.stringify({ before: locateAnchorBefore, after: locateFrame400 })}`);
    const locateTranscriptFrames = [locateFrame0, locateFrame80, locateFrame400]
      .map((frame) => frame.transcriptScrollTop)
      .filter(Number.isFinite);
    pushIf(failures, locateTranscriptFrames.length !== 3 || Math.max(...locateTranscriptFrames) - Math.min(...locateTranscriptFrames) > 1, `Locate used a visible Transcript scroll journey: ${JSON.stringify(locateTranscriptFrames)}`);
    const locateTargetFrames = [locateFrame0, locateFrame80, locateFrame400]
      .map((frame) => frame.located?.top)
      .filter(Number.isFinite);
    pushIf(failures, locateTargetFrames.length !== 3 || Math.max(...locateTargetFrames) - Math.min(...locateTargetFrames) > 1, `Locate target moved across sampled frames: ${JSON.stringify(locateTargetFrames)}`);

    const closeButton = page.getByRole("button", { name: "关闭逐字稿侧栏" });
    await clickAtVisibleCenter(page, closeButton);
    await page.waitForFunction(() => !document.querySelector(".workspace-side-panel") && !new URL(window.location.href).searchParams.has("layout"), null, { timeout: 10_000 });
    const closeState = await readWorkspaceAnchorState(page, locateAnchorId);
    pushIf(failures, closeState.split || !locateAnchorBefore.anchor || !closeState.anchor || !nearly(closeState.anchor.top, locateAnchorBefore.anchor.top, 1), `Close did not restore the Summary anchor: ${JSON.stringify({ before: locateAnchorBefore, close: closeState })}`);

    const repeatBefore = await readWorkspaceAnchorState(page, locateAnchorId);
    await clickAtVisibleCenter(page, deepLocate);
    await page.locator(".workspace-side-panel .transcript-visual-block.located").waitFor({ state: "attached", timeout: 10_000 });
    await page.waitForTimeout(80);
    const repeatOpen = await readWorkspaceAnchorState(page, locateAnchorId);
    await clickAtVisibleCenter(page, page.getByRole("button", { name: "关闭逐字稿侧栏" }));
    await page.waitForFunction(() => !document.querySelector(".workspace-side-panel") && !new URL(window.location.href).searchParams.has("layout"), null, { timeout: 10_000 });
    const repeatClose = await readWorkspaceAnchorState(page, locateAnchorId);
    pushIf(failures, !repeatBefore.anchor || !repeatOpen.anchor || !repeatClose.anchor
      || !nearly(repeatOpen.anchor.top, repeatBefore.anchor.top, 1)
      || !nearly(repeatClose.anchor.top, repeatBefore.anchor.top, 1), `Repeated split cycle shifted the Summary anchor: ${JSON.stringify({ repeatBefore, repeatOpen, repeatClose })}`);

    const anchorContinuity = {
      layoutButton: layoutButtonContinuity,
      before: locateAnchorBefore,
      locateFrames: [locateFrame0, locateFrame80, locateFrame400],
      close: closeState,
      repeatBefore,
      repeatOpen,
      repeatClose,
    };
    return { viewport, state, settled, initialInteraction, rowOpenInteraction, clickOpen, caretClosed, enterInteraction, spaceInteraction, playInteraction, locateInteraction, anchorContinuity, runtimeErrors, failures };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const episode = await resolveEpisode();
const browser = await chromium.launch({ executablePath: browserPath, headless: true });
const results = [];
try {
  for (const viewport of viewports) results.push(await runViewport(browser, episode, viewport));
} finally {
  await browser.close();
}

const report = {
  generatedAt: new Date().toISOString(),
  baseUrl,
  episode,
  summary: {
    viewportCount: results.length,
    failureCount: results.reduce((total, result) => total + result.failures.length + result.runtimeErrors.length, 0),
  },
  results,
};
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({ outputDir, ...report.summary }, null, 2)}\n`);
if (report.summary.failureCount) process.exitCode = 1;
