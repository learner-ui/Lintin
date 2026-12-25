#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import {
  createPublicCollectionsAudit,
  createPublicCollectionsFixture,
  installPublicCollectionsFixtureRoutes,
} from "./public-collections-fixture.mjs";

const scriptDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const labRoot = resolve(scriptDir, "..");
const artifactRoot = join(labRoot, "artifacts");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const outputDir = join(artifactRoot, `${new Date().toISOString().replace(/[:.]/g, "-")}-public-collections-matrix`);

const viewports = [
  { name: "phone-320", width: 320, height: 720, columns: 1, artHeight: 112, touch: true },
  { name: "phone-390", width: 390, height: 844, columns: 1, artHeight: 112, touch: true },
  { name: "tablet-768", width: 768, height: 900, columns: 2, artHeight: 112, touch: true },
  { name: "desktop-1024", width: 1024, height: 900, columns: 3, artHeight: 128, touch: false },
  { name: "desktop-1440", width: 1440, height: 900, columns: 4, artHeight: 128, touch: false },
];

function closeEnough(actual, expected, tolerance = 0.75) {
  return Math.abs(actual - expected) <= tolerance;
}

function colorAlpha(color) {
  const slashMatch = color.match(/\/\s*([\d.eE+-]+)\s*\)/);
  if (slashMatch) return Number(slashMatch[1]);
  const rgbaMatch = color.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.eE+-]+)\)$/);
  if (rgbaMatch) return Number(rgbaMatch[1]);
  return color === "transparent" ? 0 : 1;
}

function sameRect(a, b) {
  return ["documentX", "documentY", "width", "height"].every((field) => closeEnough(a[field], b[field]));
}

async function settle(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await page.waitForTimeout(180);
}

async function loadImages(page, scope) {
  const images = page.locator(`${scope} img`);
  for (let index = 0; index < await images.count(); index += 1) {
    const image = images.nth(index);
    await image.scrollIntoViewIfNeeded();
    await image.evaluate((element) => element.complete || new Promise((resolve) => {
      element.addEventListener("load", resolve, { once: true });
      element.addEventListener("error", resolve, { once: true });
      window.setTimeout(resolve, 5_000);
    }));
  }
  await page.evaluate(() => scrollTo(0, 0));
}

async function readIndexState(page) {
  return page.evaluate(() => {
    const title = document.querySelector(".editorial-collections-page > h1");
    const grid = document.querySelector(".editorial-collection-grid");
    const card = document.querySelector(".editorial-collection-card");
    const art = card?.querySelector(".editorial-collection-art");
    const count = card?.querySelector(".editorial-collection-count");
    const chevron = count?.querySelector("svg");
    const rect = (element) => {
      const value = element?.getBoundingClientRect();
      return value ? {
        documentX: Number((value.x + scrollX).toFixed(2)),
        documentY: Number((value.y + scrollY).toFixed(2)),
        width: Number(value.width.toFixed(2)),
        height: Number(value.height.toFixed(2)),
      } : null;
    };
    const cardStyle = card ? getComputedStyle(card) : null;
    const countStyle = count ? getComputedStyle(count) : null;
    return {
      viewport: {
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        visualWidth: visualViewport?.width ?? null,
      },
      title: rect(title),
      columns: grid ? getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length : 0,
      card: rect(card),
      art: rect(art),
      count: rect(count),
      background: cardStyle?.backgroundColor ?? null,
      transitionProperty: cardStyle?.transitionProperty ?? null,
      transitionDuration: cardStyle?.transitionDuration ?? null,
      transitionEasing: cardStyle?.transitionTimingFunction ?? null,
      countTransform: countStyle?.transform ?? null,
      chevronOpacity: chevron ? getComputedStyle(chevron).opacity : null,
      activeIsCard: document.activeElement === card,
    };
  });
}

async function readDetailState(page) {
  return page.evaluate(() => {
    const hero = document.querySelector(".editorial-collection-hero");
    const title = hero?.querySelector("h1");
    const collage = hero?.querySelector(".editorial-collection-collage");
    const row = document.querySelector(".editorial-collection-episode");
    const play = row?.querySelector(".editorial-episode-play");
    const rect = (element) => {
      const value = element?.getBoundingClientRect();
      return value ? {
        documentX: Number((value.x + scrollX).toFixed(2)),
        documentY: Number((value.y + scrollY).toFixed(2)),
        width: Number(value.width.toFixed(2)),
        height: Number(value.height.toFixed(2)),
      } : null;
    };
    return {
      viewport: {
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        visualWidth: visualViewport?.width ?? null,
      },
      hero: rect(hero),
      title: rect(title),
      collage: rect(collage),
      row: rect(row),
      play: rect(play),
      actionCount: hero?.querySelectorAll(".editorial-collection-actions > button").length ?? 0,
      episodeCount: document.querySelectorAll(".editorial-collection-episode").length,
      youtubeMarkCount: document.querySelectorAll(".editorial-episode-provider .content-source-mark.is-youtube").length,
      decodedImages: Array.from(document.querySelectorAll(".editorial-collection-detail img")).map((image) => ({
        currentSrc: image.currentSrc,
        complete: image.complete,
        naturalWidth: image.naturalWidth,
        naturalHeight: image.naturalHeight,
      })),
      scrollY,
    };
  });
}

