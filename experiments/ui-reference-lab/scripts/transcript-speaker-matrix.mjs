#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { installMindmapFixtureRoutes, mindmapFixtureDetail } from "./mindmap-browser-fixture.mjs";

const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(baseUrl).hostname));
const output = fileURLToPath(new URL(`../artifacts/${new Date().toISOString().replace(/[:.]/g, "-")}-transcript-speakers/`, import.meta.url));
mkdirSync(output, { recursive: true });
const episodeId = mindmapFixtureDetail.episode.id;
const detailPath = `/api/episodes/${episodeId}`;
const names = { A: { display_name: "刘飞", source: "fixture", evidence: "explicit test credit" },
  B: { display_name: "潇磊", source: "fixture", evidence: "explicit test credit" } };
const viewports = [[320, 720], [390, 844], [768, 900], [1024, 900], [1440, 900]];

async function read(page) {
  return page.evaluate(() => ({
    headings: [...document.querySelectorAll(".transcript-speaker-heading")].map((heading) => {
      const wrapper = heading.querySelector(".transcript-speaker-avatar");
      const avatar = wrapper.querySelector("svg");
      const label = heading.querySelector("strong");
      const rect = (element) => { const r = element.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
      return { raw: heading.dataset.transcriptSpeaker, name: label.textContent,
        tone: heading.closest("article").className.match(/speaker-tone-\d/)?.[0],
        fills: [...avatar.querySelectorAll("[fill]")].map((node) => node.getAttribute("fill")),
        wrapper: rect(wrapper), avatar: rect(avatar), label: rect(label) };
    }),
    anchors: [...document.querySelectorAll("[data-transcript-id]")].map((node) => [node.dataset.transcriptId, node.textContent]),
    blocks: [...document.querySelectorAll("[data-transcript-block]")].map((node) => node.dataset.transcriptBlock),
    times: [...document.querySelectorAll(".transcript-turn-time")].map((node) => node.textContent),
    frame: { width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth,
      visual: visualViewport.width, touch: navigator.maxTouchPoints },
  }));
}

async function setup(browser, width, height, responseMode = "success") {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: width < 1024, hasTouch: width < 1024 });
  const page = await context.newPage();
  const forbidden = await installMindmapFixtureRoutes(page);
  const fixture = structuredClone(mindmapFixtureDetail);
  fixture.state.is_read = 1;
  fixture.sentences = fixture.sentences.map((sentence, index) => ({ ...sentence,
    speaker: index === 0 ? null : sentence.speaker === "Host" ? "A" : "B" }));
  await page.route((url) => url.pathname === detailPath, (route) => route.fulfill({ json: fixture }));
  let requestCount = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route((url) => url.pathname === `${detailPath}/speakers`, async (route) => {
    requestCount += 1;
    await gate;
    await route.fulfill(responseMode === "error" ? { status: 503, json: { detail: "test speaker read failure" } }
      : { json: { episode_id: responseMode === "scope" ? episodeId + 1 : episodeId, speakers: names } }).catch(() => {
      // A route abandoned by tab cancellation cannot be fulfilled.
    });
  });
  await page.goto(`${baseUrl}/dashboard/episodes/${episodeId}`);
  const transcript = page.getByRole("tab", { name: /逐字稿|Transcript/ });
  await transcript.waitFor({ state: "visible" });
  assert.equal(requestCount, 0, "Summary must not request speaker names");
  return { page, context, transcript, forbidden, release, requests: () => requestCount };
}

