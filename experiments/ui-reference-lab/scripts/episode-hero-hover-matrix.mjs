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
const outputDir = join(artifactRoot, `${runStamp}-episode-hero-hover-matrix`);
const viewports = [
  { name: "phone-320", width: 320, height: 700 },
  { name: "phone-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "desktop-1024", width: 1024, height: 768 },
  { name: "desktop-1440", width: 1440, height: 900 },
];
const viewportFilter = process.env.UI_LAB_VIEWPORT || "";
const localeFilter = process.env.UI_LAB_LOCALE || "";
const themeFilter = process.env.UI_LAB_THEME || "";
const locales = ["zh", "en"];
const themes = [
  { name: "light", stored: "light", colorScheme: "dark", resolved: "light" },
  { name: "dark", stored: "dark", colorScheme: "light", resolved: "dark" },
  { name: "system-light", stored: "system", colorScheme: "light", resolved: "light" },
  { name: "system-dark", stored: "system", colorScheme: "dark", resolved: "dark" },
];
const referenceStatusColors = {
  light: "rgb(92, 0, 225)",
  dark: "rgb(169, 149, 255)",
};
const stressCopy = {
  zh: {
    title: "这是一段用于验证不同宽度下双行标题截断、状态胶囊压缩、日期时长间距、播客署名省略以及固定图标边界的超长单集标题示例文本",
    podcastTitle: "一档用于验证窄屏省略、图标保留与署名边界的超长中文播客节目",
  },
  en: {
    title: "A deliberately long episode title that verifies two-line clamping, status pills, and podcast byline spacing without shifting the hero",
    podcastTitle: "A deliberately long podcast name for narrow-screen ellipsis and icon boundary verification",
  },
};

async function fetchJson(path) {
  const response = await fetch(new URL(path, baseUrl));
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
  return response.json();
}

async function findProcessedEpisode() {
  const episodes = await fetchJson("/api/episodes?sort=newest&limit=100");
  for (const episode of episodes) {
    const detail = await fetchJson(`/api/episodes/${encodeURIComponent(episode.id)}`);
    if (detail.quality?.workspace_ready && detail.navigation?.previous && detail.navigation?.next) return { episode, detail };
  }
  throw new Error("Hover matrix needs a processed episode with previous and next navigation.");
}

async function settle(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
  });
}

async function assertPreferences(page, locale, theme, failures, label) {
  await page.waitForFunction(({ expectedLocale, expectedTheme }) => (
    document.documentElement.lang === (expectedLocale === "zh" ? "zh-CN" : "en")
    && document.documentElement.dataset.theme === expectedTheme
  ), { expectedLocale: locale, expectedTheme: theme.resolved });
  const preferences = await page.evaluate(() => ({
    lang: document.documentElement.lang,
    resolvedTheme: document.documentElement.dataset.theme,
    colorScheme: document.documentElement.style.colorScheme,
    storedLocale: window.localStorage.getItem("shengzhi-locale"),
    storedTheme: window.localStorage.getItem("shengzhi-theme"),
    storedContentSize: window.localStorage.getItem("shengzhi-content-size"),
  }));
  if (preferences.storedLocale !== locale) failures.push(`${label}: saved locale was overwritten during hydration`);
  if (preferences.storedTheme !== theme.stored) failures.push(`${label}: saved theme was overwritten during hydration`);
  if (preferences.storedContentSize !== "m") failures.push(`${label}: saved content size was overwritten during hydration`);
  if (preferences.resolvedTheme !== theme.resolved || preferences.colorScheme !== theme.resolved) failures.push(`${label}: resolved theme does not match the stored preference and system scheme`);
  return preferences;
}

async function rect(locator) {
  return locator.evaluate((element) => {
    const value = element.getBoundingClientRect();
    return { x: value.x, y: value.y, width: value.width, height: value.height };
  });
}

async function readStyle(locator) {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return { color: style.color, transform: style.transform, transition: style.transition, transitionDuration: style.transitionDuration };
  });
}

function isTransparent(value) {
  return !value || value === "transparent" || value === "rgba(0, 0, 0, 0)" || value.endsWith(" / 0)");
}

function moved(before, after, minimum = 0.75) {
  return Math.abs(after.x - before.x) >= minimum || Math.abs(after.y - before.y) >= minimum;
}

