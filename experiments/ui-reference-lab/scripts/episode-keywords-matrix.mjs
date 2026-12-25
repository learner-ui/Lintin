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
const outputDir = join(artifactRoot, `${runStamp}-episode-keywords-matrix`);

const viewports = [
  { name: "phone-320", width: 320, height: 720 },
  { name: "phone-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "desktop-1024", width: 1024, height: 900 },
  { name: "desktop-1440", width: 1440, height: 1000 },
];

const reference = {
  publicUrl: "https://podwise.ai/episodes/5498433",
  titleFontSize: 18,
  titleLineHeight: 28,
  descriptionLineHeight: 28,
  descriptionRadius: 6,
  itemGap: 16,
  innerGap: 8,
  panelStartGap: 16,
  relatedGap: 64,
};

async function fetchJson(path) {
  const response = await fetch(new URL(path, baseUrl));
  if (!response.ok) throw new Error(`Preflight ${path} returned HTTP ${response.status}.`);
  return response.json();
}

async function resolveEpisode() {
  const episodes = await fetchJson("/api/episodes?sort=newest&limit=100");
  for (const episode of episodes) {
    const detail = await fetchJson(`/api/episodes/${encodeURIComponent(episode.id)}`);
    const aiKeywords = detail.ai?.knowledge?.output?.keywords || [];
    const fallbackKeywords = detail.insights?.keywords || [];
    if (detail.quality?.workspace_ready && (aiKeywords.length || fallbackKeywords.length)) {
      return { id: episode.id, title: episode.title, source: aiKeywords.length ? "ai" : "fallback" };
    }
  }
  throw new Error("Episode Keywords matrix needs one processed episode with keywords.");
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

function sameVisualState(left, right) {
  return ["titleColor", "descriptionBackground", "descriptionBorder", "descriptionShadow", "transform"]
    .every((key) => left[key] === right[key]);
}

async function readVisualState(item) {
  return item.evaluate((element) => {
    const title = element.querySelector(".episode-keyword-title");
    const description = element.querySelector(".episode-keyword-description");
    const itemStyle = getComputedStyle(element);
    const titleStyle = getComputedStyle(title);
    const descriptionStyle = getComputedStyle(description);
    return {
      titleColor: titleStyle.color,
      descriptionBackground: descriptionStyle.backgroundColor,
      descriptionBorder: descriptionStyle.borderColor,
      descriptionShadow: descriptionStyle.boxShadow,
      transform: itemStyle.transform,
    };
  });
}

async function runViewport(browser, episode, viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: "reduce", colorScheme: "light" });
  await context.addInitScript(() => {
    localStorage.setItem("shengzhi-locale", "zh");
    localStorage.setItem("shengzhi-theme", "light");
    localStorage.setItem("shengzhi-content-size", "m");
  });
  const page = await context.newPage();
  const runtimeErrors = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  try {
    await page.goto(`${baseUrl}/dashboard/episodes/${episode.id}`, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await page.getByRole("tab", { name: "关键词", exact: true }).click();
    await page.locator(".episode-keywords").waitFor({ state: "visible" });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(100);

    const state = await page.evaluate(() => {
      const rect = (element) => {
        const value = element?.getBoundingClientRect();
        return value ? { x: value.x, y: value.y, width: value.width, height: value.height, top: value.top, bottom: value.bottom, right: value.right } : null;
      };
      const content = document.querySelector(".workspace-content-keywords");
      const root = document.querySelector(".episode-keywords");
      const items = [...document.querySelectorAll(".episode-keyword-item")];
      const first = items[0];
      const second = items[1];
      const title = first?.querySelector(".episode-keyword-title");
      const secondTitle = second?.querySelector(".episode-keyword-title");
      const description = first?.querySelector(".episode-keyword-description");
      const navigation = document.querySelector(".episode-sticky-nav");
      const related = document.querySelector(".related-heading");
      const contentRect = rect(content);
      const rootRect = rect(root);
      const navigationRect = rect(navigation);
      const relatedRect = rect(related);
      const titleStyle = title ? getComputedStyle(title) : null;
      const secondTitleStyle = secondTitle ? getComputedStyle(secondTitle) : null;
      const descriptionStyle = description ? getComputedStyle(description) : null;
      const rootStyle = root ? getComputedStyle(root) : null;
      const firstStyle = first ? getComputedStyle(first) : null;
      const expectedWidth = innerWidth >= 1024 ? 672 : innerWidth >= 640 ? innerWidth - 48 : innerWidth - 32;
      return {
        expectedWidth,
        contentRect,
        rootRect,
        titleRect: rect(title),
        descriptionRect: rect(description),
        itemRects: items.map(rect),
        itemCount: items.length,
        seekableCount: root?.querySelectorAll(".is-seekable").length || 0,
        forbidden: {
          eyebrow: root?.querySelectorAll(".eyebrow").length || 0,
          quote: root?.querySelectorAll("q").length || 0,
          small: root?.querySelectorAll("small").length || 0,
          legacyGrid: document.querySelectorAll(".ai-keyword-grid").length,
        },
        firstTitle: title?.textContent?.trim() || "",
        contentPaddingTop: content ? Number.parseFloat(getComputedStyle(content).paddingTop) : Number.NaN,
        contentStartGap: contentRect && navigationRect ? contentRect.top + Number.parseFloat(getComputedStyle(content).paddingTop) - navigationRect.bottom : Number.NaN,
        relatedGap: rootRect && relatedRect ? relatedRect.top - rootRect.bottom : Number.NaN,
        rootGap: rootStyle ? Number.parseFloat(rootStyle.rowGap) : Number.NaN,
        itemGap: firstStyle ? Number.parseFloat(firstStyle.rowGap) : Number.NaN,
        title: titleStyle ? {
          fontFamily: titleStyle.fontFamily,
          fontSize: Number.parseFloat(titleStyle.fontSize),
          lineHeight: Number.parseFloat(titleStyle.lineHeight),
          paddingTop: Number.parseFloat(titleStyle.paddingTop),
          paddingBottom: Number.parseFloat(titleStyle.paddingBottom),
          borderBottomWidth: Number.parseFloat(titleStyle.borderBottomWidth),
        } : null,
        secondTitlePaddingTop: secondTitleStyle ? Number.parseFloat(secondTitleStyle.paddingTop) : Number.NaN,
        description: descriptionStyle ? {
          fontSize: Number.parseFloat(descriptionStyle.fontSize),
          lineHeight: Number.parseFloat(descriptionStyle.lineHeight),
          borderRadius: Number.parseFloat(descriptionStyle.borderRadius),
          paddingTop: Number.parseFloat(descriptionStyle.paddingTop),
          paddingRight: Number.parseFloat(descriptionStyle.paddingRight),
          paddingBottom: Number.parseFloat(descriptionStyle.paddingBottom),
          paddingLeft: Number.parseFloat(descriptionStyle.paddingLeft),
          borderWidth: Number.parseFloat(descriptionStyle.borderTopWidth),
        } : null,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });

    const firstItem = page.locator(".episode-keyword-item").first();
    const defaultVisual = await readVisualState(firstItem);
    await firstItem.hover();
    const hoverVisual = await readVisualState(firstItem);
    await page.mouse.down();
    const downVisual = await readVisualState(firstItem);
    await page.mouse.move(0, 0);
    await page.mouse.up();

    const seekableItems = page.locator(".episode-keyword-hit-target");
    let focus = null;
    if (await seekableItems.count() > 1) {
      await seekableItems.first().focus();
      await page.keyboard.press("Tab");
      focus = await page.evaluate(() => {
        const active = document.activeElement;
        const style = active ? getComputedStyle(active) : null;
        return {
          keyword: active?.closest(".episode-keyword-item")?.getAttribute("data-keyword") || "",
          focusVisible: Boolean(active?.matches(":focus-visible")),
          outlineStyle: style?.outlineStyle || "",
          outlineWidth: style ? Number.parseFloat(style.outlineWidth) : Number.NaN,
        };
      });
      await page.screenshot({ path: join(outputDir, `${viewport.name}-focus.png`), fullPage: false });
    }

    const failures = [];
    if (!state.itemCount) failures.push("no keyword items rendered");
    if (!closeEnough(state.contentRect?.width, state.expectedWidth)) failures.push(`content width ${state.contentRect?.width}, expected ${state.expectedWidth}`);
    if (!closeEnough(state.rootRect?.width, state.contentRect?.width)) failures.push("keyword root does not fill the knowledge column");
    if (!closeEnough(state.contentPaddingTop, reference.panelStartGap) || !closeEnough(state.contentStartGap, reference.panelStartGap)) failures.push(`content starts ${state.contentStartGap}px after tabs`);
    if (!closeEnough(state.relatedGap, reference.relatedGap)) failures.push(`Related Episodes starts ${state.relatedGap}px after Keywords`);
    if (!closeEnough(state.rootGap, reference.itemGap) || !closeEnough(state.itemGap, reference.innerGap)) failures.push(`item rhythm is ${state.rootGap}/${state.itemGap}px`);
    if (!state.firstTitle.startsWith("💡 ")) failures.push("keyword title does not use the confirmed content bulb prefix");
    if (!state.title || !closeEnough(state.title.fontSize, reference.titleFontSize) || !closeEnough(state.title.lineHeight, reference.titleLineHeight)) failures.push("keyword title typography differs from reference");
    if (!state.title?.fontFamily.includes("Inter")) failures.push(`keyword title font is ${state.title?.fontFamily}`);
    if (!closeEnough(state.title?.paddingTop, 0) || !closeEnough(state.title?.paddingBottom, 2) || !closeEnough(state.secondTitlePaddingTop, 8)) failures.push("keyword title padding sequence differs from reference");
    if (!closeEnough(state.title?.borderBottomWidth, 2)) failures.push("keyword title separator is missing");
    const expectedDescriptionSize = viewport.width >= 1024 ? 18 : 16;
    const expectedDescriptionLineHeight = viewport.width >= 1024 ? reference.descriptionLineHeight : 24;
    if (!state.description || !closeEnough(state.description.fontSize, expectedDescriptionSize) || !closeEnough(state.description.lineHeight, expectedDescriptionLineHeight)) failures.push("keyword description typography differs from reference");
    if (!closeEnough(state.description?.borderRadius, reference.descriptionRadius) || !closeEnough(state.description?.paddingTop, 8) || !closeEnough(state.description?.paddingRight, 12) || !closeEnough(state.description?.paddingBottom, 8) || !closeEnough(state.description?.paddingLeft, 12) || !closeEnough(state.description?.borderWidth, 0)) failures.push("keyword description surface geometry differs from reference");
    if (Object.values(state.forbidden).some(Boolean)) failures.push(`reference-absent elements rendered: ${JSON.stringify(state.forbidden)}`);
    if (state.itemRects.some((item) => !closeEnough(item?.x, state.rootRect?.x) || !closeEnough(item?.width, state.rootRect?.width))) failures.push("keywords are not a single aligned column");
    if (state.itemRects.some((item) => item && (item.x < -0.5 || item.right > viewport.width + 0.5))) failures.push("a keyword item leaves the viewport");
    if (state.overflow > 0.5) failures.push(`horizontal overflow ${state.overflow}px`);
    if (!sameVisualState(defaultVisual, hoverVisual) || !sameVisualState(defaultVisual, downVisual)) failures.push("hover or pointer-down invents a reference-absent visual change");
    if (focus && (!focus.focusVisible || focus.outlineStyle !== "solid" || focus.outlineWidth < 1.5)) failures.push("keyboard focus treatment is missing");
    if (runtimeErrors.length) failures.push(`runtime errors: ${runtimeErrors.join(" | ")}`);

    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      window.scrollTo(0, 0);
    });
    await page.waitForTimeout(60);
    await page.screenshot({ path: join(outputDir, `${viewport.name}.png`), fullPage: false });
    return { viewport, state, defaultVisual, hoverVisual, downVisual, focus, runtimeErrors, failures };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const episode = await resolveEpisode();
const browser = await chromium.launch({ headless: true, executablePath: browserPath });
const results = [];
try {
  for (const viewport of viewports) results.push(await runViewport(browser, episode, viewport));
} finally {
  await browser.close();
}

const report = { baseUrl, reference, episode, results };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
const failures = results.flatMap((result) => result.failures.map((failure) => `${result.viewport.name}: ${failure}`));
console.log(JSON.stringify({ outputDir, episode, viewports: results.length, failures }, null, 2));
if (failures.length) process.exitCode = 1;
