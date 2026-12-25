#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const labRoot = resolve(scriptDir, "..");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const outputDir = join(labRoot, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-hotkeys-dialog-matrix`);
const viewports = [
  { name: "phone-320", width: 320, height: 720, touch: true },
  { name: "phone-390", width: 390, height: 844, touch: true },
  { name: "tablet-768", width: 768, height: 900, touch: true },
  { name: "desktop-1024", width: 1024, height: 900, touch: false },
  { name: "desktop-1440", width: 1440, height: 900, touch: false },
];

function fail(failures, condition, message) {
  if (!condition) failures.push(message);
}

async function settle(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
  });
}

async function runViewport(browser, viewport) {
  const context = await browser.newContext({
    viewport,
    screen: viewport,
    deviceScaleFactor: 1,
    hasTouch: viewport.touch,
    isMobile: viewport.touch,
    colorScheme: "dark",
  });
  const page = await context.newPage();
  const failures = [];
  const mutations = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") mutations.push(`${request.method()} ${request.url()}`);
  });
  try {
    await page.addInitScript(() => localStorage.setItem("shengzhi-theme", "dark"));
    await page.route("**/api/episodes**", async (route) => {
      const url = new URL(route.request().url());
      if (["history", "queued"].includes(url.searchParams.get("state"))) {
        await route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
        return;
      }
      await route.continue();
    });
    await page.goto(new URL("/dashboard/ask", baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.locator('[data-ui-chrome="floating-controls"]').waitFor({ state: "visible" });
    await settle(page);
    const trigger = page.locator(".topbar-hotkeys");
    if (viewport.width < 640) {
      fail(failures, !(await trigger.isVisible()), `${viewport.name}: Hotkeys trigger should be hidden on mobile`);
      return { viewport, failures, mutations, dialog: null };
    }
    await trigger.click();
    const dialog = page.locator(".hotkeys-dialog");
    const closeButton = dialog.locator(".hotkeys-heading > button");
    await dialog.waitFor({ state: "visible" });
    await page.waitForTimeout(220);
    const state = await dialog.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const grid = element.querySelector(".hotkey-groups");
      const gridRect = grid.getBoundingClientRect();
      const close = element.querySelector(".hotkeys-heading > button");
      const closeRect = close.getBoundingClientRect();
      return {
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right },
        background: style.backgroundColor,
        borderRadius: style.borderRadius,
        padding: style.padding,
        grid: { x: gridRect.x, y: gridRect.y, width: gridRect.width, height: gridRect.height, columns: getComputedStyle(grid).gridTemplateColumns },
        children: grid.children.length,
        close: { x: closeRect.x, y: closeRect.y, width: closeRect.width, height: closeRect.height },
        focused: document.activeElement === close,
        bodyOverflow: getComputedStyle(document.body).overflow,
        text: element.innerText,
      };
    });
    const expectedWidth = Math.min(512, viewport.width - 32);
    fail(failures, Math.abs(state.rect.width - expectedWidth) <= 1, `${viewport.name}: dialog width is ${state.rect.width}`);
    fail(failures, Math.abs(state.rect.height - 332) <= 1, `${viewport.name}: dialog height is ${state.rect.height}`);
    fail(failures, state.rect.x >= -0.5 && state.rect.right <= viewport.width + 0.5, `${viewport.name}: dialog exceeds viewport`);
    fail(failures, state.borderRadius === "8px" && state.padding === "24px", `${viewport.name}: dialog surface tokens drifted`);
    fail(failures, state.children === 16 && state.grid.columns.split(" ").length === 2, `${viewport.name}: shortcut grid shape drifted`);
    fail(failures, state.close.width === 16 && state.close.height === 16 && state.focused, `${viewport.name}: close control geometry/focus drifted`);
    fail(failures, state.bodyOverflow.includes("hidden"), `${viewport.name}: dialog did not lock body scrolling`);
    fail(failures, !state.text.includes("全局播放控制") && !state.text.includes("Global playback controls"), `${viewport.name}: legacy eyebrow remained`);
    fail(failures, !state.text.includes("搜索资料库") && !state.text.includes("Search library"), `${viewport.name}: legacy search shortcut remained`);
    fail(failures, state.text.includes("切换音频同步") || state.text.includes("Toggle sync with audio"), `${viewport.name}: sync shortcut is missing`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-open.png`), fullPage: false });

    await page.mouse.click(state.rect.x + 4, state.rect.y + 4);
    fail(failures, await dialog.isVisible(), `${viewport.name}: pointer inside panel padding closed the dialog`);

    await page.mouse.click(8, 8);
    await dialog.waitFor({ state: "detached" });
    // closeHotkeys restores focus in the frame after React unmounts the dialog.
    // Wait for that lifecycle instead of sampling the active element in the same frame.
    await page.waitForFunction(() => document.activeElement?.classList.contains("topbar-hotkeys"), undefined, { timeout: 1_000 }).catch(() => {});
    fail(failures, await page.evaluate(() => document.activeElement?.classList.contains("topbar-hotkeys")), `${viewport.name}: backdrop close did not restore trigger focus`);

    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.classList.contains("topbar-hotkeys"), undefined, { timeout: 1_000 }).catch(() => {});
    const escapeFocus = await page.evaluate(() => {
      const active = document.activeElement;
      const style = active instanceof HTMLElement ? getComputedStyle(active) : null;
      return {
        restored: active?.classList.contains("topbar-hotkeys") || false,
        outlineStyle: style?.outlineStyle || "",
        outlineWidth: style?.outlineWidth || "",
      };
    });
    fail(failures, escapeFocus.restored, `${viewport.name}: Escape close did not restore trigger focus`);
    fail(failures, escapeFocus.outlineStyle === "none" || escapeFocus.outlineWidth === "0px", `${viewport.name}: restored Hotkeys focus retained an outline`);

    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "visible" });
    await closeButton.click();
    await dialog.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.classList.contains("topbar-hotkeys"), undefined, { timeout: 1_000 }).catch(() => {});
    fail(failures, await page.evaluate(() => document.activeElement?.classList.contains("topbar-hotkeys")), `${viewport.name}: close button did not restore trigger focus`);
    fail(failures, mutations.length === 0, `${viewport.name}: unexpected mutation requests ${JSON.stringify(mutations)}`);
    return { viewport, failures, mutations, dialog: state, escapeFocus };
  } catch (error) {
    failures.push(`${viewport.name}: ${error instanceof Error ? error.message : String(error)}`);
    return { viewport, failures, mutations, dialog: null };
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
const report = { generatedAt: new Date().toISOString(), baseUrl, passed: failures.length === 0, results };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(`Hotkeys dialog matrix ${failures.length ? "failed" : "passed"} ${results.filter((result) => result.failures.length === 0).length}/${results.length} scenarios.`);
console.log(`Report: ${join(outputDir, "report.json")}`);
if (failures.length) {
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exitCode = 1;
}