async function assertDesktopHover(page, failures) {
  const bylineIcon = page.locator(".podcast-byline > svg");
  const bylineBefore = await rect(bylineIcon);
  await page.locator(".podcast-byline").hover();
  await page.waitForTimeout(180);
  const bylineAfter = await rect(bylineIcon);
  if (!moved(bylineBefore, bylineAfter)) failures.push("Podcast byline chevron did not move on hover");

  const navigationLinks = page.locator(".episode-navigation a");
  for (let index = 0; index < await navigationLinks.count(); index += 1) {
    const link = navigationLinks.nth(index);
    const icon = link.locator("svg");
    const before = await rect(icon);
    await link.hover();
    await page.waitForTimeout(180);
    const after = await rect(icon);
    if (!moved(before, after)) failures.push(`${index === 0 ? "Prev" : "Next"} chevron did not move on hover`);
  }

  const inactiveTab = page.locator(".workspace-tabs button:not(.active)").first();
  const tabIcon = inactiveTab.locator("svg");
  const tabBefore = await readStyle(inactiveTab);
  await inactiveTab.hover();
  await page.waitForTimeout(180);
  const tabAfter = await readStyle(inactiveTab);
  const iconAfter = await readStyle(tabIcon);
  if (tabBefore.color === tabAfter.color) failures.push("Inactive knowledge tab text did not darken on hover");
  if (iconAfter.color !== tabAfter.color) failures.push("Knowledge tab icon and text colors diverged on hover");
}

async function readSurface(page) {
  return page.evaluate(() => {
    const toRect = (element) => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return { x: value.x, y: value.y, top: value.top, right: value.right, bottom: value.bottom, left: value.left, width: value.width, height: value.height };
    };
    const readBox = (element) => {
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        rect: toRect(element),
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
        color: style.color,
        backgroundColor: style.backgroundColor,
        borderRadius: style.borderRadius,
        paddingLeft: style.paddingLeft,
        paddingRight: style.paddingRight,
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
        fontWeight: style.fontWeight,
        whiteSpace: style.whiteSpace,
        overflow: style.overflow,
        textOverflow: style.textOverflow,
      };
    };
    const meta = document.querySelector(".episode-meta");
    const metaStyle = meta ? getComputedStyle(meta) : null;
    const metaChildren = meta ? Array.from(meta.children) : [];
    const childRects = metaChildren.map(toRect);
    const durationIcon = metaChildren[1]?.querySelector(":scope > svg") || null;
    const playback = document.querySelector(".episode-playback-meta");
    const playbackIcon = playback?.querySelector(":scope > svg") || null;
    const playbackProgress = playback?.querySelector(".episode-playback-progress") || null;
    const queue = document.querySelector(".episode-queue-meta");
    const queueIcon = queue?.querySelector(":scope > svg") || null;
    const queueLabel = queue?.querySelector(".episode-queue-label") || null;
    const titleSlot = document.querySelector(".episode-title-slot");
    const title = titleSlot?.querySelector("h1") || null;
    const byline = document.querySelector(".podcast-byline");
    const bylineCover = byline?.querySelector(":scope > img, :scope > .podcast-byline-cover") || null;
    const bylineText = byline?.querySelector(":scope > span:last-of-type") || null;
    const bylineIcon = byline?.querySelector(":scope > svg") || null;
    const scrim = document.querySelector(".dashboard-scroll-scrim");
    const scrimStyle = scrim ? getComputedStyle(scrim) : null;
    const chromeContext = document.querySelector(".dashboard-topbar-context");
    const chromeContextStyle = chromeContext ? getComputedStyle(chromeContext) : null;
    return {
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      viewport: {
        clientWidth: document.documentElement.clientWidth,
        innerWidth: window.innerWidth,
      },
      root: {
        lang: document.documentElement.lang,
        theme: document.documentElement.dataset.theme,
        contentSize: document.documentElement.dataset.contentSize,
      },
      playbackMeta: Boolean(playback),
      playbackIcon: toRect(playbackIcon),
      playbackProgress: playbackProgress?.value ?? null,
      playbackProgressBox: readBox(playbackProgress),
      playbackStyle: readBox(playback),
      queueMeta: Boolean(queue),
      queueIcon: toRect(queueIcon),
      queueLabel: queueLabel?.textContent?.trim() || "",
      queueLabelBox: readBox(queueLabel),
      queueStyle: readBox(queue),
      durationIcon: toRect(durationIcon),
      metaLayout: meta ? {
        rect: toRect(meta),
        scrollWidth: meta.scrollWidth,
        gap: metaStyle.gap,
        alignItems: metaStyle.alignItems,
        flexWrap: metaStyle.flexWrap,
        fontSize: metaStyle.fontSize,
        lineHeight: metaStyle.lineHeight,
        children: metaChildren.map((child, index) => ({
          className: child.className,
          text: child.textContent?.trim() || "",
          ...readBox(child),
          gapAfter: index + 1 < childRects.length ? childRects[index + 1].left - childRects[index].right : null,
        })),
      } : null,
      identityCopy: readBox(document.querySelector(".episode-identity-copy")),
      titleSlot: readBox(titleSlot),
      title: {
        ...readBox(title),
        text: title?.textContent?.trim() || "",
        lineClamp: title ? getComputedStyle(title).webkitLineClamp : "",
      },
      byline: readBox(byline),
      bylineCover: toRect(bylineCover),
      bylineText: {
        ...readBox(bylineText),
        text: bylineText?.textContent?.trim() || "",
      },
      bylineIcon: toRect(bylineIcon),
      scrollChrome: {
        windowScrollY: window.scrollY,
        rootScrollTop: document.documentElement.scrollTop,
        bodyScrollTop: document.body.scrollTop,
        scrimInlineHeight: scrim?.style.height || "",
        scrimComputedHeight: scrimStyle?.height || "",
        toolbarDocked: scrim?.dataset.toolbarDocked === "true",
        contextVisible: chromeContext?.classList.contains("is-visible") || false,
        contextOpacity: chromeContextStyle?.opacity || "",
        contextTransform: chromeContextStyle?.transform || "",
        hero: toRect(document.querySelector(".episode-hero")),
        actions: toRect(document.querySelector(".episode-primary-actions")),
        tabs: toRect(document.querySelector(".episode-sticky-nav")),
      },
      playButtonText: document.querySelector(".play-button")?.textContent?.trim() || "",
      fineHover: matchMedia("(hover: hover) and (pointer: fine)").matches,
    };
  });
}

