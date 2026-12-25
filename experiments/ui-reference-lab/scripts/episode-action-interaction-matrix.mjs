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
const outputDir = join(artifactRoot, `${runStamp}-episode-action-interaction-matrix`);
const fixtureTitle = "这是一段用于验证翻译弹窗两行标题、完整动作状态与响应式几何的本地长单集标题";

const viewports = [
  { name: "phone-320", width: 320, height: 720 },
  { name: "phone-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 900 },
  { name: "desktop-1024", width: 1024, height: 900 },
  { name: "desktop-pressure-1089", width: 1089, height: 900 },
  { name: "desktop-pressure-1090", width: 1090, height: 900 },
  { name: "desktop-1440", width: 1440, height: 900 },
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
  throw new Error("Episode action interaction matrix needs one processed episode fixture.");
}

async function installFixtures(page, episode) {
  let state = {
    ...episode.detail.state,
    completed: 0,
    queued: 0,
    starred: 0,
    list_name: null,
  };
  const detail = {
    ...episode.detail,
    title: fixtureTitle,
    episode: {
      ...episode.detail.episode,
      title: fixtureTitle,
      episode_url: episode.detail.episode.episode_url || "https://example.com/podcast-episode",
    },
    state,
  };
  await page.route((url) => url.pathname === `/api/episodes/${episode.episode.id}`, (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(detail),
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
    detail.state = state;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(state) });
  });
  await page.route("**/api/episodes?*", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("state") !== "queued") return route.continue();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(state.queued ? [{ ...episode.episode, ...state }] : []),
    });
  });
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

function colorAlpha(value) {
  if (!value || value === "transparent") return 0;
  const rgba = value.match(/rgba?\([^)]*[, ]([\d.]+)\)$/);
  if (value.startsWith("rgba") && rgba) return Number(rgba[1]);
  const slash = value.match(/\/\s*([\d.]+)\s*\)$/);
  return slash ? Number(slash[1]) : 1;
}

async function readButton(locator) {
  return locator.evaluate((button) => {
    const rect = button.getBoundingClientRect();
    const style = getComputedStyle(button);
    const svg = button.querySelector("svg")?.getBoundingClientRect();
    return {
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      backgroundColor: style.backgroundColor,
      borderColor: style.borderColor,
      borderWidth: style.borderWidth,
      color: style.color,
      opacity: style.opacity,
      transform: style.transform,
      boxShadow: style.boxShadow,
      transitionDuration: style.transitionDuration,
      transitionTimingFunction: style.transitionTimingFunction,
      ariaPressed: button.getAttribute("aria-pressed"),
      focusVisible: button.matches(":focus-visible"),
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      svg: svg ? { width: svg.width, height: svg.height } : null,
    };
  });
}

async function readMenu(page) {
  return page.locator("#episode-action-menu").evaluate((menu) => {
    const rect = menu.getBoundingClientRect();
    const style = getComputedStyle(menu);
    const trigger = document.querySelector(".more-button")?.getBoundingClientRect();
    return {
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      state: menu.getAttribute("data-state"),
      pointerEvents: style.pointerEvents,
      animationDuration: style.animationDuration,
      focusedInside: menu.contains(document.activeElement),
      trigger: trigger ? { x: trigger.x, y: trigger.y, width: trigger.width, height: trigger.height } : null,
    };
  });
}

async function readDialog(page, kind) {
  return page.locator(`.episode-${kind}-dialog`).evaluate((dialog, dialogKind) => {
    const rectOf = (element) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    };
    const backdrop = dialog.parentElement;
    const backdropStyle = backdrop ? getComputedStyle(backdrop) : null;
    const style = getComputedStyle(dialog);
    const active = document.activeElement;
    return {
      rect: rectOf(dialog),
      state: dialog.getAttribute("data-state"),
      animationDuration: style.animationDuration,
      focusedInside: active instanceof Element && dialog.contains(active),
      activeText: active?.textContent?.trim() || "",
      backdrop: backdrop ? {
        rect: rectOf(backdrop),
        state: backdrop.getAttribute("data-state"),
        pointerEvents: backdropStyle?.pointerEvents || "",
        backgroundColor: backdropStyle?.backgroundColor || "",
        backdropFilter: backdropStyle?.backdropFilter || "",
      } : null,
      hide: dialogKind === "translate" ? rectOf(dialog.querySelector(".episode-translate-hide")) : null,
      showOnly: dialogKind === "translate" ? rectOf(dialog.querySelector(".episode-translate-only")) : null,
      close: dialogKind === "translate" ? rectOf(dialog.querySelector(".episode-translate-close")) : null,
    };
  }, kind);
}

