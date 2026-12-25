#!/usr/bin/env node

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseUrl).hostname)) throw new Error("Local URLs only");
const outputDir = join(dirname(fileURLToPath(import.meta.url)), "../artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-transcript-tool-surface-matrix`);
mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const reports = [];

async function surfaces(page) {
  return page.locator(".transcript-tool-rail > button").evaluateAll((buttons) => buttons.map((button) => {
    const style = getComputedStyle(button);
    const rect = button.getBoundingClientRect();
    const icon = button.querySelector("svg").getBoundingClientRect();
    return {
      label: button.getAttribute("aria-label"),
      background: style.backgroundColor,
      alpha: Number(style.backgroundColor.match(/\/\s*([\d.]+)/)?.[1] ?? 1),
      border: style.border,
      shadow: style.boxShadow,
      blur: style.backdropFilter,
      opacity: style.opacity,
      transform: style.transform,
      color: style.color,
      glass: button.getAttribute("data-ui-surface"),
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      icon: { width: icon.width, height: icon.height },
    };
  }));
}

function assertResting(items) {
  assert.equal(items.length, 3, "Search, More and Sync must all be tested");
  for (const item of items) {
    assert.equal(item.alpha, 0.5, `${item.label}: resting alpha`);
    assert.equal(item.glass, "glass");
    assert.equal(item.blur, "none");
    assert.equal(item.opacity, "1");
    assert.equal(item.transform, "none");
    assert.deepEqual([item.rect.width, item.rect.height, item.icon.width, item.icon.height], [32, 32, 16, 16]);
    assert.equal(item.shadow, items[0].shadow);
    assert.equal(item.background, items[0].background);
  }
}

try {
  for (const theme of ["light", "dark"]) {
    for (const [width, split] of [[320, false], [390, false], [768, false], [1024, false], [1440, false], [1024, true], [1440, true]]) {
      const name = `${theme}-${width}-${split ? "split" : "page"}`;
      const context = await browser.newContext({ viewport: { width, height: width < 640 ? 844 : 900 }, hasTouch: width < 1024, isMobile: width < 640, deviceScaleFactor: width < 640 ? 2 : 1, colorScheme: theme });
      await context.addInitScript((color) => {
        localStorage.setItem("shengzhi-locale", "zh");
        localStorage.setItem("shengzhi-theme", color);
      }, theme);
      const page = await context.newPage();
      const report = { name, errors: [], mutations: [] };
      page.on("pageerror", (error) => report.errors.push(error.message));
      await page.route("**/api/**", async (route) => {
        const request = route.request();
        if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) {
          report.mutations.push(`${request.method()} ${new URL(request.url()).pathname}`);
          return route.abort();
        }
        return route.continue();
      });
      try {
        await page.goto(`${baseUrl}/dashboard/episodes/4255?${split ? "layout=transcript&tab=shownotes" : "tab=transcript"}&locate=93.265185`);
        const search = page.getByRole("button", { name: "搜索逐字稿", exact: true });
        await search.waitFor({ state: "visible" });
        await page.waitForTimeout(400);
        // Align real transcript text under the sticky rail without editing its DOM.
        await page.locator(".sentence-transcript").evaluate((reader) => {
          const sentence = reader.querySelector(".transcript-turn-copy > span.active") || reader.querySelectorAll(".transcript-turn-copy > span")[15];
          let owner = reader.parentElement;
          while (owner && !(owner.scrollHeight > owner.clientHeight && /auto|scroll/.test(getComputedStyle(owner).overflowY))) owner = owner.parentElement;
          const top = reader.classList.contains("transcript-variant-panel") ? owner.getBoundingClientRect().top + 16 : innerWidth < 640 ? 136 : 144;
          const delta = sentence.getBoundingClientRect().top - top - 30;
          if (owner) owner.scrollTop += delta;
          else window.scrollBy(0, delta);
        });
        await page.waitForTimeout(180);
        report.resting = await surfaces(page);
        await page.screenshot({ path: join(outputDir, `${name}-resting.png`) });
        assertResting(report.resting);
        if (width >= 1024) {
          await search.hover();
          await page.waitForTimeout(200);
          assert.equal((await surfaces(page))[0].alpha, 0.8, "fine-pointer hover");
          await page.mouse.down();
          report.pressed = (await surfaces(page))[0];
          assert.equal(report.pressed.opacity, "1");
          assert.equal(report.pressed.transform, "none");
          await page.mouse.move(2, 2);
          await page.mouse.up();
          await page.waitForTimeout(200);
          assertResting(await surfaces(page));
        }
        if (width < 1024) {
          const cdp = await context.newCDPSession(page);
          const rect = await search.boundingBox();
          await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: rect.x + 16, y: rect.y + 16 }] });
          report.pressed = (await surfaces(page))[0];
          assert.equal(report.pressed.alpha, 0.5, "touch must not stick desktop hover");
          assert.equal(report.pressed.opacity, "1");
          assert.equal(report.pressed.transform, "none");
          await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await cdp.detach();
        } else await search.click();
        await page.getByRole("textbox", { name: "搜索内容" }).waitFor({ state: "visible" });
        await page.waitForTimeout(200);
        report.open = (await surfaces(page))[0];
        assert.notEqual(report.open.background, report.resting[0].background, "open feedback");
        assert.notEqual(report.open.color, report.resting[0].color, "open foreground");
        assert.equal(await search.getAttribute("aria-expanded"), "true");
        await page.screenshot({ path: join(outputDir, `${name}-search.png`) });
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "搜索逐字稿");
        assert.equal(await search.getAttribute("aria-expanded"), "false");
        assert.ok(await search.evaluate((element) => element === document.activeElement), "Escape restores focus");
        await page.getByRole("button", { name: "更多逐字稿操作", exact: true }).click();
        await page.getByRole("menu").waitFor({ state: "visible" });
        await page.keyboard.press("Escape");
        await page.locator(".transcript-follow-locator").click();
        await page.locator(".transcript-follow-locator").waitFor({ state: "detached" });
        report.viewport = await page.evaluate(() => ({ visual: visualViewport.width, client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
        assert.ok(report.viewport.scroll <= report.viewport.client, "no horizontal overflow");
        assert.ok(Math.abs(report.viewport.visual - width) <= 1, "actual visual viewport");
        assert.deepEqual(report.errors, []);
        assert.deepEqual(report.mutations, []);
      } catch (error) {
        report.failure = error.message;
      } finally {
        reports.push(report);
        await context.close();
      }
      console.log(`${name}: ${report.failure || "PASS"}`);
    }
  }
} finally {
  await browser.close();
  writeFileSync(join(outputDir, "report.json"), JSON.stringify(reports, null, 2));
}
console.log(outputDir);
if (reports.some((report) => report.failure)) process.exitCode = 1;