function closeTo(actual, expected, tolerance = 0.6) {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance;
}

function contained(inner, outer, tolerance = 0.6) {
  return inner && outer
    && inner.left >= outer.left - tolerance
    && inner.right <= outer.right + tolerance
    && inner.top >= outer.top - tolerance
    && inner.bottom <= outer.bottom + tolerance;
}

function assertHeroGeometry(surface, expected, failures, label) {
  const compact = expected.viewport.width <= 639;
  const tablet = expected.viewport.width >= 640 && expected.viewport.width <= 900;
  const expectedMetaFont = compact ? "12px" : "16px";
  const expectedMetaLine = compact ? "16px" : "24px";
  const expectedGap = compact ? 4 : 6;
  const expectedVerticalGap = compact ? 4 : 8;
  const meta = surface.metaLayout;
  if (!meta) {
    failures.push(`${label}: episode meta is missing`);
    return;
  }
  if (surface.root.lang !== (expected.locale === "zh" ? "zh-CN" : "en")) failures.push(`${label}: rendered locale does not match saved preference`);
  if (surface.root.theme !== expected.theme.resolved) failures.push(`${label}: rendered theme does not match resolved preference`);
  if (Math.abs(surface.scrollChrome.windowScrollY) > 0.5 || Math.abs(surface.scrollChrome.rootScrollTop) > 0.5) failures.push(`${label}: hero was sampled away from scrollTop 0`);
  if (Number.parseFloat(surface.scrollChrome.scrimInlineHeight || "0") > 0.5 || Number.parseFloat(surface.scrollChrome.scrimComputedHeight || "0") > 0.5) failures.push(`${label}: expanded hero retained a visible Scroll Chrome scrim`);
  if (surface.scrollChrome.toolbarDocked || surface.scrollChrome.contextVisible || Number.parseFloat(surface.scrollChrome.contextOpacity || "0") > 0.01) failures.push(`${label}: expanded hero retained compact Scroll Chrome state`);
  if (!closeTo(surface.scrollChrome.hero?.top, 0)) failures.push(`${label}: hero did not return to the top edge before sampling`);
  if (surface.overflow > 0.5) failures.push(`${label}: horizontal overflow ${surface.overflow}px`);
  if (meta.flexWrap !== "nowrap") failures.push(`${label}: meta row is allowed to wrap`);
  if (meta.fontSize !== expectedMetaFont || meta.lineHeight !== expectedMetaLine) failures.push(`${label}: meta typography drifted from the ${compact ? "mobile" : "desktop"} reference`);
  if (!closeTo(meta.rect.height, Number.parseFloat(expectedMetaLine))) failures.push(`${label}: meta row height no longer matches its reference line-height`);
  if (!closeTo(Number.parseFloat(meta.gap), expectedGap)) failures.push(`${label}: meta sibling gap drifted`);
  if (meta.scrollWidth > Math.ceil(meta.rect.width) + 0.5) failures.push(`${label}: meta content overflows its own row`);
  if (meta.children.length !== 2 + Number(expected.playback) + Number(expected.queued)) failures.push(`${label}: meta direct-child count does not match state`);
  if (!meta.children[0]?.text || !meta.children[1]?.text) failures.push(`${label}: date or duration text is missing`);
  if (expected.locale === "zh" && (!meta.children[0]?.text.includes("年") || !meta.children[1]?.text.includes("小时"))) failures.push(`${label}: Chinese date or duration formatting was not applied`);
  if (expected.locale === "en" && (meta.children[0]?.text.includes("年") || !/[hm]/.test(meta.children[1]?.text || ""))) failures.push(`${label}: English date or duration formatting was not applied`);
  if (!closeTo(surface.durationIcon?.width, 15) || !closeTo(surface.durationIcon?.height, 15)) failures.push(`${label}: duration icon is not 15px`);
  for (const child of meta.children) {
    if (child.gapAfter !== null && (!Number.isFinite(child.gapAfter) || child.gapAfter < expectedGap - 0.75)) failures.push(`${label}: adjacent meta children overlap or lose their gap`);
    if (!closeTo(child.rect.height, child.className ? 16 : Number.parseFloat(expectedMetaLine))) failures.push(`${label}: a meta child has the wrong height`);
  }

  const expectedTitleFont = compact ? "16px" : tablet ? "20px" : "24px";
  const expectedTitleLine = compact ? "24px" : tablet ? "28px" : "32px";
  const expectedTitleHeight = compact ? 48 : tablet ? 56 : 64;
  const expectedTitleSlotHeight = compact ? 64 : 80;
  const expectedBylineHeight = compact ? 24 : 28;
  if (surface.title.text !== stressCopy[expected.locale].title) failures.push(`${label}: long title fixture was not rendered`);
  if (surface.title.fontSize !== expectedTitleFont || surface.title.lineHeight !== expectedTitleLine) failures.push(`${label}: title typography drifted at this responsive breakpoint`);
  if (surface.title.lineClamp !== "2" || !closeTo(surface.title.rect?.height, expectedTitleHeight)) failures.push(`${label}: title is not clamped to the reference two-line height`);
  if (!closeTo(surface.titleSlot.rect?.height, expectedTitleSlotHeight)) failures.push(`${label}: title slot height drifted`);
  if (!closeTo(surface.titleSlot.rect?.top - meta.rect.bottom, expectedVerticalGap)) failures.push(`${label}: meta-to-title spacing drifted`);
  if (!closeTo(surface.byline.rect?.top - surface.titleSlot.rect?.bottom, expectedVerticalGap)) failures.push(`${label}: title-to-byline spacing drifted`);
  if (!closeTo(surface.byline.rect?.height, expectedBylineHeight)) failures.push(`${label}: byline height drifted`);
  if (!closeTo(surface.bylineCover?.width, expectedBylineHeight) || !closeTo(surface.bylineCover?.height, expectedBylineHeight)) failures.push(`${label}: byline cover has the wrong size`);
  if (!closeTo(surface.bylineIcon?.width, 16) || !closeTo(surface.bylineIcon?.height, 16)) failures.push(`${label}: byline chevron has the wrong size`);
  if (surface.bylineText.text !== stressCopy[expected.locale].podcastTitle) failures.push(`${label}: long podcast byline fixture was not rendered`);
  if (surface.bylineText.whiteSpace !== "nowrap" || surface.bylineText.overflow !== "hidden" || surface.bylineText.textOverflow !== "ellipsis") failures.push(`${label}: long byline does not use the reference single-line ellipsis contract`);
  if (surface.byline.rect.width > surface.identityCopy.rect.width + 0.6 || surface.byline.rect.right > surface.identityCopy.rect.right + 0.6) failures.push(`${label}: long byline escapes the identity column`);
  if (!contained(surface.bylineCover, surface.byline.rect) || !contained(surface.bylineIcon, surface.byline.rect)) failures.push(`${label}: byline cover or chevron escapes the clickable row`);
  if (surface.titleSlot.rect.right > surface.identityCopy.rect.right + 0.6 || meta.rect.right > surface.identityCopy.rect.right + 0.6) failures.push(`${label}: title or meta escapes the identity column`);
}

