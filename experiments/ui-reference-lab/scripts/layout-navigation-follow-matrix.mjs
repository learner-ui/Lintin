import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";

// Isolated browser only: real read-only library/media; all writes intercepted.
const base = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(base).hostname));
const out = resolve(import.meta.dirname, "../artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-layout-navigation-follow`);
mkdirSync(out, { recursive: true });
const detail = await fetch(`${base}/api/episodes/4404`).then(r => r.json());
const podcastId = detail.episode.podcast_id;
const report = { source: "Real local episode 4404 and decoded audio; state writes isolated", cases: [] };
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const pause = ms => new Promise(r => setTimeout(r, ms));

async function mode(page, expected) {
  await page.waitForFunction(value => document.querySelector(`.workspace-view-controls button[aria-label="${value}"]`)?.getAttribute("aria-pressed") === "true", expected);
}
const labels = { player: "Player split view", transcript: "Transcript split view", content: "Single column" };
async function choose(page, value) {
  console.log(`choose ${value} ${page.url()}`);
  await page.getByRole("button", { name: labels[value], exact: true }).click();
  await mode(page, labels[value]);
  await pause(200);
}
async function home(page) {
  await page.locator('a[href="/dashboard/home"]:visible').first().click();
  await page.waitForURL("**/dashboard/home");
  await page.locator(".compact-player-title").waitFor();
}
async function audioState(page) {
  return page.locator("audio").first().evaluate(a => ({ marker: a.dataset.layoutTest, time: a.currentTime, paused: a.paused, duration: a.duration, ready: a.readyState, src: a.currentSrc }));
}

try {
  for (const width of (process.env.WIDTHS || "320,390,768,1024,1440").split(",").map(Number)) {
    const height = width === 320 ? 720 : width === 390 ? 844 : 900;
    const context = await browser.newContext({ viewport: { width, height }, isMobile: width < 1024, hasTouch: width < 1024, reducedMotion: process.env.REDUCED_MOTION ? "reduce" : "no-preference" });
    await context.addInitScript(() => localStorage.setItem("shengzhi-locale", "en"));
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.setDefaultNavigationTimeout(45000);
    const row = { width, height, checks: [], errors: [], media: [] };
    report.cases.push(row);
    let loading = null;
    const mediaResponses = [];
    page.on("response", r => { if (/\/audio(?:\?|$)/.test(r.url())) mediaResponses.push({ status: r.status(), type: r.headers()["content-type"], length: r.headers()["content-length"] }); });
    page.on("pageerror", e => row.errors.push(e.message));
    await page.route("**/api/**", async route => {
      const req = route.request(), url = new URL(req.url());
      if (!['GET', 'HEAD'].includes(req.method())) {
        if (/\/episodes\/\d+\/state$/.test(url.pathname)) return route.fulfill({ json: { ...detail.state, ...JSON.parse(req.postData() || "{}") } });
        row.errors.push(`Unexpected write blocked: ${req.method()} ${url.pathname}`);
        return route.fulfill({ status: 403, json: { detail: "Isolated test blocked mutation" } });
      }
      if (url.pathname === "/api/episodes" && url.searchParams.get("state") === "history") return route.fulfill({ json: [] });
      if (loading && url.pathname === `/api/podcasts/${podcastId}`) {
        await pause(700);
        if (loading === "metadata-error") return route.fulfill({ status: 503, json: { detail: "Metadata test failure" } });
      }
      if (loading && url.pathname === "/api/episodes" && url.searchParams.get("podcast_id") === String(podcastId)) {
        await pause(1800);
        if (loading === "list-error") return route.fulfill({ status: 503, json: { detail: "List test failure" } });
      }
      return route.continue();
    });
    try {
      await page.goto(`${base}/dashboard/episodes/4404`, { waitUntil: "domcontentloaded" });
      await page.locator(".play-button").click();
      await page.waitForFunction(() => { const a = document.querySelector("audio"); return a && a.readyState >= 2 && a.duration > 0 && !a.paused; });
      await page.locator("audio").first().evaluate(a => { a.dataset.layoutTest = "original"; a.currentTime = 100; });
      if (width >= 1024) {
        for (const value of ["transcript", "player"]) {
          await choose(page, value);
          console.log(`next/prev ${width} ${value}`);
          await page.locator('.episode-navigation a').first().click();
          await page.waitForURL("**/episodes/4403");
          await mode(page, labels[value]);
          await page.locator('.episode-navigation a').last().click();
          await page.waitForURL("**/episodes/4404");
          await mode(page, labels[value]);
          row.checks.push(`${value}: previous/next preserve choice`);
          console.log(`home/back ${width} ${value}`);
          await home(page);
          await page.goBack();
          await mode(page, labels[value]);
          await home(page);
          await page.locator(".compact-player-title").click();
          await page.locator('.expanded-player-secondary-controls a').filter({ hasText: "Episode" }).click();
          await mode(page, labels[value]);
          row.checks.push(`${value}: browser Back and Episode return preserve choice`);
          const a = await audioState(page);
          assert.equal(a.marker, "original"); assert.equal(a.paused, false); assert.ok(a.time > 100);
          row.media.push(a);
        }
        await home(page);
        await page.locator(".compact-player-locate").click();
        await mode(page, labels.transcript);
        row.checks.push("Compact Locate overrides saved player mode");
        await choose(page, "player");
        await home(page);
        await page.locator(".compact-player-title").click();
        await page.locator('.expanded-player-secondary-controls button').filter({ hasText: "Transcript" }).click();
        await mode(page, labels.transcript);
        row.checks.push("Expanded Transcript overrides saved player mode");
      } else {
        await page.getByRole("tab", { name: "Transcript", exact: true }).click();
        await home(page);
        await page.locator(".compact-player-locate").click();
        await page.locator(".transcript-variant-page").waitFor();
        assert.equal(await page.locator(".workspace-side-panel").count(), 0);
        row.checks.push("Phone Locate enters normal transcript tab");
      }

      // Seek is a controlled starting position; then observe natural sentence changes.
      await page.locator("audio").first().evaluate(a => { a.currentTime = 120; });
      const follow = page.locator(".transcript-follow-locator");
      if (await follow.isVisible()) await follow.click();
      await pause(1000);
      row.follow = [];
      for (let i = 0; i < 24; i++) {
        await pause(500);
        const sample = await page.evaluate(() => {
          const e = document.querySelector("[data-transcript-id].active");
          if (!e) return null;
          const pane = e.closest(".workspace-pane-scroll");
          return { id: e.getAttribute("data-transcript-id"), y: e.getBoundingClientRect().top, target: (pane?.getBoundingClientRect().top || 0) + 212, time: document.querySelector("audio").currentTime };
        });
        if (sample) row.follow.push(sample);
      }
      assert.ok(new Set(row.follow.map(s => s.id)).size >= 2, "Observe natural sentence transitions");
      assert.ok(row.follow.filter(s => Math.abs(s.y - s.target) <= 2).length >= 8, "Follow settles in reference reading lane");
      await page.screenshot({ path: `${out}/follow-${width}.png` });
      await page.locator(".sentence-transcript").first().dispatchEvent("wheel", { deltaY: 150 });
      await follow.waitFor();
      await page.locator("audio").first().evaluate(a => a.pause());
      await follow.click();
      assert.equal((await audioState(page)).paused, true);
      row.checks.push("Natural follow lane, manual cancellation, paused restore");
      assert.ok(mediaResponses.some(r => [200, 206].includes(r.status) && /audio/.test(r.type) && Number(r.length) > 0));
      row.mediaResponses = mediaResponses;
      if (width >= 1024) {
        await choose(page, "player");
        await page.goto(`${base}/dashboard/episodes/4404`, { waitUntil: "domcontentloaded" });
        await page.reload({ waitUntil: "domcontentloaded" });
        await mode(page, labels.player);
        row.checks.push("Player mode survives reload");
        await page.setViewportSize({ width: 1023, height });
        await mode(page, labels.content);
        assert.equal(await page.locator(".workspace-side-panel").count(), 0);
        await page.setViewportSize({ width, height });
        await mode(page, labels.player);
        row.checks.push("Saved desktop mode stays hidden at 1023 and restores at desktop width");
      }
      for (const scenario of ["success", "list-error", "metadata-error"]) {
        loading = scenario;
        await page.goto(`${base}/dashboard/podcasts/${podcastId}`, { waitUntil: "domcontentloaded" });
        await page.locator('[data-podcast-loading="metadata"]').waitFor();
        assert.equal(await page.getByText("Loading podcast…", { exact: true }).count(), 0);
        if (scenario === "metadata-error") await page.getByRole("alert").filter({ hasText: "Metadata test failure" }).waitFor();
        else {
          await page.locator('[data-podcast-loading="episodes"]').waitFor();
          assert.equal(await page.locator(".empty-state").count(), 0);
          if (scenario === "success") {
            row.loadingRects = await page.locator('[data-podcast-loading="episodes"] > div').evaluateAll(es => es.map(e => ({ width: e.clientWidth, height: e.clientHeight, gap: getComputedStyle(e.parentElement).gap })));
            await page.screenshot({ path: `${out}/loading-${width}.png` });
            await page.locator('[data-podcast-loading="episodes"]').waitFor({ state: "detached" });
            assert.ok(await page.locator(".podcast-detail-list a").count() > 0);
          } else await page.getByRole("alert").filter({ hasText: "List test failure" }).waitFor();
        }
        row.checks.push(`Podcast loading: ${scenario}`);
      }
      loading = "success";
      await page.goto(`${base}/dashboard/podcasts/${podcastId}`, { waitUntil: "domcontentloaded" });
      await page.locator('[data-podcast-loading="metadata"]').waitFor();
      await page.goto(`${base}/dashboard/episodes/4404`);
      await page.locator(".episode-layout").waitFor();
      await pause(2000);
      assert.equal(await page.locator('[data-podcast-loading]').count(), 0);
      row.checks.push("Leaving during load does not leak stale podcast state");
      assert.deepEqual(row.errors, []);
      row.passed = true;
    } catch (e) { row.failure = e.stack; row.passed = false; await page.screenshot({ path: `${out}/failure-${width}.png` }); }
    await context.close();
    writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ width, passed: row.passed, failure: row.failure, checks: row.checks }));
  }
} finally { await browser.close(); }
console.log(out);
if (report.cases.some(c => !c.passed)) process.exitCode = 1;
