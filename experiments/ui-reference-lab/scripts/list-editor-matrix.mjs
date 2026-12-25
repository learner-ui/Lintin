import { assertLibraryBackdrop } from './library-backdrop-contract.mjs';
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";

const base = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
assert.ok(["localhost", "127.0.0.1"].includes(new URL(base).hostname));
const directory = new URL(`../artifacts/${new Date().toISOString().replaceAll(":", "-")}-list-editor/`, import.meta.url);
mkdirSync(directory, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: "chrome" });
const report = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: width === 320 ? 720 : width === 390 ? 844 : 900 }, isMobile: width < 768, hasTouch: width < 1024 });
    const page = await context.newPage();
    let items = [], writes = 0;
    await page.route("**/api/**", async route => {
      const url = new URL(route.request().url()), method = route.request().method();
      if (url.pathname.startsWith("/api/lists")) {
        if (method === "GET") return route.fulfill({ json: items });
        const payload = route.request().postDataJSON(); writes++;
        await new Promise(resolve => setTimeout(resolve, 150));
        if (payload.name === "冲突") return route.fulfill({ status: 409, json: { detail: "A list with this name already exists" } });
        const item = method === "POST" ? { ...payload, id: items.length + 1, episode_count: 0, podcast_count: 0, clip_count: 0, episodes: [] } : { ...items.find(x => x.id === Number(url.pathname.split("/").at(-1))), ...payload };
        items = method === "POST" ? [...items, item] : items.map(x => x.id === item.id ? item : x);
        return route.fulfill({ json: item });
      }
      if (method !== "GET") return route.abort();
      return route.continue();
    });
    try {
      await page.goto(`${base}/dashboard/lists`);
      await page.locator(".library-create-action").click();
      let dialog = page.locator("dialog.library-list-dialog");
      await dialog.waitFor();await assertLibraryBackdrop(dialog);
      await dialog.evaluate(async element => { await Promise.all(element.getAnimations().map(animation => animation.finished)); });
      const rect = await dialog.boundingBox();
      assert.ok(rect.x >= 0 && rect.x + rect.width <= width + 1);
      assert.ok(Math.abs(rect.width - (width < 640 ? width : 512)) < 1);
      assert.ok(Math.abs(rect.height - (width < 640 ? 412 : 392)) < 1);
      assert.equal(await dialog.locator('[type="submit"]').isDisabled(), true);
      for (const [kind, label] of [["episodes", "节目"], ["podcasts", "播客"], ["clips", "片段"]]) {
        if (kind !== "episodes") await page.locator(".library-create-action").click();
        dialog = page.locator("dialog.library-list-dialog");
        await dialog.getByRole("button", { name: label, exact: true }).click();
        await dialog.getByRole("button", { name: "列表图标" }).click();
        const icons = page.getByRole("dialog", { name: "选择图标" });
        await icons.evaluate(async element => { await Promise.all(element.getAnimations().map(animation => animation.finished)); });
        const iconRect = await icons.boundingBox();
        assert.ok(Math.abs(iconRect.height - (width === 320 ? 720 : width === 390 ? 844 : 530)) < 1);
        assert.equal(await icons.locator('button[aria-pressed]').count(), 28);
        await icons.getByRole("button", { name: "coffee", exact: true }).click();
        await dialog.locator("input").fill(`${label}测试`);
        await dialog.getByRole("button", { name: "列表图标" }).click();
        await page.keyboard.press("Escape");
        assert.equal(await dialog.locator("input").inputValue(), `${label}测试`);
        await page.screenshot({ path: new URL(`${width}-${kind}.png`, directory).pathname });
        await dialog.locator('[type="submit"]').click();
        await dialog.waitFor({ state: "detached" });
        assert.equal(items.at(-1).kind, kind); assert.equal(items.at(-1).icon, "coffee");
        assert.equal(await page.locator(".library-list-row").count(), 1);
      }
      assert.equal(writes, 3);
      await page.locator(".library-list-menu-trigger").click();
      await page.getByRole("button", { name: "编辑", exact: true }).click();
      dialog = page.locator("dialog.library-list-dialog");
      await dialog.evaluate(async element => { await Promise.all(element.getAnimations().map(animation => animation.finished)); });
      const editRect = await dialog.boundingBox();
      assert.ok(Math.abs(editRect.height - 300) < 1, `edit dialog height ${editRect.height}`);
      assert.equal(await dialog.locator('.library-list-type-buttons').count(), 0);
      await dialog.locator("input").fill("冲突"); await dialog.locator('[type="submit"]').click();
      await dialog.getByRole("alert").waitFor();
      await dialog.locator("input").fill("已编辑"); await dialog.locator('[type="submit"]').click();
      await dialog.waitFor({ state: "detached" });
      assert.equal(items.at(-1).name, "已编辑");
      await page.reload();
      await page.getByRole("tab", { name: "片段", exact: true }).click();
      await page.getByText("已编辑", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false);
      report.push({ width, rect, writes, passed: true });
    } catch (error) { report.push({ width, passed: false, error: String(error), stack: error.stack }); }
    await context.close();
  }
} finally { await browser.close(); }
writeFileSync(new URL("report.json", directory), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ directory: directory.pathname, report }, null, 2));
process.exitCode = report.every(x => x.passed) ? 0 : 1;
