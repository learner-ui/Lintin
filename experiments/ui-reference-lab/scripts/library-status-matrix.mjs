#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";

const base = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
if (!["localhost", "127.0.0.1"].includes(new URL(base).hostname)) throw new Error("Local fixture test only");
const out = resolve("experiments/ui-reference-lab/artifacts", `${Date.now()}-library-status-matrix`);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: "chrome" });
const results = [];
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < .6, `${actual} != ${expected}`);
try {
  for (const width of [320, 390, 639, 640, 768, 1024, 1440]) for (const theme of ["light", "dark"]) {
    const context = await browser.newContext({ viewport: { width, height: width < 640 ? 844 : 900 }, isMobile: width < 640, hasTouch: width < 640, deviceScaleFactor: 1, colorScheme: theme });
    const page = await context.newPage();
    const errors = [], writes = [], unexpected = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript(() => { localStorage.setItem("shengzhi-locale", "en"); });
    const common = { podcast_id: 1, podcast_title: "Status test podcast", duration_seconds: 100, published_at: "2026-09-11T00:00:00Z", description: "A deterministic local status fixture. ".repeat(20), transcript_status: "succeeded", workspace_ready: true, audio_status: "missing" };
    const episodes = [
      { ...common, id: 99001, title: "Read and partially listened", is_read: 1, completed: 1, queued: 1, play_position_seconds: 25 },
      { ...common, id: 99002, title: "Listened but unread", completed: 0, play_position_seconds: 100 },
      { ...common, id: 99003, title: "Read but never played", is_read: 1, completed: 0, play_position_seconds: 0 },
      { ...common, id: 99004, title: "Unprocessed and untouched", completed: 0, play_position_seconds: 0, transcript_status: "missing", workspace_ready: false },
    ];
    await page.route("**/api/**", async route => {
      const url = new URL(route.request().url()), method = route.request().method();
      if (url.pathname === "/api/episodes" && method === "GET") {
        const state = url.searchParams.get("state");
        return route.fulfill({ json: state === "queued" ? episodes.filter(e => e.queued) : state === "history" ? [] : episodes });
      }
      const match = url.pathname.match(/^\/api\/episodes\/(9900[1-4])\/state$/);
      if (match && method === "PUT") {
        const payload = route.request().postDataJSON();
        writes.push(payload);
        Object.assign(episodes.find(e => e.id === Number(match[1])), payload);
        return route.fulfill({ json: { ok: true } });
      }
      if (["/api/lists", "/api/clips"].includes(url.pathname) && method === "GET") return route.fulfill({ json: [] });
      unexpected.push(`${method} ${url.pathname}`);
      return route.fulfill({ status: 409, json: { detail: "Unexpected request blocked by fixture" } });
    });
    try {
      await page.goto(`${base}/dashboard/episodes?view=updates`);
      await page.locator('[data-episode-status="queued"]').waitFor();
      const rows = page.locator(".library-episode-row");
      assert.equal(await rows.count(), 4);
      assert.equal(await rows.nth(0).locator('[data-episode-status="read"]').count(), 1);
      assert.equal(await rows.nth(0).locator('[data-episode-status="listening"]').count(), 1);
      assert.equal(await rows.nth(1).locator('[data-episode-status="listened"]').count(), 1);
      assert.equal(await rows.nth(1).locator('[data-episode-status="read"]').count(), 0);
      assert.equal(await rows.nth(2).locator('[data-episode-status="listened"], [data-episode-status="listening"]').count(), 0);
      assert.equal(await rows.nth(3).locator('[data-episode-status]').count(), 0);
      assert.doesNotMatch(await rows.nth(3).innerText(), /Process|Ready/);
      const metrics = await rows.first().evaluate(row => {
        const measure = el => { const r=el.getBoundingClientRect(),s=getComputedStyle(el); return { x:r.x,y:r.y,w:r.width,h:r.height,color:s.color,bg:s.backgroundColor,font:s.font,position:s.position }; };
        const badge = name => row.querySelector(`[data-episode-status="${name}"]`);
        return { viewport: [innerWidth, visualViewport.width, document.documentElement.scrollWidth], read: measure(badge("read")), label: measure(badge("read").querySelector("span")), icon: measure(badge("read").querySelector("svg")), queued: measure(badge("queued")), listening: measure(badge("listening")), ready: measure(badge("ready")), readyIcon: measure(badge("ready").querySelector("svg")), cover: measure(row.querySelector(".library-row-placeholder")), track: measure(badge("listening").lastElementChild), fill: measure(badge("listening").lastElementChild.firstElementChild) };
      });
      assert.deepEqual(metrics.viewport, [width,width,width]);
      near(metrics.read.h,16); near(metrics.icon.w,12); near(metrics.icon.h,12);
      if (width < 640) { near(metrics.cover.x,16); near(metrics.cover.y,252); }
      near(metrics.read.w, width < 640 ? 24 : 54.59375);
      near(metrics.queued.w, width < 640 ? 24 : 75.1640625);
      assert.equal(metrics.label.position, width < 640 ? "absolute" : "static");
      near(metrics.listening.w, width < 640 ? 48 : 56); near(metrics.listening.h,16);
      near(metrics.listening.y - metrics.cover.y - metrics.cover.h,8);
      near(metrics.track.w,width < 640 ? 20 : 28); near(metrics.track.h,4); near(metrics.fill.w,metrics.track.w*.25);
      near(metrics.readyIcon.w,width < 640 ? 12 : 16); near(metrics.ready.h,width < 640 ? 16 : 20);
      // Next's CSS optimizer serializes OKLCH as Lab. Compare rendered sRGB,
      // not equivalent CSS strings (the expected colors are the reference measurements).
      const colors = await page.evaluate(({actual, expected}) => {
        const canvas=document.createElement("canvas"); canvas.width=canvas.height=1;
        const ctx=canvas.getContext("2d");
        return [actual,expected].map(color=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data];});
      }, {actual:metrics.read.color, expected:theme === "dark" ? "oklch(0.811 0.111 293.571)" : "oklch(0.491 0.27 292.581)"});
      colors[0].forEach((channel,index)=>near(channel,colors[1][index]));
      await page.screenshot({ path: resolve(out, `${width}-${theme}.png`) });
      await rows.first().getByRole("button", { name: /More actions/ }).click();
      await page.getByRole("dialog").waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      assert.equal(writes.length,0);
      await rows.first().getByRole("button", { name: /More actions/ }).click();
      await page.getByRole("button", { name: "Mark Unread", exact: true }).click();
      await rows.first().locator('[data-episode-status="read"]').waitFor({ state: "hidden" });
      assert.equal(await rows.first().locator('[data-episode-status="listening"]').count(),1);
      assert.deepEqual(writes,[{is_read:false}]);
      assert.equal(episodes[0].completed, 1);
      await rows.nth(3).getByRole("button", { name: /More actions/ }).click();
      await page.getByRole("button", { name: "Add to End", exact: true }).click();
      await rows.nth(3).locator('[data-episode-status="queued"]').waitFor();
      assert.deepEqual(writes[1],{queued:true,queue_action:"end"});
      assert.deepEqual(errors,[]); assert.deepEqual(unexpected,[]);
      results.push({width,theme,passed:true,metrics,writes});
    } catch (error) { results.push({width,theme,passed:false,error:String(error),errors,unexpected}); }
    await context.close();
    console.log(JSON.stringify(results.at(-1)));
  }
} finally { await browser.close(); }
writeFileSync(resolve(out,"report.json"),JSON.stringify(results,null,2));
console.log(out);
if (results.some(result => !result.passed)) process.exitCode=1;