async function readActionLayout(page) {
  return page.evaluate(() => {
    const buttons = [...document.querySelectorAll(".episode-actions button")]
      .filter((button) => {
        const rect = button.getBoundingClientRect();
        const style = getComputedStyle(button);
        return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.pointerEvents !== "none";
      })
      .map((button) => {
        const rect = button.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return {
          name: button.getAttribute("aria-label") || button.textContent?.trim() || button.className,
          rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
          hit: hit?.closest("button") === button,
        };
      });
    const overlaps = [];
    for (let index = 0; index < buttons.length; index += 1) {
      for (let next = index + 1; next < buttons.length; next += 1) {
        const first = buttons[index];
        const second = buttons[next];
        const overlapX = Math.min(first.rect.right, second.rect.right) - Math.max(first.rect.left, second.rect.left);
        const overlapY = Math.min(first.rect.bottom, second.rect.bottom) - Math.max(first.rect.top, second.rect.top);
        if (overlapX > 0.5 && overlapY > 0.5) overlaps.push(`${first.name}/${second.name}`);
      }
    }
    return {
      blockedCenters: buttons.filter((button) => !button.hit).map((button) => button.name),
      overlaps,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

async function waitForRemoved(page, selector, timeout) {
  await page.waitForFunction((value) => !document.querySelector(value), selector, { timeout });
}

async function openMore(page) {
  await page.getByRole("button", { name: "更多操作", exact: true }).click();
  await page.locator("#episode-action-menu[data-state='open']").waitFor({ state: "visible" });
  await page.waitForTimeout(170);
}

async function runPointerScenario(browser, episode, viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: "no-preference" });
  const page = await context.newPage();
  const failures = [];
  let mutationRequests = 0;
  page.on("request", (request) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) mutationRequests += 1;
  });
  try {
    await installFixtures(page, episode);
    await page.goto(new URL(`/dashboard/episodes/${episode.episode.id}`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);

    const exportTrigger = page.getByRole("button", { name: "导出", exact: true });
    const defaultButton = await readButton(exportTrigger);
    if (!closeEnough(colorAlpha(defaultButton.backgroundColor), 0.55, 0.03)) failures.push(`default secondary alpha is ${defaultButton.backgroundColor}`);
    if (defaultButton.borderWidth !== "1px") failures.push(`default secondary border is ${defaultButton.borderWidth}`);
    if (defaultButton.transitionDuration !== "0.15s") failures.push(`transition duration is ${defaultButton.transitionDuration}`);
    if (!defaultButton.transitionTimingFunction.includes("0.4, 0, 0.2, 1")) failures.push(`transition easing is ${defaultButton.transitionTimingFunction}`);
    if (!defaultButton.svg || !closeEnough(defaultButton.svg.width, 16) || !closeEnough(defaultButton.svg.height, 16)) failures.push(`Export SVG is ${JSON.stringify(defaultButton.svg)}`);

    const exportBox = await exportTrigger.boundingBox();
    if (!exportBox) throw new Error("Export trigger has no bounding box.");
    await page.mouse.move(exportBox.x + exportBox.width / 2, exportBox.y + exportBox.height / 2);
    await page.waitForTimeout(180);
    const hoverButton = await readButton(exportTrigger);
    if (!closeEnough(colorAlpha(hoverButton.backgroundColor), 1, 0.01)) failures.push(`hover secondary alpha is ${hoverButton.backgroundColor}`);
    if (hoverButton.borderColor !== defaultButton.borderColor) failures.push("hover changed the secondary border color");
    if (!sameRect(hoverButton.rect, defaultButton.rect) || hoverButton.transform !== "none" || hoverButton.boxShadow !== "none") failures.push("hover shifted, scaled, or shadowed the secondary action");

    await page.mouse.down();
    await page.waitForTimeout(30);
    const downButton = await readButton(exportTrigger);
    if (downButton.opacity !== "1" || downButton.transform !== "none" || downButton.boxShadow !== "none" || !sameRect(downButton.rect, hoverButton.rect)) failures.push("pointer-down changed opacity, geometry, transform, or shadow");
    await page.mouse.move(2, 2);
    await page.mouse.up();
    await page.waitForTimeout(180);

    let selectedButton;
    if (viewport.width >= 1024) {
      const star = page.getByRole("button", { name: "收藏", exact: true });
      await star.click();
      await page.waitForFunction(() => document.querySelector(".episode-action-star")?.getAttribute("aria-pressed") === "true");
      await page.mouse.move(2, 2);
      await page.waitForTimeout(180);
      selectedButton = await readButton(page.locator(".episode-action-star"));
      if (!closeEnough(colorAlpha(selectedButton.backgroundColor), 0.55, 0.03) || selectedButton.ariaPressed !== "true") failures.push("desktop Star selected state used a filled accent surface or lost aria-pressed");
    } else {
      await openMore(page);
      await page.getByRole("menuitem", { name: "收藏", exact: true }).click();
      await openMore(page);
      selectedButton = await readButton(page.getByRole("menuitem", { name: "取消收藏", exact: true }));
      if (colorAlpha(selectedButton.backgroundColor) > 0.01 || selectedButton.transform !== "none" || selectedButton.boxShadow !== "none") failures.push("compact selected menu item used an accent surface, transform, or shadow");
      await page.keyboard.press("Escape");
      await waitForRemoved(page, "#episode-action-menu", 1_000);
    }

    await openMore(page);
    const menuOpen = await readMenu(page);
    const expectedMenuHeight = viewport.width >= 1024 ? 139 : 357;
    if (!closeEnough(menuOpen.rect.width, 240) || !closeEnough(menuOpen.rect.height, expectedMenuHeight)) failures.push(`More menu geometry is ${menuOpen.rect.width}x${menuOpen.rect.height}`);
    if (!menuOpen.trigger || !closeEnough(menuOpen.rect.y - (menuOpen.trigger.y + menuOpen.trigger.height), 4)) failures.push("More menu is not anchored 4px below its trigger");
    if (!menuOpen.focusedInside || menuOpen.animationDuration !== "0.15s") failures.push("More menu did not receive focus or use the 150ms transition");

    await page.keyboard.press("Escape");
    await page.waitForTimeout(25);
    const menuEscape = await readMenu(page);
    if (menuEscape.state !== "closed" || menuEscape.pointerEvents !== "none") failures.push("Escape did not enter the More closing state");
    if (!(await page.getByRole("button", { name: "更多操作", exact: true }).evaluate((button) => document.activeElement === button))) failures.push("Escape did not restore focus to More");
    await waitForRemoved(page, "#episode-action-menu", 1_000);

    await openMore(page);
    await page.locator(".episode-title-slot h1").click({ position: { x: 2, y: 2 } });
    await page.waitForTimeout(25);
    const menuOutside = await readMenu(page);
    if (menuOutside.state !== "closed" || menuOutside.pointerEvents !== "none") failures.push("outside click did not enter the More closing state");
    if (!(await page.getByRole("button", { name: "更多操作", exact: true }).evaluate((button) => document.activeElement === button))) failures.push("outside click did not restore focus to More");
    await waitForRemoved(page, "#episode-action-menu", 1_000);

    await openMore(page);
    await page.getByRole("button", { name: "更多操作", exact: true }).click();
    await page.waitForTimeout(25);
    const menuToggle = await readMenu(page);
    if (menuToggle.state !== "closed") failures.push("second More click did not enter the closing state");
    await waitForRemoved(page, "#episode-action-menu", 1_000);

    const moreTrigger = page.getByRole("button", { name: "更多操作", exact: true });
    const mouseFocused = await readButton(moreTrigger);
    if (mouseFocused.focusVisible) failures.push("mouse interaction left a focus-visible state on More");
    await page.keyboard.press("Tab");
    const keyboardFocused = await readButton(exportTrigger);
    if (!keyboardFocused.focusVisible) failures.push("keyboard Tab did not create focus-visible on Export");
    if (keyboardFocused.outlineStyle !== "none") failures.push("Export shows a focus ring that is absent from the reference state");

    await exportTrigger.click();
    await page.locator(".episode-export-dialog[data-state='open']").waitFor({ state: "visible" });
    await page.waitForTimeout(220);
    const exportOpen = await readDialog(page, "export");
    const exportWidth = Math.min(512, viewport.width);
    const exportHeight = viewport.width <= 600 ? 370 : 382;
    if (!closeEnough(exportOpen.rect.width, exportWidth) || !closeEnough(exportOpen.rect.height, exportHeight) || !closeEnough(exportOpen.rect.y, (viewport.height - exportHeight) / 2)) failures.push(`Export dialog geometry is ${JSON.stringify(exportOpen.rect)}`);
    if (!exportOpen.focusedInside || exportOpen.activeText !== "Notion") failures.push(`Export initial focus is ${exportOpen.activeText}`);
    if (!exportOpen.backdrop || !closeEnough(exportOpen.backdrop.rect.width, viewport.width) || !closeEnough(exportOpen.backdrop.rect.height, viewport.height) || !exportOpen.backdrop.backdropFilter.includes("blur(4px)") || !closeEnough(colorAlpha(exportOpen.backdrop.backgroundColor), 0.8, 0.03)) failures.push("Export backdrop does not match the 80% canvas + blur(4px) contract");
    await page.keyboard.press("Shift+Tab");
    if ((await page.evaluate(() => document.activeElement?.textContent?.trim())) !== "取消") failures.push("Export Shift+Tab did not wrap to Cancel");
    await page.keyboard.press("Tab");
    if ((await page.evaluate(() => document.activeElement?.textContent?.trim())) !== "Notion") failures.push("Export Tab did not wrap to Notion");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(25);
    const exportClosing = await readDialog(page, "export");
    if (exportClosing.state !== "closed" || exportClosing.backdrop?.pointerEvents !== "none") failures.push("Export Escape skipped the 200ms closing state");
    if (!(await exportTrigger.evaluate((button) => document.activeElement === button))) failures.push("Export Escape did not restore trigger focus");
    await waitForRemoved(page, ".episode-export-dialog", 1_000);

    await exportTrigger.click();
    await page.locator(".episode-export-dialog[data-state='open']").waitFor({ state: "visible" });
    await page.mouse.click(2, 2);
    await waitForRemoved(page, ".episode-export-dialog", 1_000);
    if (!(await exportTrigger.evaluate((button) => document.activeElement === button))) failures.push("Export outside click did not restore trigger focus");
    await exportTrigger.click();
    await page.locator(".episode-export-dialog[data-state='open']").waitFor({ state: "visible" });
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await waitForRemoved(page, ".episode-export-dialog", 1_000);

    const translateTrigger = page.getByRole("button", { name: "翻译", exact: true });
    await translateTrigger.click();
    await page.locator(".episode-translate-dialog[data-state='open']").waitFor({ state: "visible" });
    await page.waitForTimeout(220);
    const translateOpen = await readDialog(page, "translate");
    const translateWidth = Math.min(512, viewport.width);
    if (!closeEnough(translateOpen.rect.width, translateWidth) || !closeEnough(translateOpen.rect.height, 497) || !closeEnough(translateOpen.rect.y, (viewport.height - 497) / 2)) failures.push(`Translate dialog geometry is ${JSON.stringify(translateOpen.rect)}`);
    if (!translateOpen.focusedInside || !translateOpen.activeText.startsWith("English")) failures.push(`Translate initial focus is ${translateOpen.activeText}`);
    if (!translateOpen.hide || !translateOpen.showOnly || !translateOpen.close
      || !closeEnough(translateOpen.hide.y - translateOpen.rect.y, 331)
      || !closeEnough(translateOpen.showOnly.y - translateOpen.rect.y, 388)
      || !closeEnough(translateOpen.close.y - translateOpen.rect.y, 432)
      || !closeEnough(translateOpen.showOnly.height, 36)
      || !closeEnough(translateOpen.close.height, 40)) failures.push("Translate Hide/Show/Close vertical geometry drifted");
    await page.keyboard.press("Shift+Tab");
    if ((await page.evaluate(() => document.activeElement?.textContent?.trim())) !== "关闭") failures.push("Translate Shift+Tab did not wrap to Close");
    await page.keyboard.press("Tab");
    if (!(await page.evaluate(() => document.activeElement?.textContent?.trim().startsWith("English")))) failures.push("Translate Tab did not wrap to English");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(25);
    const translateClosing = await readDialog(page, "translate");
    if (translateClosing.state !== "closed" || translateClosing.backdrop?.pointerEvents !== "none") failures.push("Translate Escape skipped the 200ms closing state");
    if (!(await translateTrigger.evaluate((button) => document.activeElement === button))) failures.push("Translate Escape did not restore trigger focus");
    await waitForRemoved(page, ".episode-translate-dialog", 1_000);

    await translateTrigger.click();
    await page.locator(".episode-translate-dialog[data-state='open']").waitFor({ state: "visible" });
    await page.mouse.click(2, 2);
    await waitForRemoved(page, ".episode-translate-dialog", 1_000);
    if (!(await translateTrigger.evaluate((button) => document.activeElement === button))) failures.push("Translate outside click did not restore trigger focus");

    mutationRequests = 0;
    await translateTrigger.click();
    await page.locator(".episode-translate-dialog[data-state='open']").waitFor({ state: "visible" });
    await page.getByRole("button", { name: /English/ }).click();
    await waitForRemoved(page, ".episode-translate-dialog", 1_000);
    await page.locator(".episode-action-notice").waitFor({ state: "visible" });
    const safeTranslation = await page.locator(".episode-action-notice").evaluate((notice) => ({ role: notice.getAttribute("role"), text: notice.textContent?.trim() || "" }));
    if (mutationRequests !== 0 || safeTranslation.role !== "status" || !safeTranslation.text.includes("尚未发送")) failures.push("Translate demo boundary sent a mutation or failed to show the local-only status");
    if (!(await translateTrigger.evaluate((button) => document.activeElement === button))) failures.push("Translate language selection did not restore trigger focus");

    const actionLayout = await readActionLayout(page);
    if (actionLayout.blockedCenters.length) failures.push(`blocked action centers: ${actionLayout.blockedCenters.join(", ")}`);
    if (actionLayout.overlaps.length) failures.push(`overlapping actions: ${actionLayout.overlaps.join(", ")}`);
    if (actionLayout.overflow > 0.5) failures.push(`horizontal overflow ${actionLayout.overflow}px`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-final.png`), fullPage: false });

    return {
      defaultButton,
      hoverButton,
      downButton,
      selectedButton,
      menuOpen,
      exportOpen,
      translateOpen,
      safeTranslation,
      actionLayout,
      failures,
    };
  } finally {
    await context.close();
  }
}

async function runTouchPress(browser, episode, viewport) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    hasTouch: true,
    isMobile: true,
    reducedMotion: "no-preference",
  });
  const page = await context.newPage();
  const failures = [];
  try {
    await installFixtures(page, episode);
    await page.goto(new URL(`/dashboard/episodes/${episode.episode.id}`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    const trigger = page.getByRole("button", { name: "导出", exact: true });
    const box = await trigger.boundingBox();
    if (!box) throw new Error("Touch Export trigger has no bounding box.");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(30);
    const down = await readButton(trigger);
    const viewportState = await page.evaluate(() => ({
      visualWidth: visualViewport?.width || 0,
      clientWidth: document.documentElement.clientWidth,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    if (down.opacity !== "1" || down.transform !== "none" || down.boxShadow !== "none") failures.push("touch pointer-down changed opacity, transform, or shadow");
    if (!closeEnough(viewportState.visualWidth, viewport.width) || !closeEnough(viewportState.clientWidth, viewport.width) || viewportState.overflow > 0.5) failures.push(`touch viewport is ${JSON.stringify(viewportState)}`);
    await page.mouse.up();
    return { down, viewportState, failures };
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
    const pointer = await runPointerScenario(browser, episode, viewport);
    const touch = viewport.width <= 390 ? await runTouchPress(browser, episode, viewport) : null;
    results.push({ viewport: viewport.name, pointer, touch });
  }
} finally {
  await browser.close();
}

const report = { baseUrl, episode: episode.episode, results };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
const failures = results.flatMap((result) => [
  ...result.pointer.failures.map((failure) => `${result.viewport}/pointer: ${failure}`),
  ...(result.touch?.failures || []).map((failure) => `${result.viewport}/touch: ${failure}`),
]);
console.log(JSON.stringify({ outputDir, viewports: results.length, touchViewports: results.filter((result) => result.touch).length, failures }, null, 2));
if (failures.length) process.exitCode = 1;
