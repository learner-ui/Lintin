#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import {
  createEpisodeRouteCssAudit,
  createEpisodeRouteCssFixture,
  installEpisodeRouteCssFixtureRoutes,
} from "./episode-route-css-fixture.mjs";

const scriptDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const labRoot = resolve(scriptDir, "..");
const outputDir = join(labRoot, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-episode-route-css-matrix`);
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const viewports = [
  { name: "phone-320", width: 320, height: 720, touch: true },
  { name: "phone-390", width: 390, height: 844, touch: true },
  { name: "tablet-768", width: 768, height: 900, touch: true },
  { name: "desktop-1024", width: 1024, height: 900, touch: false },
  { name: "desktop-1440", width: 1440, height: 900, touch: false },
  { name: "desktop-1440-reduced", width: 1440, height: 900, touch: false, reducedMotion: true },
];

function fail(failures, condition, message) {
  if (!condition) failures.push(message);
}

async function settle(page, selector) {
  await page.locator(selector).waitFor({ state: "visible", timeout: 20_000 });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
  });
}

async function readSurface(page, selector, children = {}) {
  return page.evaluate(({ rootSelector, childSelectors }) => {
    const rect = (target) => {
      const element = document.querySelector(target);
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return Object.fromEntries(["x", "y", "width", "height", "top", "right", "bottom", "left"]
        .map((key) => [key, Math.round(box[key] * 1000) / 1000]));
    };
    const element = document.querySelector(rootSelector);
    const style = element ? getComputedStyle(element) : null;
    return {
      frame: {
        innerWidth,
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        visualWidth: visualViewport?.width ?? innerWidth,
      },
      rect: rect(rootSelector),
      style: style ? {
        display: style.display,
        position: style.position,
        minHeight: style.minHeight,
        padding: style.padding,
        borderRadius: style.borderRadius,
        animationDuration: style.animationDuration,
        opacity: style.opacity,
        transform: style.transform,
      } : null,
      children: Object.fromEntries(Object.entries(childSelectors).map(([name, target]) => [name, rect(target)])),
    };
  }, { rootSelector: selector, childSelectors: children });
}

async function createPage(browser, viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    hasTouch: viewport.touch,
    isMobile: viewport.touch,
    reducedMotion: viewport.reducedMotion ? "reduce" : "no-preference",
  });
  const page = await context.newPage();
  const fixture = createEpisodeRouteCssFixture();
  const audit = createEpisodeRouteCssAudit();
  await installEpisodeRouteCssFixtureRoutes(page, fixture, audit, baseUrl);
  return { context, page, fixture, audit };
}

function checkAudit(failures, audit, label) {
  fail(failures, audit.mutations.length === 0, `${label}: mutation request escaped fixture: ${JSON.stringify(audit.mutations)}`);
  fail(failures, audit.externalRequests.length === 0, `${label}: external request escaped fixture: ${JSON.stringify(audit.externalRequests)}`);
  fail(failures, audit.forbiddenRequests.length === 0, `${label}: forbidden request: ${JSON.stringify(audit.forbiddenRequests)}`);
}

function checkFrame(failures, state, label) {
  fail(failures, state.frame.scrollWidth === state.frame.clientWidth, `${label}: document overflows horizontally`);
  fail(failures, Math.abs(state.frame.visualWidth - state.frame.clientWidth) <= 1, `${label}: visual viewport diverges from layout viewport`);
}

async function runLoading(browser, viewport, failures) {
  const { context, page, fixture, audit } = await createPage(browser, viewport);
  try {
    await page.goto(`${baseUrl}/dashboard/episodes/${fixture.ids.loading}`);
    await settle(page, ".episode-workspace-loading");
    const state = await readSurface(page, ".episode-workspace-loading", {
      cover: ".episode-loading-cover",
      navigation: ".episode-loading-navigation",
      actions: ".episode-loading-actions",
      tabs: ".episode-loading-tabs",
      content: ".episode-loading-content",
    });
    checkFrame(failures, state, `${viewport.name} loading`);
    fail(failures, state.children.cover && state.children.content, `${viewport.name}: loading skeleton is incomplete`);
    fail(failures, await page.locator(".episode-export-dialog, .episode-translate-dialog, .episode-unprocessed").count() === 0, `${viewport.name}: loading state leaked another Episode state`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-loading.png`), fullPage: false });
    checkAudit(failures, audit, `${viewport.name} loading`);
    return state;
  } finally {
    await context.close();
  }
}

