import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";

const base = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(base).hostname));
const directory = new URL(`../artifacts/${new Date().toISOString().replaceAll(":", "-")}-clips-index/`, import.meta.url);
mkdirSync(directory, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const report = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: width === 320 ? 720 : width === 390 ? 844 : 900 }, isMobile: width < 768, hasTouch: width < 1024 });
    const page = await context.newPage();
    let deleted = false;
    let deletes = 0;
    const clip = { id: "fixture-clip", episode_id: 1, title: "理解复杂世界中的学习方法与思维习惯", episode_title: "学习方法访谈", podcast_title: "真实内容测试", start_seconds: 50, end_seconds: 117, created_at: "2026-09-16T00:00:00Z", status: "SUCCEEDED", excerpt: "这是从片段时间区间提取的逐字稿正文。它需要以两行截断的方式呈现，并保留完整内容供后续详情查看。" };
    await page.route("**/api/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/clips") return route.fulfill({ json: deleted ? [] : [clip] });
      if (url.pathname === "/api/clips/fixture-clip" && route.request().method() === "GET") return route.fulfill({ json: { ...clip, podcast_id: 1, summary: null, source_layer: "corrected", sentences: [{ id: "sentence-1", start_seconds:50, end_seconds:117, speaker:"讲者", text:clip.excerpt }] } });
      if (url.pathname === "/api/lists") return route.fulfill({ status: 503, json: { detail: "List source unavailable" } });
      if (route.request().method() === "DELETE" && url.pathname === "/api/clips/fixture-clip") {
        deleted = true; deletes++; return route.fulfill({ json: { deleted: clip.id } });
      }
      if (route.request().method() !== "GET") return route.abort();
      return route.continue();
    });
    try {
      await page.goto(`${base}/dashboard/clips`);
      const card = page.locator(".episode-clip-card");
      await card.waitFor();
      await page.evaluate(() => document.fonts.ready);
      const geometry = await card.boundingBox();
      assert.ok(Math.abs(geometry.x - (width >= 1024 ? 200 : width >= 768 ? 24 : 16)) < 1);
      assert.ok(Math.abs(geometry.y - (width >= 768 ? 164 : 144)) < 1);
      const expectedWidth = width >= 1024 ? (width - 224 - 16) / 2 : width - (width >= 768 ? 48 : 32);
      assert.ok(Math.abs(geometry.width - expectedWidth) < 1);
      assert.equal(await page.locator(".episode-clip-card audio").count(), 0);
      await page.screenshot({ path: new URL(`${width}.png`, directory).pathname });
      const input = page.locator(".clips-library-search input");
      await input.fill("没有匹配");
      assert.equal(await card.count(), 1, "draft must not filter until submit");
      await input.press("Enter");
      await card.waitFor({ state: "detached" });
      await input.fill("学习"); await input.press("Enter"); await card.waitFor();
      await card.locator(".episode-clip-more").click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      await dialog.getByRole("button", { name: /加入列表|Add to List/ }).click();
      await page.getByRole("alert").filter({ hasText: "List source unavailable" }).waitFor();
      await page.keyboard.press("Escape"); await dialog.waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.classList.contains("episode-clip-more"));
      await card.locator(".episode-clip-card-link").click();
      await page.getByRole("heading", { name: clip.episode_title, exact:true }).waitFor();
      assert.ok(page.url().endsWith("/dashboard/clips/fixture-clip"));
      await page.getByText(`讲者: ${clip.excerpt}`, { exact:true }).waitFor();
      assert.equal(await page.getByText("尚未生成片段摘要", { exact:true }).count(),1);
      assert.equal(await page.locator('.topbar-back').count(),1);
      const hero = await page.locator('h1').evaluate(element => element.parentElement.parentElement.getBoundingClientRect().toJSON());
      assert.equal(hero.y,width<768?48:64);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth),false);
      await page.goBack(); await card.waitFor();
      await card.locator(".episode-clip-more").click();
      await dialog.waitFor();
      await dialog.getByRole("button", { name: /删除片段|Delete Clip/ }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: /取消|Cancel/, exact: true }).click();
      assert.equal(deletes, 0);
      await card.locator(".episode-clip-more").click();
      await dialog.getByRole("button", { name: /删除片段|Delete Clip/ }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "删除", exact:true }).click();
      await card.waitFor({ state: "detached" });
      assert.equal(deletes, 1);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false);
      report.push({ width, geometry, passed: true });
    } catch (error) { report.push({ width, passed: false, error: String(error) }); }
    await context.close();
  }
} finally { await browser.close(); }
writeFileSync(new URL("report.json", directory), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ directory: directory.pathname, report }, null, 2));
process.exitCode = report.every(item => item.passed) ? 0 : 1;
