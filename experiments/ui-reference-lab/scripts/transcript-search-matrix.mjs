#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const labRoot = resolve(scriptDir, "..");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const browserPath = process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const outputDir = join(labRoot, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-transcript-search-matrix`);
const episodeId = process.env.UI_LAB_EPISODE_ID || "4257";
const resultQuery = process.env.UI_LAB_SEARCH_QUERY || "凯乐石";
const overflowQuery = process.env.UI_LAB_OVERFLOW_QUERY || "的";
const noResultQuery = "__pnlab_transcript_search_no_match__";
const viewports = [
  { name: "phone-320", width: 320, height: 720, hasTouch: true, isMobile: true },
  { name: "phone-390", width: 390, height: 844, hasTouch: true, isMobile: true },
  { name: "tablet-768", width: 768, height: 1024, hasTouch: true, isMobile: false },
  { name: "desktop-1024", width: 1024, height: 900, hasTouch: false, isMobile: false },
  { name: "desktop-1440", width: 1440, height: 1000, hasTouch: false, isMobile: false },
];

function closeEnough(actual, expected, tolerance = 1) {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance;
}

function compactRect(value) {
  return value ? Object.fromEntries(["x", "y", "width", "height", "top", "right", "bottom", "left"]
    .map((key) => [key, +value[key].toFixed(2)])) : null;
}

