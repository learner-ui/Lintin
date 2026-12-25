import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { createNextServer } from "../../../web/tests/support/next-server.mjs";
import { createHomeRouteCssFixture, createHomeRouteCssAudit, installHomeRouteCssFixtureRoutes } from "./home-route-css-fixture.mjs";

const out = new URL("../artifacts/20260918-home-loading-alignment/", import.meta.url);
mkdirSync(out, { recursive: true });
const server = createNextServer({ projectRoot: new URL("../../../web/", import.meta.url), port: 3431 });
const base = "http://127.0.0.1:3431";
const browser = await chromium.launch({ headless: true, channel: "chrome" });
const results = [];
await server.start();
try {
  for (const width of process.env.UI_LAB_VIEWPORT ? [Number(process.env.UI_LAB_VIEWPORT)] : [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 768, hasTouch: width < 768 });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.setDefaultNavigationTimeout(15_000);
    console.log(`${width}: start`);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const fixture = createHomeRouteCssFixture(), audit = createHomeRouteCssAudit();
    await installHomeRouteCssFixtureRoutes(page, fixture, audit, base);
    let failure = "", delay = 1100;
    await page.route("**/api/**", async route => {
      const url = new URL(route.request().url());
      if (route.request().method() !== "GET") return route.fallback();
      if (url.pathname.startsWith("/api/discovery/") || url.pathname === "/api/podcasts" || url.pathname === "/api/episodes" && url.searchParams.get("limit") === "300") {
        await new Promise(resolve => setTimeout(resolve, delay));
        if (failure === url.pathname) return route.fulfill({ status: 503, contentType: "application/json", body: '{"detail":"Fixture unavailable"}' });
        if (url.pathname === "/api/discovery/collections") return route.fulfill({ contentType: "application/json", body: JSON.stringify(fixture.collections) });
      }
      return route.fallback();
    });
    await page.addInitScript(() => {
      window.__loadingFrames = [];
      let until = Date.now() + 120_000;
      function sample() {
        if (Date.now() > until) return;
        const root = document.querySelector(".podwise-home-page,.discovery-page,.editorial-collections-page,.editorial-collection-detail,.podcasts-library-page");
        if (root) {
          const style = getComputedStyle(root);
          const item = { path: location.pathname, pending: [...root.querySelectorAll("[data-discovery-loading],[data-library-loading]")].map(e => e.getAttribute("data-discovery-loading") || e.getAttribute("data-library-loading")), transform: style.transform, opacity: Number(style.opacity), animation: style.animationDuration };
          const last = window.__loadingFrames.at(-1);
          if (JSON.stringify(last) !== JSON.stringify(item)) window.__loadingFrames.push(item);
        }
        requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    });
    const geometry = async selector => page.locator(selector).evaluateAll(elements => elements.map(e => {
      const r = e.getBoundingClientRect(), s = getComputedStyle(e);
      return { x: r.x, y: r.y, width: r.width, height: r.height, background: s.backgroundColor, radius: s.borderRadius, animation: s.animationDuration };
    }));
    const clearFrames = () => page.evaluate(() => { window.__loadingFrames = []; });
    const warm = async path => {
      const frames = await page.evaluate(() => window.__loadingFrames.filter(f => f.path === location.pathname));
      assert(frames.length, `No warm frames: ${path}`);
      assert(frames.every(frame => !frame.pending.length), `Warm skeleton flash: ${path}`);
    };
    await page.goto(base + "/dashboard/home");
    await page.locator('[data-discovery-loading="home"]').waitFor();
    assert.equal(await page.locator(".podwise-home-empty-row").count(), 0, "Pending Home must not claim empty data");
    await page.locator(".podwise-home-collection-card").first().waitFor();
    const measurements = {};
    for (const [path, ready, pending, expectedHeight] of [
      ["/dashboard/collections", ".editorial-collection-card", '[data-discovery-loading="collections"] > div', width < 1024 ? 144 : 160],
      ["/dashboard/trending/episodes", ".discovery-episode-card", '[data-discovery-loading="panel"]', 92],
      ["/dashboard/trending/podcasts", ".discovery-podcast-card", '[data-discovery-loading="panel"]', 92],
      ["/dashboard/trending/latest", ".discovery-episode-card", '[data-discovery-loading="panel"]', 92],
      ["/dashboard/podcasts", ".library-podcast-row", '[data-library-loading="podcasts"] > div', width < 640 ? 120 : 112],
    ]) {
      console.log(`${width}: ${path}`);
      await page.locator(`.podwise-home-page header a[href="${path}"]`).click();
      await page.locator(pending).first().waitFor();
      await page.waitForTimeout(250);
      measurements[path] = await geometry(pending);
      for (const box of measurements[path]) {
        assert(Math.abs(box.height - expectedHeight) < 1, `${path}: height ${box.height}`);
        assert.equal(box.radius, "6px"); assert.equal(box.animation, "2s");
        assert.equal(box.background, "rgb(245, 241, 234)");
      }
      if (path === "/dashboard/collections") assert.equal(measurements[path].length, 4);
      if (path.startsWith("/dashboard/trending/")) assert.equal(measurements[path][0].y, width < 640 ? 92 : 108);
      await page.locator(ready).first().waitFor();
      if (path === "/dashboard/collections") {
        await page.locator(ready).first().click();
        await page.locator('[data-discovery-loading="panel"]').waitFor();
        await page.waitForTimeout(250);
        measurements.detail = await geometry('[data-discovery-loading="panel"]');
        assert.equal(measurements.detail[0].height, 76);
        assert.equal(measurements.detail[0].y, width < 640 ? 48 : 64);
        assert.equal(measurements.detail[0].x, width < 640 ? 16 : width < 1024 ? 24 : 200);
        await page.locator(".editorial-collection-hero").waitFor();
        await clearFrames(); await page.goBack(); await page.locator(ready).first().waitFor();
        await page.waitForTimeout(350); await warm(path);
      }
      await clearFrames(); await page.goBack();
      await page.locator(".podwise-home-collection-card").first().waitFor();
      await page.waitForTimeout(350); await warm("Home");
      await clearFrames(); await page.locator(`.podwise-home-page header a[href="${path}"]`).click();
      await page.locator(ready).first().waitFor(); await page.waitForTimeout(350); await warm(path);
      if (path === "/dashboard/trending/episodes") {
        failure = "/api/discovery/episodes";
        await page.waitForTimeout(1200);
        assert(await page.locator(ready).count() > 0, "Background failure must retain cards");
        await page.locator('.discovery-error[role="alert"]').waitFor();
        failure = ""; await page.locator('.discovery-error button').click();
        await page.locator('.discovery-error').waitFor({ state: "detached" });
      }
      await page.goBack(); await page.locator(".podwise-home-collection-card").first().waitFor();
    }
    // Returning Home after a failed background refresh must preserve public rails.
    failure = "/api/discovery/home";
    await page.locator('.podwise-home-page header a[href="/dashboard/collections"]').click();
    await page.locator(".editorial-collection-card").first().waitFor();
    await page.goBack(); await page.locator(".podwise-home-collection-card").first().waitFor();
    await page.locator(".podwise-home-message").waitFor();
    assert(await page.locator(".podwise-home-collection-card").count() > 0);
    failure = ""; await page.locator(".podwise-home-retry").click(); await page.locator(".podwise-home-message").waitFor({ state: "detached" });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await clearFrames(); await page.locator('.podwise-home-page header a[href="/dashboard/collections"]').click();
    await page.locator(".editorial-collection-card").first().waitFor();
    assert.equal(await page.locator(".editorial-collections-page").evaluate(e => getComputedStyle(e).animationName), "none");
    const bounds = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth, visual: visualViewport.width }));
    assert(bounds.scroll <= bounds.client + 1, "Horizontal overflow");
    await page.goBack(); await page.locator(".podwise-home-collection-card").first().waitFor();
    await page.locator('.podwise-home-page header a[href="/dashboard/episodes"]').click();
    await page.getByText("正在读取资料库…", { exact: true }).waitFor();
    await page.locator(".episodes-library-page .podwise-library-list").waitFor();
    await page.goBack(); await page.locator(".podwise-home-collection-card").first().waitFor();
    await page.locator('.podwise-home-page header a[href="/dashboard/episodes"]').click();
    await page.locator(".episodes-library-page .podwise-library-list").waitFor();
    assert.equal(await page.getByText("正在读取资料库…", { exact: true }).count(), 0, "Warm Library must retain its loaded partition");
    // A cold failure must become an explicit error; retry must recover without reload.
    failure = "/api/discovery/episodes";
    await page.goto(base + "/dashboard/trending/episodes?category=cold-failure");
    await page.locator('[data-discovery-loading="panel"]').waitFor();
    await page.locator(".discovery-error").waitFor();
    assert.equal(await page.locator(".discovery-episode-card").count(), 0);
    failure = ""; await page.locator(".discovery-error button").click();
    await page.locator(".discovery-episode-card").first().waitFor();
    // Query changes reuse the route instance but must not reuse another category's data.
    await page.evaluate(() => history.pushState(null, "", "/dashboard/trending/episodes?category=slow"));
    await page.locator('[data-discovery-loading="panel"]').waitFor();
    assert.equal(await page.locator(".discovery-episode-card").count(), 0);
    await page.evaluate(() => history.pushState(null, "", "/dashboard/trending/episodes?category=cold-failure"));
    await page.locator(".discovery-episode-card").first().waitFor();
    await page.waitForTimeout(1300);
    assert.equal(await page.locator('[data-discovery-loading="panel"]').count(), 0);
    assert.equal(errors.length, 0, errors.join("\n"));
    assert.equal(audit.mutations.length, 0); assert.equal(audit.forbiddenRequests.length, 0);
    const frames = await page.evaluate(() => window.__loadingFrames);
    await page.screenshot({ path: new URL(`local-${width}.png`, out).pathname });
    results.push({ width, pass: true, measurements, bounds, errors, frames });
    writeFileSync(new URL(process.env.UI_LAB_VIEWPORT ? `local-boundaries-${width}.json` : "local-matrix.json", out), JSON.stringify(results, null, 2));
    console.log(`${width}: passed cold/warm routes, failure retention, retry, reduced motion and bounds`);
    await context.close();
  }
} finally { await browser.close(); server.stop(); }