function auditFailures(audit, label) {
  const failures = [];
  if (audit.mutations.length) failures.push(`${label}: mutations ${JSON.stringify(audit.mutations)}`);
  if (audit.forbiddenRequests.length) failures.push(`${label}: forbidden requests ${JSON.stringify(audit.forbiddenRequests)}`);
  if (audit.externalRequests.length) failures.push(`${label}: external requests ${JSON.stringify(audit.externalRequests)}`);
  return failures;
}

async function runViewport(browser, viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    hasTouch: viewport.touch,
    isMobile: viewport.width <= 390,
  });
  const page = await context.newPage();
  const fixture = createPublicCollectionsFixture();
  const audit = createPublicCollectionsAudit();
  await installPublicCollectionsFixtureRoutes(page, fixture, audit, baseUrl);
  const failures = [];
  const phases = {};
  const runtimeErrors = [];
  page.on("console", (message) => { if (message.type() === "error") runtimeErrors.push(`console: ${message.text()}`); });
  page.on("pageerror", (error) => runtimeErrors.push(`page: ${error.message}`));

  try {
    await page.goto(new URL("/dashboard/collections", baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await loadImages(page, ".editorial-collections-page");
    const card = page.locator(".editorial-collection-card").first();
    await card.waitFor({ state: "visible", timeout: 15_000 });
    const initial = await readIndexState(page);
    phases.indexInitial = initial;
    if (initial.viewport.clientWidth !== viewport.width || !closeEnough(initial.viewport.visualWidth ?? viewport.width, viewport.width)) failures.push(`${viewport.name}/index: viewport drift`);
    if (initial.viewport.scrollWidth !== initial.viewport.clientWidth) failures.push(`${viewport.name}/index: horizontal overflow`);
    if (!initial.title || !initial.card || !initial.art || !initial.count) failures.push(`${viewport.name}/index: required geometry missing`);
    if (initial.columns !== viewport.columns) failures.push(`${viewport.name}/index: ${initial.columns} columns, expected ${viewport.columns}`);
    if (!closeEnough(initial.art?.height ?? 0, viewport.artHeight)) failures.push(`${viewport.name}/index: art height ${initial.art?.height}`);
    if (initial.background !== "rgba(0, 0, 0, 0)") failures.push(`${viewport.name}/index: default surface ${initial.background}`);
    if (initial.transitionProperty !== "background-color" || initial.transitionDuration !== "0.15s" || initial.transitionEasing !== "cubic-bezier(0.4, 0, 0.2, 1)") failures.push(`${viewport.name}/index: transition drift`);
    if (initial.chevronOpacity !== "0") failures.push(`${viewport.name}/index: default Chevron opacity ${initial.chevronOpacity}`);

    if (viewport.touch) {
      await page.evaluate(() => document.addEventListener("click", (event) => event.preventDefault(), true));
      await card.tap();
      await page.evaluate(() => document.activeElement?.blur());
      await page.waitForTimeout(350);
      const afterTap = await readIndexState(page);
      phases.indexAfterTap = afterTap;
      if (!sameRect(initial.card, afterTap.card) || afterTap.background !== "rgba(0, 0, 0, 0)") failures.push(`${viewport.name}/index: touch left sticky surface`);
      if (afterTap.chevronOpacity !== "0") failures.push(`${viewport.name}/index: touch left sticky Chevron`);
    } else {
      await card.hover();
      await page.waitForTimeout(180);
      const hover = await readIndexState(page);
      phases.indexHover = hover;
      if (!sameRect(initial.card, hover.card)) failures.push(`${viewport.name}/index: card moved on hover`);
      if (!closeEnough(colorAlpha(hover.background), 0.8, 0.01)) failures.push(`${viewport.name}/index: hover background ${hover.background}`);
      if (!closeEnough((hover.count?.documentX ?? 0) - (initial.count?.documentX ?? 0), -16)) failures.push(`${viewport.name}/index: count movement drift`);
      if (hover.chevronOpacity !== "1") failures.push(`${viewport.name}/index: hover Chevron opacity ${hover.chevronOpacity}`);
      await page.mouse.move(1, 1);
      await page.waitForTimeout(180);
    }
    await page.screenshot({ path: join(outputDir, `${viewport.name}-index.png`), fullPage: false });

    if (viewport.name === "desktop-1440") {
      await card.click();
      await page.waitForURL((url) => url.pathname === `/dashboard/collections/${fixture.primary.id}`, { timeout: 15_000 });
    } else {
      await page.goto(new URL(`/dashboard/collections/${fixture.primary.id}`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    }
    await settle(page);
    await page.locator(".editorial-collection-hero").waitFor({ state: "visible", timeout: 15_000 });
    await loadImages(page, ".editorial-collection-detail");
    const detail = await readDetailState(page);
    phases.detail = detail;
    if (detail.viewport.scrollWidth !== detail.viewport.clientWidth) failures.push(`${viewport.name}/detail: horizontal overflow`);
    if (!detail.hero || !detail.title || !detail.collage || !detail.row || !detail.play) failures.push(`${viewport.name}/detail: required geometry missing`);
    if (viewport.width >= 640 && !closeEnough(detail.hero?.height ?? 0, 281)) failures.push(`${viewport.name}/detail: Hero height ${detail.hero?.height}`);
    if (viewport.width >= 640 && !closeEnough(detail.collage?.width ?? 0, 144)) failures.push(`${viewport.name}/detail: collage width ${detail.collage?.width}`);
    if (viewport.width >= 640 && !closeEnough(detail.row?.height ?? 0, 150)) failures.push(`${viewport.name}/detail: row height ${detail.row?.height}`);
    if (viewport.width < 640 && !closeEnough(detail.play?.width ?? 0, 48)) failures.push(`${viewport.name}/detail: mobile cover width ${detail.play?.width}`);
    if (detail.actionCount !== 2 || detail.episodeCount !== fixture.primary.episodes.length || detail.youtubeMarkCount !== 1) failures.push(`${viewport.name}/detail: action/episode/source count drift`);
    if (!detail.decodedImages.length || detail.decodedImages.some((image) => !image.complete || image.naturalWidth <= 0 || image.naturalHeight <= 0 || !image.currentSrc.includes("ytimg.com"))) failures.push(`${viewport.name}/detail: image decode drift ${JSON.stringify(detail.decodedImages)}`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-detail.png`), fullPage: false });

    if (viewport.name === "desktop-1440") {
      await page.goBack({ waitUntil: "domcontentloaded" });
      await settle(page);
      const restoredPath = new URL(page.url()).pathname;
      if (restoredPath !== "/dashboard/collections" || !await page.locator(".editorial-collection-card").count()) failures.push(`${viewport.name}/back: restored ${restoredPath}`);
      phases.back = { path: restoredPath, scrollY: await page.evaluate(() => scrollY) };
    }
    failures.push(...auditFailures(audit, viewport.name));
    if (runtimeErrors.length) failures.push(`${viewport.name}: runtime errors ${runtimeErrors.join(" | ")}`);
  } catch (error) {
    failures.push(`${viewport.name}/runtime: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await context.close();
  }
  return { scenario: viewport.name, failures, phases, runtimeErrors, requestAudit: audit };
}

async function runReducedMotion(browser) {
  const context = await browser.newContext({ viewport: { width: 1024, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  const fixture = createPublicCollectionsFixture();
  const audit = createPublicCollectionsAudit();
  await installPublicCollectionsFixtureRoutes(page, fixture, audit, baseUrl);
  const failures = [];
  try {
    await page.goto(new URL("/dashboard/collections", baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    const card = page.locator(".editorial-collection-card").first();
    await card.hover();
    const state = await readIndexState(page);
    if (state.transitionDuration !== "0s") failures.push(`reduced-motion: card transition ${state.transitionDuration}`);
    if (!closeEnough(colorAlpha(state.background), 0.8, 0.01) || state.chevronOpacity !== "1") failures.push("reduced-motion: final hover state missing");
    failures.push(...auditFailures(audit, "reduced-motion"));
    return { scenario: "reduced-motion", failures, phases: { hover: state }, requestAudit: audit };
  } catch (error) {
    failures.push(`reduced-motion/runtime: ${error instanceof Error ? error.message : String(error)}`);
    return { scenario: "reduced-motion", failures, phases: {}, requestAudit: audit };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.env.UI_LAB_BROWSER_CHANNEL || "chrome" });
const results = [];
try {
  for (const viewport of viewports) results.push(await runViewport(browser, viewport));
  results.push(await runReducedMotion(browser));
} finally {
  await browser.close();
}

const failures = results.flatMap((result) => result.failures);
const report = {
  generatedAt: new Date().toISOString(),
  baseUrl,
  evidenceScope: "Deterministic local five-width public Collections index/detail ownership regression; reference measurements come from the recorded visual baseline.",
  passed: failures.length === 0,
  scenarios: results.length,
  failures,
  results,
};
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);

if (failures.length) {
  console.error(`Public Collections matrix failed with ${failures.length} issue(s).`);
  failures.forEach((failure) => console.error(`- ${failure}`));
  console.error(`Report: ${join(outputDir, "report.json")}`);
  process.exitCode = 1;
} else {
  console.log(`Public Collections matrix passed ${results.length}/${results.length} scenarios.`);
  console.log(`Report: ${join(outputDir, "report.json")}`);
}
