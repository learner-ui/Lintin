#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const labRoot = resolve(scriptDir, "..");
const artifactRoot = join(labRoot, "artifacts");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const outputDir = join(artifactRoot, `${new Date().toISOString().replace(/[:.]/g, "-")}-ask-history-responsive`);
const viewports = [
  { name: "phone-320", width: 320, height: 720, touch: true },
  { name: "phone-390", width: 390, height: 844, touch: true },
  { name: "tablet-768", width: 768, height: 900, touch: true },
  { name: "desktop-1024", width: 1024, height: 900, touch: false },
  { name: "desktop-1440", width: 1440, height: 900, touch: false },
];

function closeEnough(actual, expected, tolerance = 0.75) {
  return Math.abs(actual - expected) <= tolerance;
}

async function settle(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

async function rect(locator) {
  return locator.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      background: style.backgroundColor,
      borderColor: style.borderColor,
      boxShadow: style.boxShadow,
      outlineStyle: style.outlineStyle,
      padding: style.padding,
    };
  });
}

async function runScenario(browser, viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    hasTouch: viewport.touch,
    isMobile: viewport.touch,
  });
  const page = await context.newPage();
  const failures = [];
  const mutations = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") mutations.push({ method: request.method(), url: request.url() });
  });
  try {
    await page.goto(new URL("/dashboard/ask/history", baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);

    const pageBox = await rect(page.locator(".ask-history-page"));
    const form = await rect(page.locator(".ask-history-search"));
    const inputWrap = await rect(page.locator(".ask-history-search > span"));
    const input = page.locator(".ask-history-search input");
    const submit = await rect(page.locator(".ask-history-search > button"));
    const viewportState = await page.evaluate(() => ({
      innerWidth,
      innerHeight,
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      visualViewport: window.visualViewport ? {
        width: window.visualViewport.width,
        offsetLeft: window.visualViewport.offsetLeft,
      } : null,
      widePageLayers: [...document.querySelectorAll(".page-frame *")].filter((element) => {
        const style = getComputedStyle(element);
        const bounds = element.getBoundingClientRect();
        return ["fixed", "sticky"].includes(style.position) && bounds.width > 250;
      }).map((element) => element.className?.toString?.() || element.tagName),
    }));

    const expectedX = viewport.width >= 1024 ? 200 : viewport.width >= 640 ? 24 : 16;
    const expectedPageWidth = viewport.width >= 1024 ? viewport.width - 224 : viewport.width >= 640 ? viewport.width - 48 : viewport.width - 32;
    const expectedInputWidth = Math.min(576, expectedPageWidth - 48);
    if (!closeEnough(pageBox.x, expectedX) || !closeEnough(pageBox.width, expectedPageWidth)) failures.push(`${viewport.name}: page is ${pageBox.width}px at x=${pageBox.x}`);
    if (!closeEnough(form.x, pageBox.x) || !closeEnough(form.width, pageBox.width) || !closeEnough(form.height, 40)) failures.push(`${viewport.name}: form does not span the content box`);
    if (!closeEnough(inputWrap.width, expectedInputWidth) || !closeEnough(inputWrap.height, 40)) failures.push(`${viewport.name}: search is ${inputWrap.width}×${inputWrap.height}`);
    if (!closeEnough(submit.width, 40) || !closeEnough(submit.height, 40) || !closeEnough(submit.x - (inputWrap.x + inputWrap.width), 8)) failures.push(`${viewport.name}: Submit geometry or gap drifted`);
    if (viewportState.scrollWidth !== viewportState.clientWidth || viewportState.clientWidth !== viewport.width) failures.push(`${viewport.name}: horizontal overflow or client width drifted`);
    if (viewport.touch && viewportState.visualViewport && (!closeEnough(viewportState.visualViewport.width, viewport.width) || !closeEnough(viewportState.visualViewport.offsetLeft, 0))) failures.push(`${viewport.name}: visual viewport drifted`);
    if (viewportState.widePageLayers.length) failures.push(`${viewport.name}: page-local wide fixed/sticky layer ${viewportState.widePageLayers.join(", ")}`);

    await input.focus();
    await page.waitForTimeout(180);
    const focused = await rect(page.locator(".ask-history-search > span"));
    if (focused.borderColor === inputWrap.borderColor || focused.boxShadow === "none") failures.push(`${viewport.name}: search focus surface is missing`);
    await page.keyboard.press("Tab");
    await page.waitForTimeout(180);
    const blurred = await rect(page.locator(".ask-history-search > span"));
    if (blurred.borderColor !== inputWrap.borderColor || blurred.boxShadow !== "none") failures.push(`${viewport.name}: search focus surface did not clear`);

    const initialRows = await page.locator(".ask-history-row").count();
    if (initialRows) {
      const firstRow = page.locator(".ask-history-row").first();
      const href = await firstRow.getAttribute("href");
      if (!href?.startsWith("/dashboard/answer/")) failures.push(`${viewport.name}: History row target drifted`);
      await firstRow.focus();
      if ((await rect(firstRow)).outlineStyle === "none") failures.push(`${viewport.name}: History row keyboard focus is not visible`);
    }

    await input.fill("__ask_history_no_match_matrix__");
    const empty = page.locator(".ask-history-empty");
    await empty.waitFor({ state: "visible" });
    const emptyBox = await rect(empty);
    const emptyIcon = await rect(empty.locator("svg"));
    const statusText = (await empty.locator(".ask-history-status").innerText()).trim();
    if (!closeEnough(emptyBox.x, pageBox.x) || !closeEnough(emptyBox.width, pageBox.width) || !closeEnough(emptyBox.y - (form.y + form.height), 96)) failures.push(`${viewport.name}: empty state alignment or vertical chain drifted`);
    if (!closeEnough(emptyIcon.width, 32) || !closeEnough(emptyIcon.height, 32)) failures.push(`${viewport.name}: empty icon is ${emptyIcon.width}×${emptyIcon.height}`);
    if (!statusText || /starred episode/i.test(statusText)) failures.push(`${viewport.name}: empty state lost honest Ask semantics`);

    if (viewport.name === "desktop-1440") {
      if (!closeEnough(pageBox.x, 200) || !closeEnough(pageBox.width, 1216) || !closeEnough(form.y, 64)) failures.push(`${viewport.name}: reference desktop content geometry drifted`);
      if (!closeEnough(inputWrap.width, 576) || !closeEnough(submit.x, 784)) failures.push(`${viewport.name}: reference desktop form geometry drifted`);
      if (!closeEnough(emptyBox.x, 200) || !closeEnough(emptyBox.y, 200) || !closeEnough(emptyBox.width, 1216) || !closeEnough(emptyBox.height, 72)) failures.push(`${viewport.name}: reference desktop empty geometry drifted`);
    }

    await empty.click({ position: { x: 4, y: 4 } });
    await page.waitForTimeout(180);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-empty.png`), fullPage: true, animations: "disabled" });
    if (mutations.length) failures.push(`${viewport.name}: unexpected mutation requests ${JSON.stringify(mutations)}`);
    return { scenario: viewport.name, failures, mutations, initialRows, viewportState, pageBox, form, inputWrap, submit, focused, blurred, emptyBox, emptyIcon, statusText };
  } catch (error) {
    failures.push(`${viewport.name}/runtime: ${error instanceof Error ? error.message : String(error)}`);
    return { scenario: viewport.name, failures, mutations };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.env.UI_LAB_BROWSER_CHANNEL || "chrome" });
const results = [];
try {
  for (const viewport of viewports) results.push(await runScenario(browser, viewport));
} finally {
  await browser.close();
}
const failures = results.flatMap((result) => result.failures);
const report = { generatedAt: new Date().toISOString(), baseUrl, passed: failures.length === 0, scenarios: results.length, failures, results };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
const passedScenarios = results.filter((result) => result.failures.length === 0).length;
console.log(`Ask History responsive matrix ${failures.length ? "failed" : "passed"} ${passedScenarios}/${results.length} scenarios.`);
console.log(`Report: ${join(outputDir, "report.json")}`);
if (failures.length) {
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exitCode = 1;
}