async function runUnprocessed(browser, viewport, failures) {
  const { context, page, fixture, audit } = await createPage(browser, viewport);
  try {
    await page.goto(`${baseUrl}/dashboard/episodes/${fixture.ids.unprocessed}`);
    await settle(page, ".episode-unprocessed");
    const state = await readSurface(page, ".episode-unprocessed", {
      cta: ".episode-unprocessed-cta",
      icon: ".episode-unprocessed-icon",
      processButton: ".episode-unprocessed-cta > button",
      shownotes: ".episode-unprocessed .shownotes",
    });
    state.visibility = await page.evaluate(() => ({
      tabs: document.querySelectorAll(".workspace-tabs").length,
      exportButtons: document.querySelectorAll("[aria-label='导出'], [aria-label='Export']").length,
      translateButtons: document.querySelectorAll("[aria-label='翻译'], [aria-label='Translate']").length,
      chat: document.querySelectorAll(".episode-ask-fab, .episode-chat-panel").length,
    }));
    checkFrame(failures, state, `${viewport.name} unprocessed`);
    fail(failures, state.children.cta && state.children.processButton, `${viewport.name}: unprocessed CTA is incomplete`);
    fail(failures, Object.values(state.visibility).every((count) => count === 0), `${viewport.name}: unprocessed state leaked locked knowledge actions`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-unprocessed.png`), fullPage: false });
    checkAudit(failures, audit, `${viewport.name} unprocessed`);
    return state;
  } finally {
    await context.close();
  }
}

async function openDialog(page, trigger, dialogSelector, failures, label, screenshotName) {
  await trigger.click();
  const dialog = page.locator(dialogSelector);
  await dialog.waitFor({ state: "visible" });
  await page.waitForTimeout(240);
  const state = await readSurface(page, dialogSelector);
  fail(failures, await dialog.evaluate((element) => element.contains(document.activeElement)), `${label}: focus did not enter dialog`);
  await page.screenshot({ path: join(outputDir, screenshotName), fullPage: false });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached", timeout: 1_500 });
  await page.waitForTimeout(40);
  fail(failures, await trigger.evaluate((element) => document.activeElement === element), `${label}: Escape did not restore trigger focus`);
  return state;
}

async function runProcessed(browser, viewport, failures) {
  const { context, page, fixture, audit } = await createPage(browser, viewport);
  try {
    await page.goto(`${baseUrl}/dashboard/episodes/${fixture.ids.processed}`);
    await settle(page, ".workspace-tabs");
    const exportTrigger = page.getByRole("button", { name: /^(导出|Export)$/ }).first();
    const translateTrigger = page.getByRole("button", { name: /^(翻译|Translate)$/ }).first();
    await exportTrigger.waitFor({ state: "visible", timeout: 20_000 });
    await translateTrigger.waitFor({ state: "visible", timeout: 20_000 });
    fail(failures, await exportTrigger.count() === 1 && await translateTrigger.count() === 1, `${viewport.name}: processed actions are incomplete`);
    const exportDialog = await openDialog(
      page,
      exportTrigger,
      ".episode-export-dialog[data-state='open']",
      failures,
      `${viewport.name} Export`,
      `${viewport.name}-export.png`,
    );
    const translateDialog = await openDialog(
      page,
      translateTrigger,
      ".episode-translate-dialog[data-state='open']",
      failures,
      `${viewport.name} Translate`,
      `${viewport.name}-translate.png`,
    );
    const frame = await readSurface(page, ".episode-workspace");
    checkFrame(failures, frame, `${viewport.name} processed`);
    checkAudit(failures, audit, `${viewport.name} processed`);
    return { frame, exportDialog, translateDialog };
  } finally {
    await context.close();
  }
}

async function runViewport(browser, viewport) {
  const failures = [];
  const loading = await runLoading(browser, viewport, failures);
  const unprocessed = await runUnprocessed(browser, viewport, failures);
  const processed = await runProcessed(browser, viewport, failures);
  return { viewport, passed: failures.length === 0, failures, loading, unprocessed, processed };
}

mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.env.UI_LAB_BROWSER_CHANNEL || "chrome" });
const results = [];
try {
  for (const viewport of viewports) results.push(await runViewport(browser, viewport));
} finally {
  await browser.close();
}
const report = { generatedAt: new Date().toISOString(), baseUrl, passed: results.every((result) => result.passed), results };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(`Episode route CSS matrix ${report.passed ? "passed" : "failed"} ${results.filter((result) => result.passed).length}/${results.length} scenarios.`);
console.log(`Report: ${join(outputDir, "report.json")}`);
if (!report.passed) {
  for (const failure of results.flatMap((result) => result.failures)) console.error(`- ${failure}`);
  process.exitCode = 1;
}