function assertMetaState(surface, expected, failures, label) {
  if (surface.playbackMeta !== expected.playback) failures.push(`${label}: playback meta visibility mismatch`);
  if (surface.queueMeta !== expected.queued) failures.push(`${label}: queue meta visibility mismatch`);
  if (expected.playback && (!surface.playbackIcon || surface.playbackProgress === null)) failures.push(`${label}: playback meta is incomplete`);
  if (expected.playback && (!surface.playbackStyle?.color || isTransparent(surface.playbackStyle?.backgroundColor))) failures.push(`${label}: playback meta color surface is missing`);
  if (expected.playback && !closeTo(surface.playbackStyle?.rect.height, 16)) failures.push(`${label}: playback meta is not the 16px reference pill`);
  if (expected.playback && (!closeTo(surface.playbackIcon?.width, 14) || !closeTo(surface.playbackIcon?.height, 14))) failures.push(`${label}: playback icon is not 14px`);
  if (expected.playback && (!closeTo(surface.playbackProgressBox?.rect.height, 4) || surface.playbackProgressBox?.rect.width < 11.5)) failures.push(`${label}: playback progress track was compressed below its safe geometry`);
  if (expected.playback && (!contained(surface.playbackIcon, surface.playbackStyle?.rect) || !contained(surface.playbackProgressBox?.rect, surface.playbackStyle?.rect))) failures.push(`${label}: playback icon or progress escapes the status pill`);
  const expectedQueueLabel = expected.locale === "zh" ? "队列中" : "In Queue";
  if (expected.queued && (!surface.queueIcon || surface.queueLabel !== expectedQueueLabel)) failures.push(`${label}: queue meta is incomplete or uses the wrong locale`);
  if (expected.queued && isTransparent(surface.queueStyle?.backgroundColor)) failures.push(`${label}: queue meta lost its tinted pill surface`);
  if (expected.queued && surface.queueStyle?.color !== referenceStatusColors[expected.theme.resolved]) failures.push(`${label}: queue meta accent color drifted from the sampled reference/theme fallback`);
  if (expected.queued && !closeTo(surface.queueStyle?.rect.height, 16)) failures.push(`${label}: queue meta is not the 16px reference pill`);
  if (expected.queued && surface.queueStyle?.borderRadius !== "999px") failures.push(`${label}: queue meta lost its full pill radius`);
  if (expected.queued && (surface.queueStyle?.paddingLeft !== "4px" || surface.queueStyle?.paddingRight !== "4px")) failures.push(`${label}: queue meta horizontal padding drifted`);
  if (expected.queued && (surface.queueStyle?.fontSize !== "12px" || surface.queueStyle?.lineHeight !== "16px" || surface.queueStyle?.fontWeight !== "600")) failures.push(`${label}: queue label typography drifted`);
  if (expected.queued && (!closeTo(surface.queueIcon?.width, 14) || !closeTo(surface.queueIcon?.height, 14))) failures.push(`${label}: queue icon is not 14px`);
  if (expected.queued && (!contained(surface.queueIcon, surface.queueStyle?.rect) || !contained(surface.queueLabelBox?.rect, surface.queueStyle?.rect))) failures.push(`${label}: queue icon or label escapes the status pill`);
  if (expected.playback && expected.queued && (surface.playbackStyle?.color !== surface.queueStyle?.color || surface.playbackStyle?.backgroundColor !== surface.queueStyle?.backgroundColor)) failures.push(`${label}: playback and queue pills no longer share the same status surface`);
  if (!expected.playback && surface.playbackProgress !== null) failures.push(`${label}: playback progress leaked while episode was not selected`);
  assertHeroGeometry(surface, expected, failures, label);
}

