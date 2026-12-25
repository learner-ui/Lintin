#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const labRoot = resolve(scriptDir, "..");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const baseOrigin = new URL(baseUrl).origin;
const outputDir = join(labRoot, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-youtube-visibility-matrix`);
const viewports = [
  { name: "phone-320", width: 320, height: 720, touch: true },
  { name: "phone-390", width: 390, height: 844, touch: true },
  { name: "tablet-768", width: 768, height: 900, touch: true },
  { name: "desktop-1024", width: 1024, height: 900, touch: false },
  { name: "desktop-1440", width: 1440, height: 900, touch: false },
];
const visibilityKey = "shengzhi-youtube-video-visible";

function fail(failures, condition, message) {
  if (!condition) failures.push(message);
}

async function settle(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.waitForTimeout(250);
}

async function readState(page) {
  return page.evaluate((key) => ({
    stored: localStorage.getItem(key),
    pressed: document.querySelector(".compact-player-video-toggle")?.getAttribute("aria-pressed") || null,
    hidden: document.querySelector(".compact-youtube-player")?.classList.contains("is-hidden") ?? null,
    toggleCount: document.querySelectorAll(".compact-player-video-toggle").length,
  }), visibilityKey);
}

async function runViewport(browser, viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    screen: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    hasTouch: viewport.touch,
    isMobile: viewport.touch,
  });
  const page = await context.newPage();
  const failures = [];
  try {
    await page.addInitScript((key) => {
      if (localStorage.getItem(key) == null) localStorage.setItem(key, "false");
    }, visibilityKey);
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() !== "GET" || url.origin !== baseOrigin) {
        await route.abort("blockedbyclient");
        return;
      }
      await route.continue();
    });
    await page.goto(new URL("/dashboard/episodes/3880", baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.locator(".compact-player-video-toggle").waitFor({ state: "visible", timeout: 15_000 });
    await settle(page);
    const initial = await readState(page);
    fail(failures, initial.toggleCount === 1, `${viewport.name}: video toggle count is ${initial.toggleCount}`);
    fail(failures, initial.stored === "false" && initial.pressed === "false" && initial.hidden, `${viewport.name}: stored closed state was not restored (${JSON.stringify(initial)})`);

    await page.locator(".compact-player-video-toggle").click();
    const opened = await readState(page);
    fail(failures, opened.stored === "true" && opened.pressed === "true" && !opened.hidden, `${viewport.name}: opening video did not persist (${JSON.stringify(opened)})`);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator(".compact-player-video-toggle").waitFor({ state: "visible", timeout: 15_000 });
    await settle(page);
    const reopened = await readState(page);
    fail(failures, reopened.stored === "true" && reopened.pressed === "true" && !reopened.hidden, `${viewport.name}: refresh reopened the wrong video state (${JSON.stringify(reopened)})`);

    await page.locator(".compact-player-video-toggle").click();
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator(".compact-player-video-toggle").waitFor({ state: "visible", timeout: 15_000 });
    await settle(page);
    const closedAgain = await readState(page);
    fail(failures, closedAgain.stored === "false" && closedAgain.pressed === "false" && closedAgain.hidden, `${viewport.name}: second close did not survive refresh (${JSON.stringify(closedAgain)})`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-closed.png`), fullPage: false, animations: "disabled" });
    return { viewport, failures, initial, opened, reopened, closedAgain };
  } catch (error) {
    failures.push(`${viewport.name}: ${error instanceof Error ? error.message : String(error)}`);
    return { viewport, failures };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.env.UI_LAB_BROWSER_CHANNEL || "chrome" });
const results = [];
try {
  for (const viewport of viewports) results.push(await runViewport(browser, viewport));
} finally {
  await browser.close();
}
const failures = results.flatMap((result) => result.failures);
const report = { generatedAt: new Date().toISOString(), baseUrl, visibilityKey, passed: failures.length === 0, results };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(`YouTube visibility matrix ${failures.length ? "failed" : "passed"} ${results.filter((result) => result.failures.length === 0).length}/${results.length} scenarios.`);
console.log(`Report: ${join(outputDir, "report.json")}`);
if (failures.length) {
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exitCode = 1;
}
