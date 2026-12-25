#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const labRoot = resolve(scriptDir, "..");
const outputDir = join(labRoot, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-billing-matrix`);
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const viewports = [
  { name: "phone-320", width: 320, height: 720, columns: 1, touch: true },
  { name: "phone-390", width: 390, height: 844, columns: 1, touch: true },
  { name: "tablet-768", width: 768, height: 1024, columns: 2, touch: true },
  { name: "desktop-1024", width: 1024, height: 900, columns: 3, touch: false },
  { name: "desktop-1440", width: 1440, height: 1000, columns: 3, touch: false },
];

function columnCount(rects) {
  return new Set(rects.map((rect) => Math.round(rect.x))).size;
}

function pushIf(failures, condition, message) {
  if (condition) failures.push(message);
}

mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
});
const results = [];
try {
  for (const viewport of viewports) {
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      screen: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: 1,
      hasTouch: viewport.touch,
      isMobile: viewport.touch,
    });
    const page = await context.newPage();
    const failures = [];
    const apiRequests = [];
    const forbiddenApiRequests = [];
    const consoleErrors = [];
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const record = { method: request.method(), path: new URL(request.url()).pathname };
      apiRequests.push(record);
      if (record.method === "GET" && record.path === "/api/episodes") {
        await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
        return;
      }
      forbiddenApiRequests.push(record);
      await route.abort();
    });

    try {
      const routeUrl = new URL("/dashboard/billing", baseUrl).toString();
      await page.goto(routeUrl, { waitUntil: "domcontentloaded", timeout: 45_000 });
      await page.waitForSelector(".billing-demo-page", { state: "visible", timeout: 15_000 });
      await page.evaluate(async () => {
        await document.fonts?.ready;
        await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
      });

      const geometry = await page.evaluate(() => {
        const rects = (selector) => [...document.querySelectorAll(selector)].map((element) => {
          const rect = element.getBoundingClientRect();
          return { x: +rect.x.toFixed(2), y: +rect.y.toFixed(2), width: +rect.width.toFixed(2), height: +rect.height.toFixed(2) };
        });
        const root = document.querySelector(".billing-demo-page").getBoundingClientRect();
        const trackCount = (selector) => getComputedStyle(document.querySelector(selector)).gridTemplateColumns.split(" ").filter(Boolean).length;
        return {
          viewport: {
            innerWidth,
            clientWidth: document.documentElement.clientWidth,
            scrollWidth: document.documentElement.scrollWidth,
            visualWidth: window.visualViewport?.width || innerWidth,
          },
          root: { x: +root.x.toFixed(2), width: +root.width.toFixed(2) },
          statusCards: rects(".billing-status-card"),
          tierCards: rects(".billing-tier-card"),
          statusTracks: trackCount(".billing-status-grid"),
          tierTracks: trackCount(".billing-plan-grid"),
          accountActions: rects(".billing-account-actions a, .billing-account-actions button"),
          disabledPurchases: document.querySelectorAll(".billing-unavailable:disabled, .billing-card-actions button:disabled").length,
          annualSelected: document.querySelector('.billing-cycle-tabs [role="tab"][aria-selected="true"]')?.textContent || "",
        };
      });

      pushIf(failures, geometry.viewport.innerWidth !== viewport.width, `${viewport.name}: requested width did not match innerWidth`);
      pushIf(failures, geometry.viewport.clientWidth !== viewport.width, `${viewport.name}: clientWidth is ${geometry.viewport.clientWidth}`);
      pushIf(failures, geometry.viewport.scrollWidth !== geometry.viewport.clientWidth, `${viewport.name}: horizontal overflow is ${geometry.viewport.scrollWidth - geometry.viewport.clientWidth}px`);
      pushIf(failures, geometry.statusCards.length !== 3, `${viewport.name}: expected three status cards`);
      pushIf(failures, geometry.tierCards.length !== 2, `${viewport.name}: expected two tier cards`);
      pushIf(failures, geometry.statusTracks !== viewport.columns || columnCount(geometry.statusCards) !== viewport.columns, `${viewport.name}: status grid has ${geometry.statusTracks} tracks and ${columnCount(geometry.statusCards)} occupied columns`);
      pushIf(failures, geometry.tierTracks !== viewport.columns || columnCount(geometry.tierCards) !== Math.min(viewport.columns, 2), `${viewport.name}: plan grid has ${geometry.tierTracks} tracks and ${columnCount(geometry.tierCards)} occupied columns`);
      pushIf(failures, geometry.accountActions.length !== 4, `${viewport.name}: expected four account actions`);
      pushIf(failures, geometry.disabledPurchases !== 3, `${viewport.name}: purchase/subscription controls are not all disabled`);
      pushIf(failures, !/年付|Annually/.test(geometry.annualSelected), `${viewport.name}: annual cycle is not selected initially`);
      pushIf(failures, forbiddenApiRequests.length !== 0, `${viewport.name}: billing loaded forbidden API requests ${JSON.stringify(forbiddenApiRequests)}`);

      await page.screenshot({ path: join(outputDir, `${viewport.name}-annual.png`), fullPage: true });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(180);
      const monthly = page.getByRole("tab", { name: /月付|Monthly/ });
      await monthly.click();
      await page.waitForFunction(() => document.querySelector('.billing-cycle-tabs [role="tab"][aria-selected="true"]')?.textContent?.match(/月付|Monthly/));
      const monthlyPrices = await page.locator(".billing-tier-price strong").allTextContents();
      pushIf(failures, !monthlyPrices.some((value) => value.includes("9.90")) || !monthlyPrices.some((value) => value.includes("19.90")), `${viewport.name}: monthly prices did not update`);
      await page.evaluate(() => {
        window.scrollTo(0, 0);
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      await page.waitForTimeout(180);
      await page.screenshot({ path: join(outputDir, `${viewport.name}-monthly.png`), fullPage: true });

      const beforeUrl = page.url();
      await page.getByRole("button", { name: /退出登录|Sign Out/ }).click();
      await page.getByRole("status").filter({ hasText: /演示模式不会执行退出|Demo mode does not sign out/ }).waitFor({ state: "visible" });
      pushIf(failures, page.url() !== beforeUrl, `${viewport.name}: demo sign-out navigated away`);
      pushIf(failures, forbiddenApiRequests.length !== 0, `${viewport.name}: billing interaction issued forbidden API requests ${JSON.stringify(forbiddenApiRequests)}`);
      pushIf(failures, consoleErrors.length !== 0, `${viewport.name}: console errors ${JSON.stringify(consoleErrors)}`);
      results.push({ scenario: viewport.name, failures, geometry, apiRequests, forbiddenApiRequests, screenshots: [`${viewport.name}-annual.png`, `${viewport.name}-monthly.png`] });
    } catch (error) {
      failures.push(`${viewport.name}/runtime: ${error instanceof Error ? error.message : String(error)}`);
      results.push({ scenario: viewport.name, failures, apiRequests, forbiddenApiRequests, consoleErrors });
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
  console.error(`Billing matrix failed with ${failures.length} issue(s).`);
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exitCode = 1;
} else {
  console.log(`Billing matrix passed ${results.length}/${results.length} scenarios.`);
}
console.log(`Report: ${join(outputDir, "report.json")}`);