function assertStableHero(states, failures, label) {
  const baseline = states.initial;
  for (const [stateName, surface] of Object.entries(states)) {
    for (const key of ["identityCopy", "titleSlot", "title", "byline"]) {
      const before = baseline[key]?.rect;
      const after = surface[key]?.rect;
      if (!before || !after || !closeTo(after.top, before.top) || !closeTo(after.height, before.height)) failures.push(`${label}/${stateName}: ${key} shifted when playback or queue state changed`);
    }
    if (!closeTo(surface.metaLayout?.rect.top, baseline.metaLayout?.rect.top) || !closeTo(surface.metaLayout?.rect.height, baseline.metaLayout?.rect.height)) failures.push(`${label}/${stateName}: meta row changed vertical geometry`);
  }
}

async function clickQueueAction(page, action) {
  const direct = page.locator(`.episode-action-${action}`);
  if (await direct.isVisible().catch(() => false)) {
    await direct.click();
    return;
  }
  await page.locator(".more-button").click();
  await page.locator('.action-menu[data-state="open"] [role="menuitem"]').first().waitFor({ state: "visible" });
  const targetText = action === "next" ? /接着播放|Play Next/i : /加入队尾|Add to End/i;
  await page.locator('.action-menu[data-state="open"] [role="menuitem"]').filter({ hasText: targetText }).click();
}

