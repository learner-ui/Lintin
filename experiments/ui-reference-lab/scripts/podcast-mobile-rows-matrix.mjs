import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { createPodcastDetailFixture, createPodcastDetailAudit, installPodcastDetailFixtureRoutes } from "./podcast-detail-fixture.mjs";

const output = new URL(`../artifacts/${new Date().toISOString().replaceAll(":", "-")}-podcast-mobile-rows/`, import.meta.url);
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const results = [];
try {
  for (const [width, theme, motion] of [...[320, 390, 639, 640, 768, 1024, 1440].map(w => [w, "light", "no-preference"]), [390, "dark", "reduce"]]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 1024, hasTouch: width < 1024, colorScheme: theme, reducedMotion: motion });
    const page = await context.newPage();
    const fixture = createPodcastDetailFixture();
    Object.assign(fixture.episodes[0], { title: "长标题验收：移动播客列表必须保留两行标题与简介，并且不会被右侧操作按钮截断", description: "这是一段用于验证移动端信息密度和换行的简介。".repeat(12), is_read: 1, completed: 0, workspace_ready: true });
    Object.assign(fixture.episodes[1], { title: "短标题", description: "", is_read: 0, completed: 1, workspace_ready: false });
    Object.assign(fixture.episodes[0], { play_position_seconds: 900, duration_seconds: 3600 });
    Object.assign(fixture.episodes[1], { play_position_seconds: 0 });
    Object.assign(fixture.episodes[2], { play_position_seconds: 3600, duration_seconds: 3600 });
    const audit = createPodcastDetailAudit(fixture);
    try {
      await page.addInitScript(({ theme }) => { localStorage.setItem("shengzhi-theme", theme); localStorage.setItem("shengzhi-locale", "zh"); }, { theme });
      await installPodcastDetailFixtureRoutes(page, fixture, audit);
      await page.goto(`http://127.0.0.1:3000/dashboard/podcasts/${fixture.detail.id}`);
      await page.locator(".podcast-detail-episode").first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      const rowList = page.locator(".podcast-detail-episode");
      const progress = rowList.nth(0).locator('[data-episode-status="listening"]');
      await progress.waitFor();
      assert.match(await progress.innerText(), /25%/);
      assert.equal(await rowList.nth(1).locator('[data-episode-status="listening"], [data-episode-status="listened"]').count(), 0, "mark complete cannot fabricate listening");
      assert.equal(await rowList.nth(2).locator('[data-episode-status="listened"]').count(), 1);
      const badgeGeometry = await progress.evaluate(e => {
        const b = e.getBoundingClientRect(), cover = e.previousElementSibling.getBoundingClientRect();
        return { width: b.width, height: b.height, gap: b.top - cover.bottom, center: b.left + b.width / 2 - cover.left - cover.width / 2 };
      });
      assert.equal(badgeGeometry.gap, 8);
      assert.equal(badgeGeometry.height, 16);
      assert.equal(badgeGeometry.center, 0);
      const state = await page.evaluate(() => {
        const rows = [...document.querySelectorAll(".podcast-detail-episode")];
        const read = e => {
          const s = getComputedStyle(e), r = e.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom, border: s.borderWidth, font: s.fontSize, line: s.lineHeight, display: s.display, clamp: s.webkitLineClamp };
        };
        return {
          viewport: { client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth, visual: visualViewport.width },
          rows: rows.slice(0, 2).map(e => ({ box: read(e), copy: read(e.querySelector(".podcast-row-copy")), title: read(e.querySelector("h2")), description: e.querySelector("p") ? read(e.querySelector("p")) : null, more: read(e.querySelector("button")), icon: read(e.querySelector("button svg")), vertical: !!e.querySelector(".lucide-ellipsis-vertical"), timer: read(e.querySelector(".lucide-timer")), read: !!e.querySelector('[data-episode-status="read"]'), ready: !!e.querySelector(".podcast-row-status.ready") })),
          heroClamp: getComputedStyle(document.querySelector(".podcast-detail-description")).webkitLineClamp,
          follow: read(document.querySelector(".podcast-followed")),
        };
      });
      const mobile = width < 640;
      assert.equal(state.viewport.client, state.viewport.scroll, "horizontal overflow");
      assert.equal(Math.round(state.viewport.visual), width);
      assert.equal(state.heroClamp, "2");
      assert.equal(state.follow.border, "1px");
      const [long, short] = state.rows;
      assert.equal(long.description.clamp, "2");
      assert.equal(long.description.h, mobile ? 32 : 40);
      assert.equal(long.description.font, mobile ? "12px" : "14px");
      assert.equal(long.title.h, mobile ? 48 : 28);
      assert.equal(long.box.border, mobile ? "0px" : "1px");
      assert.equal(long.box.h, Math.max(long.copy.h, mobile ? 48 : 64) + (mobile ? 24 : 26));
      assert.equal(short.description, null, "empty description must stay empty");
      assert.ok(short.box.h < long.box.h, "rows must size to their content");
      assert.equal(short.box.y - long.box.bottom, mobile ? 0 : 16);
      assert.ok(long.read && !short.read, "read state must not follow completed state");
      assert.ok(long.ready && !short.ready, "readiness must come from workspace eligibility");
      assert.equal(long.more.h, long.box.h - (mobile ? 0 : 2));
      assert.equal(long.more.w, mobile ? 44 : 57);
      assert.equal(long.icon.w, 16);
      assert.ok(long.vertical);
      assert.equal(long.timer.w, mobile ? 12 : 16);
      if (mobile) assert.equal(long.icon.x - long.more.x, 8);
      await page.locator(".podcast-row-more").first().click();
      await page.getByRole("dialog").waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await page.locator(".podcast-detail-description-toggle").click();
      assert.equal(await page.locator(".podcast-detail-description").evaluate(e => getComputedStyle(e).display), "block");
      await page.locator(".podcast-detail-description-toggle").click();
      await page.screenshot({ path: new URL(`${width}-${theme}.png`, output).pathname });
      assert.equal(audit.processRequests.length, 0);
      assert.equal(audit.audioRequests.length, 0);
      results.push({ width, theme, motion, passed: true, state });
    } catch (error) {
      results.push({ width, theme, motion, passed: false, error: String(error) });
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
writeFileSync(new URL("report.json", output), JSON.stringify(results, null, 2));
console.log(JSON.stringify({ output: output.pathname, results: results.map(({state, ...result}) => result) }, null, 2));
if (results.some(r => !r.passed)) process.exitCode = 1;