const browser = await chromium.launch({ headless: true, channel: "chrome" });
const results = [];
try {
  for (const [width, height] of viewports) {
    const run = await setup(browser, width, height);
    try {
      await run.transcript.click();
      await run.page.locator('.transcript-speaker-heading[data-transcript-speaker="A"]').first().waitFor();
      const before = await read(run.page);
      assert.ok(before.headings.some((item) => item.name === "Speaker 1"));
      assert.ok(before.headings.some((item) => item.name === "Speaker 2"));
      assert.equal(before.headings[0].name, "Unknown Speaker");
      run.release();
      await run.page.waitForFunction(() => document.querySelector('.transcript-speaker-heading[data-transcript-speaker="A"] strong')?.textContent === "刘飞");
      const after = await read(run.page);
      assert.deepEqual(after.anchors, before.anchors);
      assert.deepEqual(after.blocks, before.blocks);
      assert.deepEqual(after.times, before.times);
      assert.equal(after.headings[0].name, "Unknown Speaker");
      for (const item of after.headings) {
        assert.deepEqual(item.wrapper.slice(2), [48, 48]);
        assert.deepEqual(item.avatar.slice(2), [40, 40]);
        assert.equal(item.label[3], 24);
        assert.equal(item.label[0] - item.wrapper[0], 24);
        assert.equal(item.label[1] - item.wrapper[1], 23);
        if (item.raw === "A") assert.equal(item.tone, "speaker-tone-3");
        if (item.raw === "B") assert.equal(item.tone, "speaker-tone-1");
      }
      assert.notDeepEqual(before.headings.find((item) => item.raw === "B").fills, after.headings.find((item) => item.raw === "B").fills);
      assert.equal(after.frame.width, width);
      assert.equal(after.frame.scroll, width);
      assert.ok(Math.abs(after.frame.visual - width) < 1);
      if (width < 1024) assert.ok(after.frame.touch > 0);
      await run.page.getByRole("tab", { name: /节目说明|Shownotes/ }).click();
      await run.transcript.click();
      assert.deepEqual((await read(run.page)).headings.map((item) => item.name), after.headings.map((item) => item.name));
      assert.equal(run.requests(), 1, "Returning to Transcript should reuse resolved names");
      const identity = (state) => state.headings.map(({ raw, name, tone, fills }) => ({ raw, name, tone, fills }));
      if (width >= 1024) {
        await run.page.getByRole("button", { name: /逐字稿双栏|Transcript split view/ }).click();
      } else {
        await run.page.getByRole("tab", { name: /摘要|Summary/ }).click();
        await run.page.locator(".summary-outline-locate").first().click();
      }
      await run.page.locator(".workspace-side-panel .transcript-speaker-heading").first().waitFor();
      const split = await read(run.page);
      assert.deepEqual(identity(split), identity(after), "The panel must receive the same name and avatar mapping");
      await run.page.getByRole("button", { name: /关闭逐字稿侧栏|Close transcript panel/ }).click();
      await run.transcript.click();
      assert.deepEqual(identity(await read(run.page)), identity(after), "Closing the panel must retain names");
      await run.page.goto(`${baseUrl}/dashboard/episodes/${episodeId}?tab=highlights&layout=transcript`);
      await run.page.waitForFunction(() => document.querySelector('.workspace-side-panel .transcript-speaker-heading[data-transcript-speaker="A"] strong')?.textContent === "刘飞");
      assert.deepEqual(identity(await read(run.page)), identity(after), "Direct split navigation must resolve names too");
      assert.equal(run.requests(), 2, "One request per new workspace; split toggles reuse the response");
      assert.deepEqual(run.forbidden, []);
      await run.page.locator(".transcript-speaker-heading").first().scrollIntoViewIfNeeded();
      await run.page.screenshot({ path: `${output}/${width}.png` });
      results.push({ width, passed: true, before, after, split, requests: run.requests() });
    } finally { await run.context.close(); }
  }
  for (const responseMode of ["error", "scope", "cancel"]) {
    const run = await setup(browser, 1440, 900, responseMode);
    try {
      await run.transcript.click();
      await run.page.locator(".transcript-speaker-heading").first().waitFor();
      const before = await read(run.page);
      if (responseMode === "cancel") {
        await run.page.getByRole("tab", { name: /节目说明|Shownotes/ }).click();
        run.release();
        await run.transcript.click();
        await run.page.waitForFunction(() => document.querySelector('.transcript-speaker-heading[data-transcript-speaker="A"] strong')?.textContent === "刘飞");
        assert.equal(run.requests(), 2, "Cancelled name request should restart on reopening");
      } else {
        run.release();
        await run.page.getByText(responseMode === "scope" ? "Episode speaker names scope mismatch" : "test speaker read failure", { exact: true }).waitFor();
        assert.deepEqual((await read(run.page)).headings, before.headings);
        await run.page.getByRole("tab", { name: /节目说明|Shownotes/ }).click();
        await run.transcript.click();
        assert.equal(run.requests(), 1, "Read failure must not cause repeated tab retries");
      }
      assert.deepEqual(run.forbidden, []);
      results.push({ responseMode, passed: true, requests: run.requests() });
    } finally { run.release(); await run.context.close(); }
  }
} catch (error) {
  results.push({ passed: false, error: error.stack });
  process.exitCode = 1;
} finally { await browser.close(); }
writeFileSync(`${output}/report.json`, JSON.stringify({ baseUrl, passed: results.every((result) => result.passed), results }, null, 2));
console.log(JSON.stringify({ output, results: results.map(({ width, responseMode, passed, error }) => ({ width, responseMode, passed, error })) }, null, 2));