async function preflight() {
  const response = await fetch(new URL(`/api/episodes/${episodeId}`, baseUrl));
  if (!response.ok) throw new Error(`Episode ${episodeId} returned HTTP ${response.status}.`);
  const detail = await response.json();
  const transcript = JSON.stringify({
    transcript: detail.transcript,
    segments: detail.segments,
    sentences: detail.sentences,
    markdown: detail.transcript_markdown,
  });
  if (!transcript.includes(resultQuery)) {
    throw new Error(`Episode ${episodeId} does not contain required search query ${JSON.stringify(resultQuery)}.`);
  }
  return { id: episodeId, title: detail.title || "" };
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

async function openSearch(page, trigger) {
  await trigger.click();
  const panel = page.locator(".transcript-search-panel");
  await panel.waitFor({ state: "visible" });
  await page.waitForTimeout(230);
  return panel;
}

async function measureOpenState(page) {
  return page.evaluate(() => {
    const panel = document.querySelector(".transcript-search-panel");
    const header = panel?.querySelector(":scope > header");
    const title = header?.querySelector("h2");
    const close = header?.querySelector("button");
    const form = panel?.querySelector(":scope > form");
    const input = form?.querySelector("input");
    const submit = form?.querySelector(".transcript-search-submit");
    const results = panel?.querySelector(".transcript-search-results");
    const visualViewport = window.visualViewport;
    const rect = (element) => {
      if (!(element instanceof Element)) return null;
      const value = element.getBoundingClientRect();
      return Object.fromEntries(["x", "y", "width", "height", "top", "right", "bottom", "left"]
        .map((key) => [key, value[key]]));
    };
    const style = (element) => element instanceof Element ? getComputedStyle(element) : null;
    const panelStyle = style(panel);
    const titleStyle = style(title);
    const inputStyle = style(input);
    const resultsStyle = style(results);
    const outsideX = 8;
    const outsideY = Math.min(innerHeight - 8, Math.max(8, (rect(panel)?.bottom || 0) + 8));
    const outsideHit = document.elementFromPoint(outsideX, outsideY);
    return {
      visualViewport: visualViewport ? {
        width: visualViewport.width,
        height: visualViewport.height,
        offsetLeft: visualViewport.offsetLeft,
        offsetTop: visualViewport.offsetTop,
      } : null,
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      panel: rect(panel),
      header: rect(header),
      close: rect(close),
      form: rect(form),
      input: rect(input),
      submit: rect(submit),
      results: rect(results),
      panelStyle: panelStyle ? {
        position: panelStyle.position,
        borderRadius: Number.parseFloat(panelStyle.borderRadius),
        borderWidth: Number.parseFloat(panelStyle.borderTopWidth),
        background: panelStyle.backgroundColor,
        boxShadow: panelStyle.boxShadow,
        overflowX: panelStyle.overflowX,
        overflowY: panelStyle.overflowY,
      } : null,
      titleStyle: titleStyle ? {
        fontSize: Number.parseFloat(titleStyle.fontSize),
        lineHeight: Number.parseFloat(titleStyle.lineHeight),
        fontWeight: titleStyle.fontWeight,
      } : null,
      inputStyle: inputStyle ? {
        fontSize: Number.parseFloat(inputStyle.fontSize),
        lineHeight: Number.parseFloat(inputStyle.lineHeight),
        borderRadius: Number.parseFloat(inputStyle.borderRadius),
      } : null,
      resultsStyle: resultsStyle ? {
        borderTopWidth: Number.parseFloat(resultsStyle.borderTopWidth),
      } : null,
      portalParent: panel?.parentElement?.tagName || null,
      ariaModal: panel?.getAttribute("aria-modal"),
      backdrops: document.querySelectorAll(".transcript-dialog-backdrop").length,
      activeLabel: document.activeElement?.getAttribute("aria-label") || "",
      body: {
        overflow: getComputedStyle(document.body).overflow,
        pointerEvents: getComputedStyle(document.body).pointerEvents,
      },
      html: {
        overflow: getComputedStyle(document.documentElement).overflow,
        pointerEvents: getComputedStyle(document.documentElement).pointerEvents,
      },
      outsideHit: {
        x: outsideX,
        y: outsideY,
        insidePanel: Boolean(outsideHit?.closest(".transcript-search-panel")),
        backdrop: Boolean(outsideHit?.closest(".transcript-dialog-backdrop")),
      },
    };
  });
}

async function measureResults(page) {
  return page.evaluate(() => {
    const count = document.querySelector(".transcript-search-count");
    const list = document.querySelector(".transcript-search-list");
    const rows = [...document.querySelectorAll(".transcript-search-list > button")];
    const first = rows[0];
    const label = first?.querySelector(".transcript-search-result-label");
    const copy = first?.querySelector(".transcript-search-result-text");
    const mark = first?.querySelector("mark");
    const arrow = first?.querySelector(":scope > svg");
    const rect = (element) => element instanceof Element ? element.getBoundingClientRect() : null;
    const countRect = rect(count);
    const listRect = rect(list);
    const labelStyle = label ? getComputedStyle(label) : null;
    const copyStyle = copy ? getComputedStyle(copy) : null;
    const markStyle = mark ? getComputedStyle(mark) : null;
    const listStyle = list ? getComputedStyle(list) : null;
    const countStyle = count ? getComputedStyle(count) : null;
    return {
      countText: count?.textContent?.trim() || "",
      countHeight: countRect?.height || 0,
      countBackground: countStyle?.backgroundColor || "",
      countColor: countStyle?.color || "",
      rowCount: rows.length,
      markedRows: rows.filter((row) => row.querySelector("mark")).length,
      arrows: rows.filter((row) => row.querySelector(":scope > svg")).length,
      list: listRect ? {
        height: listRect.height,
        clientHeight: list.clientHeight,
        scrollHeight: list.scrollHeight,
        scrollTop: list.scrollTop,
      } : null,
      listGap: listStyle ? Number.parseFloat(listStyle.rowGap) : Number.NaN,
      listOverflowY: listStyle?.overflowY || "",
      label: label ? {
        text: label.textContent?.trim() || "",
        fontSize: Number.parseFloat(labelStyle.fontSize),
        lineHeight: Number.parseFloat(labelStyle.lineHeight),
        borderRadius: Number.parseFloat(labelStyle.borderRadius),
      } : null,
      copy: copy ? {
        fontSize: Number.parseFloat(copyStyle.fontSize),
        lineHeight: Number.parseFloat(copyStyle.lineHeight),
      } : null,
      markBackground: markStyle?.backgroundColor || "",
      arrow: arrow ? { width: rect(arrow).width, height: rect(arrow).height } : null,
    };
  });
}

function assertEmptyGeometry(state, viewport, failures) {
  const visual = state.visualViewport || { width: state.clientWidth, offsetLeft: 0, offsetTop: 0 };
  const isPhone = viewport.width < 640;
  const expectedWidth = isPhone ? visual.width : 512;
  const expectedX = isPhone ? visual.offsetLeft : visual.offsetLeft + visual.width - 24 - 512;
  const expectedY = isPhone ? visual.offsetTop : visual.offsetTop + 8;
  const expectedInputWidth = isPhone ? expectedWidth - 90 : 422;
  const dimensions = [
    ["panel width", state.panel?.width, expectedWidth],
    ["panel x", state.panel?.x, expectedX],
    ["panel y", state.panel?.y, expectedY],
    ["panel height", state.panel?.height, 167],
    ["header height", state.header?.height, 40],
    ["close width", state.close?.width, 40],
    ["close height", state.close?.height, 40],
    ["form height", state.form?.height, 40],
    ["input width", state.input?.width, expectedInputWidth],
    ["input height", state.input?.height, 40],
    ["submit width", state.submit?.width, 48],
    ["submit height", state.submit?.height, 40],
    ["empty results height", state.results?.height, 53],
  ];
  for (const [label, actual, expected] of dimensions) {
    if (!closeEnough(actual, expected)) failures.push(`${label} ${actual}, expected ${expected}`);
  }
  if (state.panelStyle?.position !== "fixed") failures.push(`panel position is ${state.panelStyle?.position}`);
  if (!closeEnough(state.panelStyle?.borderRadius, isPhone ? 0 : 8)) failures.push(`panel radius is ${state.panelStyle?.borderRadius}`);
  if (!closeEnough(state.panelStyle?.borderWidth, 1)) failures.push(`panel border is ${state.panelStyle?.borderWidth}px`);
  if (!closeEnough(state.titleStyle?.fontSize, 16) || !closeEnough(state.titleStyle?.lineHeight, 24) || state.titleStyle?.fontWeight !== "400") failures.push(`title typography differs: ${JSON.stringify(state.titleStyle)}`);
  if (!closeEnough(state.inputStyle?.fontSize, 14) || !closeEnough(state.inputStyle?.lineHeight, 20) || !closeEnough(state.inputStyle?.borderRadius, 6)) failures.push(`input typography/geometry differs: ${JSON.stringify(state.inputStyle)}`);
  if (!closeEnough(state.resultsStyle?.borderTopWidth, 1)) failures.push("empty state separator is missing");
  if (state.portalParent !== "BODY") failures.push(`panel portal parent is ${state.portalParent}`);
  if (state.ariaModal !== null) failures.push(`Search incorrectly sets aria-modal=${state.ariaModal}`);
  if (state.backdrops !== 0) failures.push(`Search mounted ${state.backdrops} backdrop(s)`);
  if (state.activeLabel !== "搜索内容") failures.push(`open focus is ${JSON.stringify(state.activeLabel)}`);
  if (state.body.pointerEvents !== "auto" || state.html.pointerEvents !== "auto") failures.push("Search blocks page pointer events");
  if (state.body.overflow === "hidden" || state.html.overflow === "hidden") failures.push("Search locks page scrolling");
  if (state.outsideHit.insidePanel || state.outsideHit.backdrop) failures.push(`outside hit is intercepted at ${state.outsideHit.x},${state.outsideHit.y}`);
  if (state.scrollWidth - state.clientWidth > 0.5) failures.push(`horizontal overflow ${state.scrollWidth - state.clientWidth}px`);
}

async function runViewport(browser, episode, viewport) {
  const context = await browser.newContext({
    viewport,
    hasTouch: viewport.hasTouch,
    isMobile: viewport.isMobile,
    deviceScaleFactor: 1,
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
  const mutations = [];
  const consoleErrors = [];
  const pageErrors = [];
  const failedResponses = [];
  page.on("request", (request) => {
    if (!request.url().startsWith(baseUrl)) return;
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) mutations.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", (response) => {
    if (response.url().startsWith(baseUrl) && response.status() >= 400) failedResponses.push(`${response.status()} ${new URL(response.url()).pathname}`);
  });

  try {
    await page.goto(new URL(`/dashboard/episodes/${episode.id}?tab=transcript`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await page.getByRole("region", { name: "逐句逐字稿" }).waitFor({ state: "visible", timeout: 15_000 });
    const trigger = page.getByRole("button", { name: "搜索逐字稿", exact: true }).first();
    const panel = await openSearch(page, trigger);
    const emptyState = await measureOpenState(page);
    assertEmptyGeometry(emptyState, viewport, failures);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-empty.png`) });

    const input = panel.getByRole("textbox", { name: "搜索内容" });
    await input.fill(resultQuery);
    const draftState = {
      clearButtons: await panel.getByRole("button", { name: "清空搜索" }).count(),
      resultLists: await panel.locator(".transcript-search-list").count(),
      emptyText: await panel.locator(".transcript-search-results").innerText(),
    };
    if (draftState.clearButtons !== 1 || draftState.resultLists !== 0 || draftState.emptyText.trim() !== "无结果") failures.push(`typing submitted prematurely: ${JSON.stringify(draftState)}`);

    await input.press("Enter");
    await panel.locator(".transcript-search-list").waitFor({ state: "visible" });
    const resultState = await measureResults(page);
    const parsedCount = Number.parseInt(resultState.countText.match(/\d+/)?.[0] || "0", 10);
    if (parsedCount !== resultState.rowCount || resultState.rowCount !== 3) failures.push(`result count is ${resultState.countText}/${resultState.rowCount}, expected 3 visual blocks`);
    if (resultState.markedRows !== resultState.rowCount) failures.push(`only ${resultState.markedRows}/${resultState.rowCount} rows contain match marks`);
    if (resultState.arrows !== resultState.rowCount) failures.push(`only ${resultState.arrows}/${resultState.rowCount} rows contain arrows`);
    if (!closeEnough(resultState.countHeight, 24) || resultState.countBackground !== "rgb(239, 246, 255)" || resultState.countColor !== "rgb(37, 99, 235)") failures.push(`count strip differs: ${JSON.stringify(resultState)}`);
    if (!closeEnough(resultState.listGap, 4) || resultState.listOverflowY !== "auto") failures.push(`result list rhythm differs: ${JSON.stringify(resultState)}`);
    if (!resultState.label || !closeEnough(resultState.label.fontSize, 14) || !closeEnough(resultState.label.lineHeight, 20) || resultState.label.borderRadius < 100) failures.push(`speaker label differs: ${JSON.stringify(resultState.label)}`);
    if (!resultState.copy || !closeEnough(resultState.copy.fontSize, 16) || !closeEnough(resultState.copy.lineHeight, 24)) failures.push(`result copy typography differs: ${JSON.stringify(resultState.copy)}`);
    if (resultState.markBackground !== "rgb(254, 240, 138)") failures.push(`match mark is ${resultState.markBackground}`);
    if (!closeEnough(resultState.arrow?.width, 16) || !closeEnough(resultState.arrow?.height, 16)) failures.push(`result arrow differs: ${JSON.stringify(resultState.arrow)}`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-results.png`) });

    await input.fill(overflowQuery);
    await input.press("Enter");
    await page.waitForTimeout(60);
    const overflowBefore = await measureResults(page);
    await page.locator(".transcript-search-list").evaluate((list) => { list.scrollTop = list.scrollHeight; });
    const overflowAfter = await measureResults(page);
    if (!overflowBefore.list || overflowBefore.rowCount < 4 || overflowBefore.list.scrollHeight <= overflowBefore.list.clientHeight) failures.push(`long result list is not scrollable: ${JSON.stringify(overflowBefore.list)}`);
    if (!overflowAfter.list || overflowAfter.list.scrollTop <= 0) failures.push(`result list did not scroll: ${JSON.stringify(overflowAfter.list)}`);

    await input.fill(resultQuery);
    await input.press("Enter");
    await panel.locator(".transcript-search-list > button").last().click();
    await page.waitForTimeout(100);
    const locateState = await page.evaluate(() => ({
      panels: document.querySelectorAll(".transcript-search-panel").length,
      located: document.querySelectorAll(".transcript-turn.located").length,
      triggerExpanded: document.querySelector('[aria-label="搜索逐字稿"]')?.getAttribute("aria-expanded"),
    }));
    if (locateState.panels !== 1 || locateState.located !== 1 || locateState.triggerExpanded !== "true") failures.push(`result locate state differs: ${JSON.stringify(locateState)}`);

    const openPanelBox = await panel.boundingBox();
    if (!openPanelBox) throw new Error("Search panel has no bounds before outside dismissal.");
    const outsidePoint = {
      x: 8,
      y: Math.min(viewport.height - 8, openPanelBox.y + openPanelBox.height + 8),
    };
    await page.mouse.move(outsidePoint.x, outsidePoint.y);
    await page.mouse.down();
    await panel.waitFor({ state: "detached" });
    await page.mouse.move(1, 1);
    await page.mouse.up();
    const outsideFocus = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") || document.activeElement?.tagName || "");
    if (outsideFocus === "搜索逐字稿") failures.push("outside dismissal forced focus back to Search");

    await openSearch(page, trigger);
    const persisted = {
      query: await page.getByRole("textbox", { name: "搜索内容" }).inputValue(),
      rows: await page.locator(".transcript-search-list > button").count(),
    };
    if (persisted.query !== resultQuery || persisted.rows !== 3) failures.push(`reopen did not preserve query/results: ${JSON.stringify(persisted)}`);
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "搜索逐字稿", null, { timeout: 1_000 }).catch(() => {});
    const escapeFocus = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") || "");
    if (escapeFocus !== "搜索逐字稿") failures.push(`Escape focus is ${JSON.stringify(escapeFocus)}`);

    await openSearch(page, trigger);
    await page.getByRole("button", { name: "关闭搜索" }).click();
    await panel.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "搜索逐字稿", null, { timeout: 1_000 }).catch(() => {});
    const closeFocus = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") || "");
    if (closeFocus !== "搜索逐字稿") failures.push(`Close focus is ${JSON.stringify(closeFocus)}`);

    await openSearch(page, trigger);
    const reopenedInput = page.getByRole("textbox", { name: "搜索内容" });
    await page.getByRole("button", { name: "清空搜索" }).click();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "搜索内容", null, { timeout: 1_000 }).catch(() => {});
    const clearState = {
      value: await reopenedInput.inputValue(),
      rows: await page.locator(".transcript-search-list").count(),
      activeLabel: await page.evaluate(() => document.activeElement?.getAttribute("aria-label") || ""),
    };
    if (clearState.value !== "" || clearState.rows !== 0 || clearState.activeLabel !== "搜索内容") failures.push(`clear state differs: ${JSON.stringify(clearState)}`);
    await reopenedInput.fill(noResultQuery);
    await reopenedInput.press("Enter");
    const noResultState = {
      count: await page.locator(".transcript-search-count").count(),
      lists: await page.locator(".transcript-search-list").count(),
      text: (await page.locator(".transcript-search-results").innerText()).trim(),
    };
    if (noResultState.count !== 0 || noResultState.lists !== 0 || noResultState.text !== "无结果") failures.push(`no-result state differs: ${JSON.stringify(noResultState)}`);
    await page.getByRole("button", { name: "关闭搜索" }).click();
    await panel.waitFor({ state: "detached" });

    let splitState = null;
    if (viewport.width === 1440) {
      await page.getByRole("button", { name: "逐字稿双栏" }).click();
      const sidePanel = page.locator(".workspace-side-panel");
      await sidePanel.waitFor({ state: "visible" });
      const sideTrigger = sidePanel.getByRole("button", { name: "搜索逐字稿", exact: true });
      await openSearch(page, sideTrigger);
      splitState = await measureOpenState(page);
      assertEmptyGeometry(splitState, viewport, failures);
      if (splitState.portalParent !== "BODY") failures.push(`split Search parent is ${splitState.portalParent}`);
      await page.screenshot({ path: join(outputDir, `${viewport.name}-split.png`) });
      await page.getByRole("button", { name: "关闭搜索" }).click();
      await page.locator(".transcript-search-panel").waitFor({ state: "detached" });
    }

    if (mutations.length) failures.push(`Search issued mutation requests: ${mutations.join(", ")}`);
    if (consoleErrors.length) failures.push(`console errors: ${consoleErrors.join(" | ")}`);
    if (pageErrors.length) failures.push(`page errors: ${pageErrors.join(" | ")}`);
    if (failedResponses.length) failures.push(`failed same-origin responses: ${failedResponses.join(", ")}`);

    return {
      viewport,
      emptyState: { ...emptyState, panel: compactRect(emptyState.panel), header: compactRect(emptyState.header), close: compactRect(emptyState.close), form: compactRect(emptyState.form), input: compactRect(emptyState.input), submit: compactRect(emptyState.submit), results: compactRect(emptyState.results) },
      draftState,
      resultState,
      overflow: { before: overflowBefore.list, after: overflowAfter.list, rows: overflowBefore.rowCount },
      locateState,
      outsidePoint,
      outsideFocus,
      persisted,
      escapeFocus,
      closeFocus,
      clearState,
      noResultState,
      splitState: splitState ? { ...splitState, panel: compactRect(splitState.panel) } : null,
      mutations,
      consoleErrors,
      pageErrors,
      failedResponses,
      failures,
    };
  } catch (error) {
    failures.push(error instanceof Error ? error.stack || error.message : String(error));
    return { viewport, mutations, consoleErrors, pageErrors, failedResponses, failures };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const episode = await preflight();
const browser = await chromium.launch({ headless: true, executablePath: browserPath });
const results = [];
try {
  for (const viewport of viewports) results.push(await runViewport(browser, episode, viewport));
} finally {
  await browser.close();
}

const failures = results.flatMap((result) => result.failures.map((failure) => `${result.viewport.name}: ${failure}`));
const report = {
  generatedAt: new Date().toISOString(),
  baseUrl,
  episode,
  queries: { resultQuery, overflowQuery, noResultQuery },
  viewports,
  summary: {
    scenarios: results.length,
    passed: results.filter((result) => result.failures.length === 0).length,
    failed: results.filter((result) => result.failures.length > 0).length,
    failures: failures.length,
  },
  results,
};
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ outputDir, episode, summary: report.summary, failures }, null, 2));
if (failures.length) process.exitCode = 1;
