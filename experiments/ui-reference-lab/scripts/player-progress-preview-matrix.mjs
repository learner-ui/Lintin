#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const labRoot = resolve(scriptDir, "..");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const browserPath = process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const outputDir = join(labRoot, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-player-progress-preview-matrix`);
const viewports = [
  { name: "phone-320", width: 320, height: 700, hasTouch: true, isMobile: true },
  { name: "phone-390", width: 390, height: 844, hasTouch: true, isMobile: true },
  { name: "tablet-768", width: 768, height: 1024, hasTouch: true, isMobile: false },
  { name: "desktop-1024", width: 1024, height: 768, hasTouch: false, isMobile: false },
  { name: "desktop-1440", width: 1440, height: 900, hasTouch: false, isMobile: false },
];

async function fetchRecentEpisode() {
  const response = await fetch(new URL("/api/episodes?state=history&sort=newest&limit=1", baseUrl));
  if (!response.ok) throw new Error(`Playback history returned HTTP ${response.status}.`);
  const episode = (await response.json())[0];
  if (!episode?.id) throw new Error("A playback-history episode is required for the preview matrix.");
  return episode;
}

async function previewState(page, surface) {
  return page.evaluate((selector) => {
    const marker = document.querySelector(`${selector} .player-progress-preview`);
    if (!marker) return null;
    const style = getComputedStyle(marker);
    const rect = marker.getBoundingClientRect();
    return {
      className: marker.className,
      left: style.left,
      opacity: style.opacity,
      rect: {
        x: +rect.x.toFixed(2),
        y: +rect.y.toFixed(2),
        width: +rect.width.toFixed(2),
        height: +rect.height.toFixed(2),
      },
      text: marker.querySelector("span")?.textContent?.trim() || "",
    };
  }, surface);
}

const episode = await fetchRecentEpisode();
mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: browserPath });
const results = [];
try {
  for (const viewport of viewports) {
    const context = await browser.newContext({
      viewport,
      hasTouch: viewport.hasTouch,
      isMobile: viewport.isMobile,
      reducedMotion: "reduce",
      colorScheme: "light",
    });
    const page = await context.newPage();
    const failures = [];
    const mutations = [];
    await page.route("**/api/**", route => ["GET", "HEAD", "OPTIONS"].includes(route.request().method())
      ? route.continue() : route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    page.on("request", (request) => {
      const method = request.method();
      if (!["GET", "HEAD", "OPTIONS"].includes(method) && request.url().startsWith(baseUrl)) {
        mutations.push(`${method} ${new URL(request.url()).pathname}`);
      }
    });
    try {
      await page.goto(new URL(`/dashboard/episodes/${episode.id}`, baseUrl).toString(), {
        waitUntil: "domcontentloaded",
        timeout: 45_000,
      });
      await page.locator(".global-player").waitFor({ state: "visible", timeout: 15_000 });
      await page.waitForTimeout(180);
      await page.mouse.move(1, 1);

      const compact = page.locator(".compact-player-progress");
      const compactBox = await compact.boundingBox();
      if (!compactBox) throw new Error("Compact progress rail has no visible bounds.");
      await page.mouse.move(compactBox.x + compactBox.width * 0.72, compactBox.y + compactBox.height / 2);
      await page.waitForTimeout(140);
      const compactPreview = await previewState(page, ".compact-player-progress");
      if (compactPreview) failures.push(`compact progress mounted a preview: ${JSON.stringify(compactPreview)}`);
      await page.screenshot({ path: join(outputDir, `${viewport.name}-compact-hover.png`) });

      const timeBeforeExpand = await page.locator("audio").first().evaluate((audio) => audio.currentTime).catch(() => null);
      await compact.click({ position: { x: 12, y: 7 } });
      await page.locator(".expanded-player").waitFor({ state: "visible", timeout: 10_000 });
      const timeAfterExpand = await page.locator("audio").first().evaluate((audio) => audio.currentTime).catch(() => null);
      if (timeBeforeExpand != null && timeAfterExpand != null && Math.abs(timeAfterExpand - timeBeforeExpand) > 0.35) {
        failures.push(`compact progress click changed playback by ${Math.abs(timeAfterExpand - timeBeforeExpand).toFixed(3)}s`);
      }

      const expanded = page.locator(".expanded-player-progress");
      const expandedBox = await expanded.boundingBox();
      if (!expandedBox) throw new Error("Expanded progress rail has no visible bounds.");
      await page.mouse.move(expandedBox.x + expandedBox.width * 0.72, expandedBox.y + expandedBox.height / 2);
      await page.waitForTimeout(140);
      const expandedHover = await previewState(page, ".expanded-player-progress");
      if (!expandedHover?.className.includes("is-visible") || Number(expandedHover.opacity) < 0.9 || !/^\d+:\d{2}$/.test(expandedHover.text)) {
        failures.push(`expanded progress did not show a formatted preview: ${JSON.stringify(expandedHover)}`);
      }
      await page.screenshot({ path: join(outputDir, `${viewport.name}-expanded-hover.png`) });

      await page.mouse.move(1, 1);
      await page.waitForTimeout(20);
      const expandedLeave = await previewState(page, ".expanded-player-progress");
      await page.waitForTimeout(140);
      const expandedHidden = await previewState(page, ".expanded-player-progress");
      if (!expandedLeave || !expandedHidden || expandedLeave.left !== expandedHover?.left) {
        failures.push(`expanded preview position changed during exit: ${JSON.stringify({ expandedHover, expandedLeave })}`);
      }
      if (expandedHidden?.className.includes("is-visible") || Number(expandedHidden?.opacity ?? 1) > 0.05) {
        failures.push(`expanded preview remained visible after leave: ${JSON.stringify(expandedHidden)}`);
      }
      if (mutations.length) failures.push(`preview check issued mutation requests: ${mutations.join(", ")}`);

      const slider = expanded.locator('input[type="range"]');
      await slider.click({ position: { x: expandedBox.width * 0.4, y: 8 } });
      const clickedOutline = await expanded.locator(".player-progress-track").evaluate(el => getComputedStyle(el).outlineStyle);
      if (clickedOutline !== "none") failures.push(`clicked progress outline: ${clickedOutline}`);
      await page.mouse.move(expandedBox.x + expandedBox.width * 0.4, expandedBox.y + expandedBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(expandedBox.x + expandedBox.width * 0.7, expandedBox.y + expandedBox.height / 2, { steps: 8 });
      await page.mouse.up();
      await page.mouse.move(1, 1);
      await page.waitForTimeout(160);
      const afterDrag = await previewState(page, ".expanded-player-progress");
      if (Number(afterDrag?.opacity ?? 1) > 0.05) failures.push("preview remained after drag and leave");

      results.push({
        viewport,
        compactPreview,
        expandedHover,
        expandedLeave,
        expandedHidden,
        playbackDelta: timeBeforeExpand == null || timeAfterExpand == null
          ? null
          : +Math.abs(timeAfterExpand - timeBeforeExpand).toFixed(3),
        mutations,
        failures,
      });
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
      results.push({ viewport, mutations, failures });
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}

const failures = results.flatMap((result) => result.failures.map((failure) => `${result.viewport.name}: ${failure}`));
const report = {
  generatedAt: new Date().toISOString(),
  baseUrl,
  episode: { id: episode.id, title: episode.title },
  viewports,
  summary: { scenarios: results.length, passed: results.length - results.filter((result) => result.failures.length).length, failed: results.filter((result) => result.failures.length).length, failures: failures.length },
  results,
};
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ outputDir, episode: episode.id, summary: report.summary, failures }, null, 2));
if (failures.length) process.exitCode = 1;
