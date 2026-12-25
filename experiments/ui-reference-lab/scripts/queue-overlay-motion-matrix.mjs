import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const base = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(base).hostname), "Local only");
const out = join(root, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-queue-overlay-motion`);
mkdirSync(out, { recursive: true });
const source = await (await fetch(`${base}/api/episodes?limit=40`)).json();
const episodes = source.filter(e => e.audio_status === "succeeded").slice(0, 10)
  .map((e, i) => ({ ...e, queued: 1, in_inbox: 1, play_position_seconds: i === 0 ? 31 : 12, last_played_at: "2026-09-14T00:00:00Z" }));
assert.ok(episodes.length >= 4, "Needs real downloaded audio for playback validation");
const browser = await chromium.launch({ channel: "chrome", headless: true });
const results = [];

async function arm(page, selector, event = "click") {
  await page.evaluate(({ selector, event }) => {
    window.__overlayFrames = [];
    const record = () => {
      const start = performance.now();
      const tick = () => {
        const e = document.querySelector(selector);
        const s = e && getComputedStyle(e), r = e?.getBoundingClientRect();
        window.__overlayFrames.push({ ms: performance.now() - start, state: e?.getAttribute("data-state"),
          x: r?.x, y: r?.y, w: r?.width, h: r?.height, opacity: s?.opacity, transform: s?.transform, animation: s?.animation, present: !!e });
        if (performance.now() - start < 650) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    };
    if (event === "keydown") record();
    else document.addEventListener(event, record, { once: true, capture: true });
  }, { selector, event });
}
async function frames(page) { await page.waitForTimeout(680); return page.evaluate(() => window.__overlayFrames); }
function assertMotion(f, axis, direction, duration, label) {
  const visible = f.filter(x => x.present && x.ms < duration - 20);
  assert.ok(visible.length >= 2, `${label}: no animation frames`);
  const distance = visible.at(-1)[axis] - visible[0][axis];
  assert.ok(direction * distance > 20, `${label}: no directional motion (${distance})`);
}
async function media(page) {
  return page.evaluate(() => [...document.querySelectorAll("audio")].map(a => ({ src: a.currentSrc || a.src, paused: a.paused, time: a.currentTime, duration: a.duration, readyState: a.readyState })));
}
async function clickBlank(page) { await page.mouse.click(4, 60); }

try {
  for (const [width, height] of [[320, 720], [390, 844], [768, 900], [1024, 900], [1440, 900]]) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 1024, isMobile: width < 640, deviceScaleFactor: 1 });
    await context.addInitScript(() => localStorage.setItem("shengzhi-locale", "en"));
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const writes = [], errors = [], audioResponses = [];
    let ids = episodes.map(e => e.id), failWrite = false;
    page.on("pageerror", e => errors.push(e.message));
    page.on("response", async r => {
      if (r.url().includes("/audio")) audioResponses.push({ status: r.status(), type: r.headers()["content-type"], length: r.headers()["content-length"] });
    });
    await page.route("**/api/**", async route => {
      const req = route.request(), u = new URL(req.url());
      if (u.pathname === "/api/episodes" && req.method() === "GET") {
        const state = u.searchParams.get("state");
        return route.fulfill({ json: state === "history" ? [episodes[0]] : state === "queued" ? ids.map(id => episodes.find(e => e.id === id)) : episodes });
      }
      if (/\/audio$/.test(u.pathname) && req.method() === "GET") return route.continue();
      if (/\/state$/.test(u.pathname) && req.method() === "PUT") {
        const id = Number(u.pathname.split("/")[3]), body = req.postDataJSON();
        writes.push({ id, body });
        if (failWrite) { failWrite = false; return route.fulfill({ status: 500, json: { detail: "fixture queue failure" } }); }
        if (body.queued === false) ids = ids.filter(x => x !== id);
        if (body.queued === true) ids = body.queue_action === "next" ? [id, ...ids.filter(x => x !== id)] : [...ids.filter(x => x !== id), id];
        return route.fulfill({ json: {} });
      }
      if (req.method() !== "GET") throw new Error(`Unexpected mutation ${req.method()} ${u.pathname}`);
      return route.fulfill({ json: [] });
    });
    try {
      await page.goto(`${base}/dashboard/episodes?view=updates`);
      const trigger = page.getByRole("button", { name: "Show queue", exact: true });
      await trigger.waitFor();
      await page.waitForFunction(() => [...document.querySelectorAll("audio")].some(a => a.currentSrc && a.readyState === 4));
      const beforeMedia = await media(page);
      await arm(page, ".queue-drawer"); await trigger.click();
      const enter = await frames(page); assertMotion(enter, "y", -1, 500, "queue enter");
      assert.match(enter.find(f => f.present).animation, /0\.5s.*0\.32, 0\.72/);
      const queue = page.locator(".queue-drawer"), row = page.locator(".queue-episode-button").nth(2);
      await row.scrollIntoViewIfNeeded();
      const scrollTop = await page.locator(".queue-drawer-scroll").evaluate(e => e.scrollTop);
      const beforeWrites = writes.length;
      await arm(page, '[data-control-variant="queue"] .library-episode-control-dialog');
      await row.click(); const childEnter = await frames(page);
      const dialog = page.locator('[data-control-variant="queue"]');
      await dialog.waitFor();
      const geometry = await dialog.evaluate(e => {
        const r = x => x.getBoundingClientRect().toJSON();
        return { layer: r(e), dialog: r(e.querySelector('[role="dialog"]')), panel: r(e.querySelector('.library-episode-control-panel')), buttons: [...e.querySelectorAll("button")].map(b => ({ label: b.textContent, rect: r(b), font: getComputedStyle(b).fontSize, bg: getComputedStyle(b).backgroundColor })), vw: visualViewport.width, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      });
      assert.equal(geometry.overflow, 0); assert.equal(geometry.layer.width, width); assert.equal(geometry.layer.height, height);
      assert.equal(geometry.panel.width, width < 1024 ? Math.min(width, 576) : 512);
      assert.equal(geometry.panel.height, 326);
      assert.deepEqual(geometry.buttons.map(b => b.label), ["Play Now", "Play Next", "Move to End", "Remove from Queue", "Close"]);
      assert.ok(geometry.buttons.every(b => b.rect.height === 40));
      assert.equal(writes.length, beforeWrites, "Opening item played or mutated queue");
      assert.deepEqual(await media(page), beforeMedia, "Opening item changed media");
      await page.screenshot({ path: join(out, `${width}-item.png`) });
      for (const method of ["close", "blank", "escape"]) {
        if (method !== "close") { await row.click(); await page.waitForTimeout(550); }
        await arm(page, '[data-control-variant="queue"] .library-episode-control-dialog', method === "escape" ? "keydown" : "click");
        if (method === "close") await dialog.getByRole("button", { name: "Close", exact: true }).click();
        else if (method === "blank") await clickBlank(page); else await page.keyboard.press("Escape");
        const childExit = await frames(page);
        if (width < 1024) assertMotion(childExit, "y", 1, 500, `${method} child exit`);
        else assert.ok(childExit.some(f => f.present && Number(f.opacity) < .95), `${method}: No desktop fade out`);
        await dialog.waitFor({ state: "detached" });
        assert.equal(await queue.getAttribute("data-state"), "open");
        assert.equal(await page.locator(".queue-drawer-scroll").evaluate(e => e.scrollTop), scrollTop);
        assert.equal(await row.evaluate(e => e === document.activeElement), true, `${method}: Focus did not return to original row`);
        assert.equal(writes.length, beforeWrites, "Dismissal mutated queue");
      }
      await row.click(); await page.waitForTimeout(550);
      await page.keyboard.press("Escape"); await page.waitForTimeout(50); await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await queue.getAttribute("data-state"), "open", "Repeated Escape leaked through child exit");
      await row.click(); await page.waitForTimeout(550); failWrite = true;
      await dialog.getByRole("button", { name: "Move to End", exact: true }).click();
      await dialog.getByText("Could not update the queue. Try again.").waitFor();
      assert.equal(await dialog.getAttribute("data-state"), "open", "Failure dismissed menu");
      await dialog.getByRole("button", { name: "Move to End", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      const selectedId = episodes[3].id;
      assert.equal(ids.at(-1), selectedId, "Move to End did not persist");
      const movedRow = page.locator(`[data-queue-episode="${selectedId}"] .queue-episode-button`);
      await movedRow.click(); await page.waitForTimeout(550);
      await dialog.getByRole("button", { name: "Play Next", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      assert.equal(ids[1], selectedId, "Play Next did not follow current");
      await movedRow.click(); await page.waitForTimeout(550);
      await dialog.getByRole("button", { name: "Remove from Queue", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      assert.ok(!ids.includes(selectedId)); assert.equal(await movedRow.count(), 0);
      assert.equal(await queue.getAttribute("data-state"), "open");
      const playbackId = episodes[1].id;
      await page.locator(`[data-queue-episode="${playbackId}"] .queue-episode-button`).click();
      await page.waitForTimeout(550); await dialog.getByRole("button", { name: "Play Now", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      await page.waitForFunction(id => [...document.querySelectorAll("audio")].some(a => a.currentSrc.includes(`/episodes/${id}/audio`) && !a.paused && a.readyState >= 1 && Number.isFinite(a.duration) && a.duration > 0), playbackId);
      const playing = await media(page);
      assert.ok(audioResponses.some(r => r.status >= 200 && r.status < 300 && /audio\//.test(r.type) && Number(r.length) > 0));
      await queue.waitFor({ state: "detached" });
      assert.ok(await trigger.evaluate(e => e === document.activeElement));
      await trigger.click(); await page.waitForTimeout(550);
      const removedCurrent = ids[0];
      await page.locator(".queue-now-card").click(); await page.waitForTimeout(550);
      await dialog.getByRole("button", { name: "Remove from Queue", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      assert.ok(!ids.includes(removedCurrent), "Current removal was reinserted");
      await page.waitForFunction(id => [...document.querySelectorAll("audio")].some(a => a.currentSrc.includes(`/episodes/${id}/audio`) && a.paused && a.readyState >= 1), ids[0]);
      assert.equal(await queue.getAttribute("data-state"), "open");
      await arm(page, ".queue-drawer"); await page.getByRole("button", { name: "Close play queue", exact: true }).click();
      const exit = await frames(page); assertMotion(exit, "y", 1, 500, "queue exit");
      await queue.waitFor({ state: "detached" });
      assert.ok(await trigger.evaluate(e => e === document.activeElement));
      if (width < 1024) {
        const sections = page.getByRole("button", { name: "Open episode sections", exact: true });
        for (const method of ["close", "x", "blank", "escape"]) {
          await sections.click(); await page.waitForTimeout(550);
          const sheet = page.locator(".library-episode-help-dialog.is-drawer");
          await arm(page, ".library-episode-help-dialog.is-drawer", method === "escape" ? "keydown" : "click");
          if (method === "close") await sheet.getByRole("button", { name: "Close", exact: true }).click();
          else if (method === "x") await sheet.getByRole("button", { name: "Close episode sections", exact: true }).click();
          else if (method === "blank") await clickBlank(page); else await page.keyboard.press("Escape");
          const f = await frames(page); assertMotion(f, "x", 1, 300, `library ${method}`);
          await sheet.waitFor({ state: "detached" });
        }
      }
      if (width < 640) {
        const scroll = await page.evaluate(() => {
          const target = document.querySelector(".library-scrollarea");
          target.scrollTop = 0;
          return { before: target.scrollTop, style: getComputedStyle(target).scrollbarWidth };
        });
        await page.mouse.move(width / 2, height / 2);
        await page.mouse.wheel(0, 500);
        await page.waitForTimeout(400);
        assert.equal(scroll.style, "none"); assert.ok(await page.locator(".library-scrollarea").evaluate(e => e.scrollTop > 0), "Hidden scrollbar disabled scrolling");
      }
      await page.emulateMedia({ reducedMotion: "reduce" });
      await trigger.click(); await page.waitForTimeout(60);
      assert.equal(await queue.evaluate(e => getComputedStyle(e).animationName), "none");
      await page.keyboard.press("Escape"); await queue.waitFor({ state: "detached" });
      assert.deepEqual(errors, []);
      results.push({ width, passed: true, geometry, playing, audioResponses, mutationCount: writes.length, enter, exit, childEnter });
    } catch (error) {
      writeFileSync(join(out, `${width}-failure-frames.json`), JSON.stringify(await page.evaluate(() => window.__overlayFrames), null, 2));
      await page.screenshot({ path: join(out, `${width}-failure.png`) });
      results.push({ width, passed: false, error: String(error), errors });
    } finally { await context.close(); }
    console.log(JSON.stringify({ width, passed: results.at(-1).passed, error: results.at(-1).error }));
  }
} finally { await browser.close(); }
writeFileSync(join(out, "report.json"), JSON.stringify(results, null, 2));
console.log(JSON.stringify({ out, passed: results.filter(r => r.passed).length, total: results.length }));
if (results.some(r => !r.passed)) process.exitCode = 1;