async function resetScroll(page) {
  await page.waitForTimeout(220);
  await page.evaluate(() => {
    document.documentElement.style.scrollBehavior = "auto";
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    window.scrollTo(0, 0);
  });
  await page.waitForFunction(() => Math.abs(window.scrollY) <= 0.5);
  await page.evaluate(() => new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));
  await page.waitForFunction(() => {
    const scrim = document.querySelector(".dashboard-scroll-scrim");
    const chromeContext = document.querySelector(".dashboard-topbar-context");
    const scrimHeight = scrim ? Number.parseFloat(getComputedStyle(scrim).height) : 0;
    const contextOpacity = chromeContext ? Number.parseFloat(getComputedStyle(chromeContext).opacity) : 0;
    return Math.abs(window.scrollY) <= 0.5
      && (!scrim || Number.parseFloat(scrim.style.height || "0") <= 0.5)
      && scrimHeight <= 0.5
      && !scrim?.dataset.toolbarDocked
      && !chromeContext?.classList.contains("is-visible")
      && contextOpacity <= 0.01;
  });
}

function localizedFixtureDetail(fixture, locale) {
  const copy = stressCopy[locale];
  const episode = {
    ...fixture.episode,
    title: copy.title,
    podcast_title: copy.podcastTitle,
    published_at: "2026-08-17T23:00:00+00:00",
    duration_seconds: 7260,
  };
  return {
    ...fixture.detail,
    title: copy.title,
    episode,
  };
}

