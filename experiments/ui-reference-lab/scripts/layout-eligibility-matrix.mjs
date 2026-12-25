import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";

const base = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
assert.ok(["localhost", "127.0.0.1"].includes(new URL(base).hostname));
const out = resolve(import.meta.dirname, "../artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-layout-eligibility`);
mkdirSync(out, { recursive: true });
const details = new Map(await Promise.all([4403, 4404].map(async id => [id, await fetch(`${base}/api/episodes/${id}?include_related=false`).then(r => r.json())])));
const report = { scope: "Local read-only episodes; isolated eligibility and chat-history fixtures; no paid requests or persisted writes", cases: [] };
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const pause = ms => new Promise(r => setTimeout(r, ms));
const labels = { transcript: "Transcript split view", player: "Player split view", content: "Single column" };
async function choose(page, mode) {
  await page.getByRole("button", { name: labels[mode], exact: true }).click();
  await page.waitForFunction(label => document.querySelector(`button[aria-label="${label}"]`)?.getAttribute("aria-pressed") === "true", labels[mode]);
}
async function trace(page) {
  await page.evaluate(() => {
    window.__layoutTrace = []; window.__traceRunning = true;
    const sample = () => {
      const root = document.querySelector(".episode-layout"), main = root?.querySelector(".episode-workspace");
      if (main && getComputedStyle(root).visibility !== "hidden") window.__layoutTrace.push({ path: location.pathname, width: main.getBoundingClientRect().width, loading: main.classList.contains("episode-workspace-loading"), mode: root.classList.contains("mode-player") ? "player" : root.classList.contains("is-split") ? "transcript" : "content", panels: root.querySelectorAll(".workspace-side-panel").length });
      if (window.__traceRunning) requestAnimationFrame(sample);
    }; sample();
  });
}
async function finishTrace(page) {
  return page.evaluate(() => { window.__traceRunning = false; return window.__layoutTrace; });
}

try {
  for (const width of (process.env.WIDTHS || "320,390,768,1024,1440").split(",").map(Number)) {
    const height = width === 320 ? 720 : width === 390 ? 844 : 900;
    const context = await browser.newContext({ viewport: { width, height }, isMobile: width < 1024, hasTouch: width < 1024, reducedMotion: process.env.REDUCED_MOTION ? "reduce" : "no-preference" });
    await context.addInitScript(() => localStorage.setItem("shengzhi-locale", "en"));
    const page = await context.newPage(); page.setDefaultTimeout(15000);
    const row = { width, checks: [], errors: [], traces: [], mediaResponses: [] }; report.cases.push(row);
    page.on("pageerror", e => row.errors.push(e.message));
    page.on("response", r => { if (/\/audio(?:\?|$)/.test(r.url())) row.mediaResponses.push({ status: r.status(), type: r.headers()["content-type"], length: r.headers()["content-length"] }); });
    let scenario = "processed";
    await page.route("**/api/**", async route => {
      const request = route.request(), url = new URL(request.url()), path = url.pathname;
      if (path.endsWith("/chat-history")) {
        const id = Number(path.split("/")[3]);
        const result = { question: "Isolated citation test", answer: "Timestamp regression source.[1]", citations: [{ episode_id: id, episode_title: "Local fixture", podcast_title: "Local fixture", start_seconds: 213, text: "Citation fixture", source_layer: "corrected" }], mode: "fixture" };
        return route.fulfill({ json: { episode_id: id, revision: 0, messages: [{ id: "u", role: "user", content: result.question }, { id: "a", role: "assistant", content: result.answer, result }] } });
      }
      if (!['GET', 'HEAD'].includes(request.method())) {
        if (/\/episodes\/\d+\/state$/.test(path)) return route.fulfill({ json: { ...details.get(4404).state, ...request.postDataJSON() } });
        row.errors.push(`Blocked unexpected ${request.method()} ${path}`);
        return route.fulfill({ status: 403, json: { detail: "Isolated regression blocks mutations" } });
      }
      if (path === "/api/episodes" && ["history", "queued"].includes(url.searchParams.get("state"))) return route.fulfill({ json: [] });
      if (/\/(related|translations)$/.test(path)) return route.fulfill({ json: [] });
      const match = path.match(/^\/api\/episodes\/(4403|4404)$/);
      if (match) {
        const id = Number(match[1]), captured = scenario;
        await pause(800);
        if (id === 4403 && captured === "error") return route.fulfill({ status: 503, json: { detail: "Isolated detail failure" } });
        const detail = structuredClone(details.get(id));
        if (id === 4403 && captured === "unprocessed") {
          detail.quality.workspace_ready = false; detail.quality.has_corrected = false;
          detail.sentences = []; detail.ai.knowledge = null;
        }
        return route.fulfill({ json: detail });
      }
      return route.continue();
    });
    try {
      await page.goto(`${base}/dashboard/episodes/4404?layout=transcript`, { waitUntil: "domcontentloaded" });
      await page.locator(".play-button").waitFor();
      await page.locator(".play-button").click();
      await page.waitForFunction(() => { const audio = document.querySelector("audio"); return audio && audio.readyState >= 2 && Number.isFinite(audio.duration) && audio.duration > 0 && !audio.paused; });
      row.media = await page.locator("audio").first().evaluate(a => { a.dataset.eligibilityTest = "same-owner"; return { duration: a.duration, ready: a.readyState, src: a.currentSrc }; });
      assert.ok(row.mediaResponses.some(r => [200, 206].includes(r.status) && /audio/.test(r.type) && Number(r.length) > 0));
      if (process.env.REDUCED_MOTION) assert.equal(await page.locator(".episode-workspace").evaluate(e => getComputedStyle(e).animationName), "none");
      if (width >= 1024) {
        for (const mode of ["transcript", "player"]) {
          await choose(page, mode);
          const expectedWidth = await page.locator(".episode-workspace").evaluate(e => e.getBoundingClientRect().width);
          for (const targetState of ["processed", "unprocessed"]) {
            scenario = targetState;
            await trace(page);
            const refreshed = page.waitForResponse(response => /\/api\/episodes\/4403\?/.test(response.url()));
            await page.locator(".episode-navigation a").first().click();
            await page.waitForURL("**/episodes/4403");
            await refreshed;
            await page.locator(".episode-workspace-loading").waitFor({ state: "detached" });
            await page.locator(".play-button").waitFor();
            const frames = await finishTrace(page); row.traces.push({ mode, targetState, frames });
            const target = frames.filter(f => f.path.endsWith("/4403"));
            assert.ok(target.length > 0, "Sample cold loading or the bounded recent display snapshot");
            assert.ok(target.filter(f => f.loading).every(f => f.mode === mode && Math.abs(f.width - expectedWidth) <= 1), "Loading must preserve column geometry");
            if (targetState === "processed") {
              assert.ok(target.every(f => f.mode === mode && Math.abs(f.width - expectedWidth) <= 1));
              await page.locator(".workspace-side-panel").waitFor();
            } else {
              assert.equal(await page.locator(".workspace-side-panel").count(), 0);
              assert.equal(await page.locator(".episode-layout.is-split").count(), 0);
              assert.equal(await page.locator(".workspace-view-controls").count(), 0);
              assert.ok(await page.locator(".episode-workspace").evaluate(e => e.getBoundingClientRect().width) > expectedWidth);
              assert.equal(await page.evaluate(() => localStorage.getItem("pnlab-workspace-layout")), mode);
              await page.locator(".global-player").waitFor({ state: "visible" });
            }
            await page.locator(".episode-navigation a").last().click();
            await page.waitForURL("**/episodes/4404");
            await page.locator(".workspace-side-panel").waitFor();
            await page.waitForFunction(label => document.querySelector(`button[aria-label="${label}"]`)?.getAttribute("aria-pressed") === "true", labels[mode]);
            row.checks.push(`${mode}: loading geometry, ${targetState}, restored preference`);
          }
          await page.locator('a[href="/dashboard/home"]:visible').first().click();
          await page.waitForURL("**/dashboard/home");
          await trace(page); await page.goBack();
          await page.locator(".workspace-side-panel").waitFor();
          const backFrames = await finishTrace(page); row.traces.push({ mode, back: true, frames: backFrames });
          assert.ok(backFrames.filter(f => f.path.endsWith("/4404")).every(f => f.mode === mode));
          row.checks.push(`${mode}: external page/browser Back has no single-column flash`);
        }
        scenario = "error";
        await page.locator(".episode-navigation a").first().click();
        await page.getByText("Isolated detail failure", { exact: true }).first().waitFor();
        // A fresh failure has no pane; a failed revalidation keeps the already
        // rendered content with a visible error and evicts its display cache.
        if (await page.locator(".episode-workspace-loading").count()) assert.equal(await page.locator(".workspace-side-panel").count(), 0);
        await page.goBack(); await page.locator(".workspace-side-panel").waitFor();
        scenario = "processed";
        row.checks.push("Failed detail does not expose an empty pane; Back recovers");
        scenario = "unprocessed";
        await page.locator(".episode-navigation a").first().click();
        await page.waitForURL("**/episodes/4403");
        await page.locator(".episode-workspace-loading").waitFor();
        await page.goBack();
        await page.locator(".workspace-side-panel").waitFor();
        await pause(900);
        assert.ok(page.url().includes("/4404"));
        assert.equal(await page.locator(".workspace-side-panel").count(), 1);
        scenario = "processed";
        row.checks.push("Leaving during a pending unprocessed request cannot downgrade the returned episode");
        const media = await page.locator("audio").first().evaluate(a => ({ marker: a.dataset.eligibilityTest, paused: a.paused, time: a.currentTime }));
        assert.equal(media.marker, "same-owner"); assert.equal(media.paused, false); assert.ok(media.time > 0);
        row.checks.push("Decoded audio persists across split/unprocessed/failed navigation; compact player is restored");
        await choose(page, "content");
      } else {
        assert.equal(await page.locator(".workspace-side-panel").count(), 0, "Explicit desktop URL must not open mobile pane");
      }
      await page.locator("audio").first().evaluate(a => a.pause());
      await page.locator(".episode-ask-fab").click();
      await page.locator(".episode-chat-citation").first().click();
      await page.locator(".transcript-visual-block.located").waitFor();
      if (width < 1024) {
        await page.locator(".episode-chat-panel").waitFor({ state: "detached" });
        await page.locator(".transcript-variant-page").waitFor();
        await page.locator(".workspace-side-panel").waitFor({ state: "detached" });
        assert.equal(await page.evaluate(() => document.body.style.overflow), "");
        const rect = await page.locator(".transcript-visual-block.located").first().evaluate(block => block.querySelector(`[data-transcript-id="${block.dataset.locatedSentenceId}"]`).getBoundingClientRect().toJSON());
        assert.ok(rect.y > 40 && rect.y < height - 110, `Located sentence must be visible: ${rect.y}`);
      } else {
        await page.locator(".transcript-variant-panel").waitFor();
        await page.locator(".episode-chat-panel").getByRole("button", { name: "Close episode chat", exact: true }).click();
      }
      assert.ok(await page.locator("audio").evaluateAll(nodes => nodes.every(a => a.paused)), "Locate must not start audio");
      row.checks.push("Chat citation chooses responsive transcript, keeps highlight and does not start playback");
      row.paragraphs = await page.locator(".transcript-visual-block").evaluateAll(nodes => nodes.map(e => ({ count: e.querySelectorAll("[data-transcript-id]").length, textLength: e.querySelector(".transcript-turn-text")?.textContent.length })));
      await page.screenshot({ path: `${out}/citation-${width}.png` });
      if (width === 1024) {
        await page.setViewportSize({ width: 1023, height });
        assert.equal(await page.locator(".workspace-side-panel").count(), 0);
        await page.setViewportSize({ width, height });
        await page.locator(".workspace-side-panel").waitFor();
        row.checks.push("1023/1024 live resize enforces eligibility");
      }
      assert.deepEqual(row.errors, []);
      row.passed = true;
    } catch (error) {
      row.failure = error.stack; await page.screenshot({ path: `${out}/failure-${width}.png` });
    } finally { await context.close(); writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 2)); }
    console.log(width, row.passed ? "PASS" : row.failure);
  }
} finally { await browser.close(); }
console.log(out);
if (report.cases.some(row => !row.passed)) process.exitCode = 1;
