import assert from "node:assert/strict";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import { createPodcastDetailFixture, createPodcastDetailAudit, installPodcastDetailFixtureRoutes } from "./podcast-detail-fixture.mjs";

const base = "http://127.0.0.1:3000";
const original = process.env.ARTWORK_DETAIL_FIXTURE
  ? JSON.parse(readFileSync(process.env.ARTWORK_DETAIL_FIXTURE, "utf8"))
  : await fetch(`${base}/api/episodes/4401?include_related=false`).then(response => {
    assert.ok(response.ok);
    return response.json();
  });
const root = new URL(`../artifacts/${new Date().toISOString().replaceAll(":", "-")}-episode-artwork-duration/`, import.meta.url);
mkdirSync(root, { recursive: true });
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const results = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 1024, isMobile: width < 1024 });
    const page = await context.newPage();
    const fixture = createPodcastDetailFixture();
    const itemImage = `${base}/fixture-item.svg`, channelImage = `${base}/fixture-channel.svg`;
    Object.assign(fixture.episodes[0], { episode_image_url: itemImage, podcast_image_url: channelImage, duration_seconds: 8858 });
    Object.assign(fixture.episodes[1], { episode_image_url: null, podcast_image_url: channelImage, duration_seconds: 848 });
    const audit = createPodcastDetailAudit(fixture);
    try {
      await page.addInitScript(() => { localStorage.setItem("shengzhi-locale", "zh"); localStorage.setItem("shengzhi-theme", "light"); });
      await installPodcastDetailFixtureRoutes(page, fixture, audit);
      await page.route("**/fixture-*.svg", route => route.fulfill({ contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="${route.request().url().includes("item") ? "#9675ed" : "#f2ca61"}"/></svg>` }));
      await page.route("**/api/**", async route => {
        const url = new URL(route.request().url()), path = url.pathname;
        if (path === `/api/episodes/${fixture.latest.id}`) {
          const detail = structuredClone(original);
          detail.episode = { ...detail.episode, ...fixture.latest };
          detail.title = fixture.latest.title;
          detail.navigation = { previous: null, next: null };
          return route.fulfill({ json: detail });
        }
        if (path.startsWith(`/api/episodes/${fixture.latest.id}/`)) {
          if (path.endsWith("/state")) return route.fulfill({ json: original.state });
          if (path.endsWith("/chat-history")) return route.fulfill({ json: { episode_id: fixture.latest.id, revision: 0, messages: [] } });
          if (path.endsWith("/processing")) return route.fulfill({ json: { job: null, request: null } });
          return route.fulfill({ json: [] });
        }
        return route.fallback();
      });
      await page.goto(`${base}/dashboard/podcasts/${fixture.detail.id}`);
      const rows = page.locator(".podcast-detail-episode");
      await rows.first().waitFor();
      assert.equal(await rows.nth(0).locator(".podcast-row-main > img").getAttribute("src"), itemImage);
      assert.equal(await rows.nth(1).locator(".podcast-row-main > img").getAttribute("src"), channelImage);
      assert.match(await rows.nth(0).locator(".podcast-row-meta").innerText(), /2h27m/);
      assert.match(await rows.nth(1).locator(".podcast-row-meta").innerText(), /14m/);
      assert.doesNotMatch(await page.locator(".podcast-detail-list").innerText(), /分钟|小时/);
      await rows.first().locator(".podcast-row-more").click();
      assert.equal(await page.locator(".library-episode-control-dialog img").first().getAttribute("src"), itemImage);
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await rows.first().locator(".podcast-row-main").click();
      await page.locator(".episode-hero").waitFor();
      assert.equal(await page.locator(".episode-cover-column > img").getAttribute("src"), itemImage);
      assert.equal(await page.locator(".podcast-byline img").getAttribute("src"), channelImage);
      assert.match(await page.locator(".episode-meta").innerText(), /2h27m/);
      await page.waitForFunction(() => [...document.querySelectorAll(".episode-hero img")].every(img => img.complete && img.naturalWidth > 0));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      await page.screenshot({ path: new URL(`${width}.png`, root).pathname });
      assert.equal(audit.processRequests.length, 0);
      results.push({ width, passed: true });
    } catch (error) { results.push({ width, passed: false, error: String(error) }); }
    finally { await context.close(); }
  }
} finally { await browser.close(); }
writeFileSync(new URL("report.json", root), JSON.stringify(results, null, 2));
console.log(JSON.stringify({ root: root.pathname, results }, null, 2));
if (results.some(r => !r.passed)) process.exitCode = 1;