async function run(browser, fixture, viewport, locale, theme) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, colorScheme: theme.colorScheme });
  await context.addInitScript((preferences) => {
    window.localStorage.setItem("shengzhi-locale", preferences.locale);
    window.localStorage.setItem("shengzhi-theme", preferences.theme);
    window.localStorage.setItem("shengzhi-content-size", "m");
  }, { locale, theme: theme.stored });
  const page = await context.newPage();
  const failures = [];
  const path = `/dashboard/episodes/${fixture.episode.id}`;
  let queued = false;
  let upcomingQueue = [];
  const localizedDetail = localizedFixtureDetail(fixture, locale);
  const initialState = { ...localizedDetail.state, queued: 0, queue_position: null };
  const configLabel = `${viewport.name}/${locale}/${theme.name}`;
  await page.route((url) => url.pathname === "/api/episodes" && url.searchParams.get("state") === "queued", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(upcomingQueue),
  }));
  await page.route((url) => url.pathname === `/api/episodes/${fixture.episode.id}`, (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ ...localizedDetail, state: { ...initialState, queued: queued ? 1 : 0, queue_position: queued ? 0 : null } }),
  }));
  await page.route((url) => url.pathname === `/api/episodes/${fixture.episode.id}/state`, async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    const payload = JSON.parse(route.request().postData() || "{}");
    if (Object.prototype.hasOwnProperty.call(payload, "queued")) queued = Boolean(payload.queued);
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...initialState, queued: queued ? 1 : 0, queue_position: queued ? 0 : null }),
    });
  });
  try {
    await page.goto(new URL(path, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await assertPreferences(page, locale, theme, failures, `${configLabel}/initial`);
    const initialSurface = await readSurface(page);
    const baseExpected = { viewport, locale, theme };
    assertMetaState(initialSurface, { ...baseExpected, playback: false, queued: false }, failures, `${configLabel}/unselected`);

    await clickQueueAction(page, "end");
    await page.waitForSelector(".episode-queue-meta", { state: "visible" });
    await resetScroll(page);
    const queueOnlySurface = await readSurface(page);
    assertMetaState(queueOnlySurface, { ...baseExpected, playback: false, queued: true }, failures, `${configLabel}/queue-only`);

    queued = false;
    await page.reload({ waitUntil: "domcontentloaded" });
    await settle(page);
    await resetScroll(page);
    await page.locator(".play-button").click();
    await page.waitForSelector(".episode-playback-meta", { state: "visible" });
    await page.evaluate(() => document.querySelector("audio")?.dispatchEvent(new Event("pause", { bubbles: true })));
    await resetScroll(page);
    const pausedSurface = await readSurface(page);
    assertMetaState(pausedSurface, { ...baseExpected, playback: true, queued: false }, failures, `${configLabel}/selected-paused`);
    if (!pausedSurface.playButtonText.includes(locale === "zh" ? "播放" : "Play")) failures.push(`${configLabel}/selected-paused: play button did not remain in paused state`);

    await page.evaluate(() => document.querySelector("audio")?.dispatchEvent(new Event("play", { bubbles: true })));
    await page.evaluate(() => {
      const audio = document.querySelector("audio");
      if (!audio) return;
      const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 100;
      audio.currentTime = duration * 0.42;
      audio.dispatchEvent(new Event("timeupdate", { bubbles: true }));
    });
    await page.waitForTimeout(80);
    await resetScroll(page);
    const playingSurface = await readSurface(page);
    assertMetaState(playingSurface, { ...baseExpected, playback: true, queued: false }, failures, `${configLabel}/selected-playing`);
    if (!playingSurface.playButtonText.includes(locale === "zh" ? "暂停" : "Pause")) failures.push(`${configLabel}/selected-playing: play button did not enter playing state`);
    if (playingSurface.playbackProgress === null || playingSurface.playbackProgress <= 0) failures.push(`${configLabel}/selected-playing: playback progress did not follow currentTime`);

    upcomingQueue = [{ ...fixture.episode, queued: 1 }];
    queued = false;
    await page.reload({ waitUntil: "domcontentloaded" });
    await settle(page);
    await resetScroll(page);
    await page.locator(".play-button").click();
    await page.waitForSelector(".episode-playback-meta", { state: "visible" });
    await page.waitForSelector(".episode-queue-meta", { state: "visible" });
    const implicitQueueSurface = await readSurface(page);
    assertMetaState(implicitQueueSurface, { ...baseExpected, playback: true, queued: true }, failures, `${configLabel}/selected-with-upcoming-queue`);

    await clickQueueAction(page, "next");
    await page.waitForSelector(".episode-queue-meta", { state: "visible" });
    await resetScroll(page);
    const combinedSurface = await readSurface(page);
    assertMetaState(combinedSurface, { ...baseExpected, playback: true, queued: true }, failures, `${configLabel}/selected-and-persisted-queued`);
    if (implicitQueueSurface.titleSlot?.rect && combinedSurface.titleSlot?.rect && Math.abs(implicitQueueSurface.titleSlot.rect.height - combinedSurface.titleSlot.rect.height) > 0.5) failures.push(`${configLabel}: combined state changed title slot height`);
    if (initialSurface.fineHover && viewport.width >= 1024) await assertDesktopHover(page, failures);
    const states = { initial: initialSurface, queueOnly: queueOnlySurface, paused: pausedSurface, playing: playingSurface, implicitQueue: implicitQueueSurface, combined: combinedSurface };
    assertStableHero(states, failures, configLabel);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-${locale}-${theme.name}.png`), fullPage: false });
    return { viewport: viewport.name, locale, theme: theme.name, resolvedTheme: theme.resolved, states, failures };
  } finally {
    await context.close();
  }
}

async function runTouch(browser, fixture, locale, theme) {
  const viewport = { name: "touch-390", width: 390, height: 844 };
  const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true, colorScheme: theme.colorScheme });
  await context.addInitScript((preferences) => {
    window.localStorage.setItem("shengzhi-locale", preferences.locale);
    window.localStorage.setItem("shengzhi-theme", preferences.theme);
    window.localStorage.setItem("shengzhi-content-size", "m");
  }, { locale, theme: theme.stored });
  const page = await context.newPage();
  const failures = [];
  const localizedDetail = localizedFixtureDetail(fixture, locale);
  const expected = { viewport, locale, theme };
  try {
    await page.route((url) => url.pathname === `/api/episodes/${fixture.episode.id}`, (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...localizedDetail, state: { ...localizedDetail.state, queued: 1, queue_position: 0 } }),
    }));
    await page.goto(new URL(`/dashboard/episodes/${fixture.episode.id}`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await assertPreferences(page, locale, theme, failures, `touch-390/${locale}/${theme.name}`);
    const fineHover = await page.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches);
    if (fineHover) failures.push("touch context unexpectedly advertises fine hover");
    const initialSurface = await readSurface(page);
    assertMetaState(initialSurface, { ...expected, playback: false, queued: true }, failures, `touch-390/${locale}/${theme.name}/queue-only`);
    await page.locator(".play-button").click();
    await page.waitForSelector(".episode-playback-meta", { state: "visible" });
    const combinedSurface = await readSurface(page);
    assertMetaState(combinedSurface, { ...expected, playback: true, queued: true }, failures, `touch-390/${locale}/${theme.name}/combined`);
    const tabStyle = await readStyle(page.locator(".workspace-tabs button:not(.active)").first());
    if (tabStyle.transitionDuration.split(",").some((duration) => Number.parseFloat(duration) > 0)) failures.push("touch tab retained desktop hover transition");
    return { viewport: "touch-390", locale, theme: theme.name, resolvedTheme: theme.resolved, fineHover, tabStyle, surface: combinedSurface, failures };
  } finally {
    await context.close();
  }
}

async function runReducedMotion(browser, fixture, locale, theme) {
  const viewport = { name: "reduced-motion-1440", width: 1440, height: 900 };
  const context = await browser.newContext({ viewport, reducedMotion: "reduce", colorScheme: theme.colorScheme });
  await context.addInitScript((preferences) => {
    window.localStorage.setItem("shengzhi-locale", preferences.locale);
    window.localStorage.setItem("shengzhi-theme", preferences.theme);
    window.localStorage.setItem("shengzhi-content-size", "m");
  }, { locale, theme: theme.stored });
  const page = await context.newPage();
  const failures = [];
  const localizedDetail = localizedFixtureDetail(fixture, locale);
  try {
    await page.route((url) => url.pathname === `/api/episodes/${fixture.episode.id}`, (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...localizedDetail, state: { ...localizedDetail.state, queued: 1, queue_position: 0 } }),
    }));
    await page.goto(new URL(`/dashboard/episodes/${fixture.episode.id}`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await assertPreferences(page, locale, theme, failures, `reduced-motion-1440/${locale}/${theme.name}`);
    await page.locator(".play-button").click();
    await page.waitForSelector(".episode-playback-meta", { state: "visible" });
    const targets = [
      page.locator(".podcast-byline > svg"),
      page.locator(".episode-navigation a svg").first(),
      page.locator(".workspace-tabs button:not(.active)").first(),
    ];
    const durations = [];
    for (const target of targets) durations.push((await readStyle(target)).transitionDuration);
    if (durations.some((value) => value.split(",").some((duration) => Number.parseFloat(duration) > 0))) failures.push("reduced-motion context retained a non-zero hover transition");
    const playbackTransition = await page.locator(".episode-playback-progress").evaluate((element) => getComputedStyle(element, "::-webkit-progress-value").transitionDuration);
    if (playbackTransition.split(",").some((duration) => Number.parseFloat(duration) > 0)) failures.push("reduced-motion context retained playback progress transition");
    return { viewport: "reduced-motion-1440", locale, theme: theme.name, resolvedTheme: theme.resolved, durations, playbackTransition, failures };
  } finally {
    await context.close();
  }
}

const fixture = await findProcessedEpisode();
mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: browserPath });
try {
  const results = [];
  const selectedViewports = viewportFilter ? viewports.filter(({ name }) => name === viewportFilter) : viewports;
  const selectedLocales = localeFilter ? locales.filter((locale) => locale === localeFilter) : locales;
  const selectedThemes = themeFilter ? themes.filter(({ name }) => name === themeFilter) : themes;
  if (!selectedViewports.length) throw new Error(`Unknown UI_LAB_VIEWPORT: ${viewportFilter}`);
  if (!selectedLocales.length) throw new Error(`Unknown UI_LAB_LOCALE: ${localeFilter}`);
  if (!selectedThemes.length) throw new Error(`Unknown UI_LAB_THEME: ${themeFilter}`);
  for (const viewport of selectedViewports) {
    for (const locale of selectedLocales) {
      for (const theme of selectedThemes) results.push(await run(browser, fixture, viewport, locale, theme));
    }
  }
  if (!viewportFilter && !localeFilter && !themeFilter) {
    const supplementLocale = selectedLocales.includes("en") ? "en" : selectedLocales[0];
    const supplementTheme = selectedThemes.find(({ name }) => name === "system-dark") || selectedThemes[0];
    results.push(await runTouch(browser, fixture, supplementLocale, supplementTheme));
    results.push(await runReducedMotion(browser, fixture, supplementLocale, supplementTheme));
  }
  const failures = results.flatMap((result) => result.failures.map((failure) => `${result.viewport}/${result.locale || "n/a"}/${result.theme || "n/a"}: ${failure}`));
  const report = { baseUrl, episodeId: fixture.episode.id, locales: selectedLocales, themes: selectedThemes, results, failures, passed: failures.length === 0 };
  writeFileSync(join(outputDir, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(process.env.UI_LAB_VERBOSE ? report : {
    passed: report.passed,
    episodeId: report.episodeId,
    configurations: results.length,
    failures: report.failures,
    artifact: join(outputDir, "report.json"),
  }, null, 2));
  if (failures.length) process.exitCode = 1;
} finally {
  await browser.close();
}
