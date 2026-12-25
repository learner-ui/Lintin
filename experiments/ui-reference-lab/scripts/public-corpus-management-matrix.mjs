#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const labRoot = resolve(scriptDir, "..");
const outputDir = join(labRoot, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-public-corpus-management-matrix`);
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const viewports = [
  { name: "phone-320", width: 320, height: 720, pageWidth: 288, touch: true },
  { name: "phone-390", width: 390, height: 844, pageWidth: 358, touch: true },
  { name: "tablet-768", width: 768, height: 900, pageWidth: 712, touch: true },
  { name: "desktop-1024", width: 1024, height: 900, pageWidth: 792, touch: false },
  { name: "desktop-1440", width: 1440, height: 1000, pageWidth: 880, touch: false },
];

function source(id, overrides = {}) {
  return {
    id,
    source_url: `https://feed-${id}.example/podcast.xml`,
    resolved_feed_url: `https://feed-${id}.example/podcast.xml`,
    podcast_id: id * 10,
    enabled: true,
    status: "SUCCEEDED",
    etag: `\"feed-${id}\"`,
    last_modified: null,
    last_http_status: 304,
    not_modified_count: 2,
    last_checked_at: "2026-08-21T09:00:00+00:00",
    last_success_at: "2026-08-21T09:00:00+00:00",
    next_check_at: "2026-08-21T15:00:00+00:00",
    consecutive_failures: 0,
    error_message: null,
    ...overrides,
  };
}

function closeEnough(actual, expected, tolerance = 0.75) {
  return Math.abs(actual - expected) <= tolerance;
}

mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.env.UI_LAB_BROWSER_CHANNEL || "chrome" });
const results = [];
try {
  for (const viewport of viewports) {
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: 1,
      hasTouch: viewport.touch,
      isMobile: viewport.touch,
    });
    const page = await context.newPage();
    const failures = [];
    const requests = [];
    const consoleErrors = [];
    const sources = [
      source(1),
      source(2, { status: "RETRY_WAIT", last_http_status: 503, consecutive_failures: 2, error_message: "upstream returned 503" }),
    ];
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    await page.route("**/api/public-corpus/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      requests.push({ method: request.method(), path: url.pathname });
      if (request.method() === "GET" && url.pathname.endsWith("/feeds")) {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(sources) });
        return;
      }
      if (request.method() === "POST" && url.pathname.endsWith("/feeds")) {
        const body = request.postDataJSON();
        const added = source(3, { source_url: body.source_url, resolved_feed_url: null, podcast_id: null, status: "IDLE", etag: null, last_http_status: null, not_modified_count: 0, last_checked_at: null, last_success_at: null, next_check_at: null });
        sources.push(added);
        await route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify(added) });
        return;
      }
      if (request.method() === "POST" && url.pathname.endsWith("/sync-due")) {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ count: 1, results: [] }) });
        return;
      }
      const match = url.pathname.match(/\/feeds\/(\d+)(?:\/sync)?$/);
      if (match) {
        const id = Number(match[1]);
        const index = sources.findIndex((item) => item.id === id);
        if (request.method() === "PATCH") {
          sources[index] = { ...sources[index], enabled: request.postDataJSON().enabled, status: "IDLE" };
          await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(sources[index]) });
          return;
        }
        if (request.method() === "POST") {
          sources[index] = { ...sources[index], status: "SUCCEEDED", last_http_status: 304, error_message: null, consecutive_failures: 0 };
          await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ result: "NOT_MODIFIED", source: sources[index], catalog: null, error: null }) });
          return;
        }
      }
      await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ detail: "unhandled fixture request" }) });
    });
    await page.route("**/api/episodes**", async (route) => {
      await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    });
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (/\/api\/(?:asr|ai|episodes\/[^/]+\/(?:audio|process)|downloads?)/i.test(path)) {
        failures.push(`${viewport.name}: forbidden request ${request.method()} ${path}`);
      }
    });
    try {
      await page.goto(new URL("/dashboard/public-corpus", baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
      await page.waitForSelector(".public-feed-row", { timeout: 15_000 });
      await page.evaluate(async () => {
        await document.fonts?.ready;
        await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
      });
      const geometry = await page.evaluate(() => {
        const root = document.querySelector(".public-corpus-page").getBoundingClientRect();
        return {
          page: { x: root.x, width: root.width },
          clientWidth: document.documentElement.clientWidth,
          scrollWidth: document.documentElement.scrollWidth,
          headings: document.querySelectorAll("h1").length,
          rows: document.querySelectorAll(".public-feed-row").length,
          statuses: [...document.querySelectorAll(".public-feed-copy small")].map((item) => item.textContent),
        };
      });
      if (!closeEnough(geometry.page.width, viewport.pageWidth)) failures.push(`${viewport.name}: page width ${geometry.page.width}, expected ${viewport.pageWidth}`);
      if (geometry.clientWidth !== viewport.width) failures.push(`${viewport.name}: clientWidth ${geometry.clientWidth}`);
      if (geometry.scrollWidth !== geometry.clientWidth) failures.push(`${viewport.name}: horizontal overflow ${geometry.scrollWidth - geometry.clientWidth}px`);
      if (geometry.headings !== 1 || geometry.rows !== 2) failures.push(`${viewport.name}: h1/row count is ${geometry.headings}/${geometry.rows}`);
      if (!geometry.statuses.some((value) => value?.includes("SUCCEEDED")) || !geometry.statuses.some((value) => value?.includes("RETRY_WAIT"))) failures.push(`${viewport.name}: visible status text is missing`);

      const firstRow = page.locator(".public-feed-row").first();
      if (!viewport.touch) {
        const before = await firstRow.evaluate((element) => getComputedStyle(element).backgroundColor);
        await firstRow.hover();
        await page.waitForTimeout(180);
        const after = await firstRow.evaluate((element) => getComputedStyle(element).backgroundColor);
        if (before === after) failures.push(`${viewport.name}: row hover surface did not change`);
      }
      const refresh = firstRow.getByRole("button", { name: /刷新节目资料|Refresh feed metadata/ });
      await refresh.focus();
      if (!await refresh.evaluate((element) => document.activeElement === element)) failures.push(`${viewport.name}: refresh control cannot receive focus`);
      await refresh.click();
      await page.waitForSelector("text=/没有新资料|No metadata changes/");

      const secondRow = page.locator(".public-feed-row").nth(1);
      await secondRow.getByRole("button", { name: /暂停调度|Pause scheduling/ }).click();
      await page.waitForFunction(() => document.querySelectorAll(".public-feed-row")[1]?.classList.contains("is-disabled"));
      if (!await secondRow.evaluate((element) => element.classList.contains("is-disabled"))) failures.push(`${viewport.name}: pause did not update the row state`);

      const input = page.getByRole("textbox", { name: /播客来源|Podcast source/ });
      await input.fill("https://new.example/feed.xml");
      await page.getByRole("button", { name: /登记|Add/ }).click();
      await page.waitForFunction(() => document.querySelectorAll(".public-feed-row").length === 3);
      if (await page.locator(".public-feed-row").count() !== 3) failures.push(`${viewport.name}: register did not append the source`);

      if (viewport.touch) {
        const touchTargets = await page.locator(".public-feed-actions button").evaluateAll((buttons) => buttons.map((button) => {
          const rect = button.getBoundingClientRect();
          return [rect.width, rect.height];
        }));
        if (touchTargets.some(([width, height]) => width < 44 || height < 44)) failures.push(`${viewport.name}: action touch target is below 44px`);
      }
      await page.screenshot({ path: join(outputDir, `${viewport.name}.png`), fullPage: true });
      const mutationPaths = requests.filter((item) => item.method !== "GET").map((item) => item.path);
      if (mutationPaths.some((path) => /audio|process|asr|ai/i.test(path))) failures.push(`${viewport.name}: processing mutation leaked into management flow`);
      if (consoleErrors.length) failures.push(`${viewport.name}: console errors ${JSON.stringify(consoleErrors)}`);
      results.push({ scenario: viewport.name, failures, geometry, requests, screenshot: `${viewport.name}.png` });
    } catch (error) {
      failures.push(`${viewport.name}/runtime: ${error instanceof Error ? error.message : String(error)}`);
      results.push({ scenario: viewport.name, failures, requests, consoleErrors });
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}

const failures = results.flatMap((result) => result.failures);
const report = { generatedAt: new Date().toISOString(), baseUrl, passed: failures.length === 0, scenarios: results.length, failures, results };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
if (failures.length) {
  console.error(`Public corpus management matrix failed with ${failures.length} issue(s).`);
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exitCode = 1;
} else {
  console.log(`Public corpus management matrix passed ${results.length}/${results.length} scenarios.`);
}
console.log(`Report: ${join(outputDir, "report.json")}`);
