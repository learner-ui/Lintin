#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const base = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(base).hostname));
const episodeId = Number(process.env.UI_LAB_EPISODE_ID || 4404);
const path = `/api/episodes/${episodeId}`;
const detail = await (await fetch(`${base}${path}`)).json();
const highlights = detail.ai?.knowledge?.output?.highlights;
assert.ok(highlights?.length, "Existing source-backed highlights required");
const out = fileURLToPath(new URL(`../artifacts/${new Date().toISOString().replace(/[:.]/g, "-")}-episode-highlights-matrix/`, import.meta.url));
mkdirSync(out, { recursive: true });
const audioResponse = await fetch(`${base}${path}/audio`, { headers: { Range: "bytes=0-1023" } });
assert.ok([200, 206].includes(audioResponse.status));
const media = { status: audioResponse.status, type: audioResponse.headers.get("content-type"), bytes: (await audioResponse.arrayBuffer()).byteLength };
assert.match(media.type, /^audio\//); assert.ok(media.bytes > 0);

async function setup(browser, width, height, unresolved = false, cleanedDisplay = false) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch: width < 1024, isMobile: width < 1024 });
  const page = await context.newPage(), writes = [], unexpected = [], errors = [];
  const fixture = structuredClone(detail); fixture.state.is_read = 1;
  if (unresolved) fixture.ai.knowledge.output.highlights = [{ text: "这是与本集忠实稿完全无关的火星天气虚构陈述。", reason: "isolated negative fixture", start_seconds: null }];
  if (cleanedDisplay) {
    const original = cleanedDisplay === "faithful"
      ? "It, you know, may need to, to wait for approval."
      : "We, you know, may need to, to wait for approval.";
    fixture.sentences = [
      { ...fixture.sentences.find(s => s.kind === "sentence"), id: "cleanup-background", start_seconds: 10, end_seconds: 14, text: "First, some background on the proposed service." },
      { ...fixture.sentences.find(s => s.kind === "sentence"), id: "cleanup-source", start_seconds: 42, end_seconds: 48, text: original },
    ];
    fixture.ai.knowledge.output.highlights = [{
      text: cleanedDisplay === "faithful" ? "The proposed service may still require approval." : "We may need to wait for approval.",
      source_quote: original, reason: "A condition.", start_seconds: 10,
    }];
  }
  await page.addInitScript(() => localStorage.setItem("shengzhi-locale", "en"));
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/api/**", async route => {
    const request = route.request(), url = new URL(request.url()), method = request.method();
    if (method === "GET" && url.pathname === path) return route.fulfill({ json: fixture });
    if (method === "GET" && url.pathname === "/api/episodes" && ["queued", "history"].includes(url.searchParams.get("state"))) return route.fulfill({ json: [] });
    if (method === "PUT" && /\/episodes\/\d+\/state$/.test(url.pathname)) {
      writes.push({ path: url.pathname, ...request.postDataJSON() });
      return route.fulfill({ json: { ...fixture.state, ...request.postDataJSON() } });
    }
    if (method !== "GET") { unexpected.push(`${method} ${url.pathname}`); return route.fulfill({ status: 409, json: { detail: "Isolated test blocks mutation" } }); }
    return route.continue();
  });
  await page.goto(`${base}/dashboard/episodes/${episodeId}?tab=highlights`, { waitUntil: "domcontentloaded" });
  await page.locator(".episode-highlight-card").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  return { page, context, writes, unexpected, errors };
}

async function readCards(page) {
  return page.evaluate(() => {
    const rect = el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom }; };
    const cards = [...document.querySelectorAll(".episode-highlight-card")], card = cards[0], quote = card.querySelector("blockquote");
    const c = getComputedStyle(card), q = getComputedStyle(quote), buttons = [...card.querySelectorAll("button")];
    const pseudo = name => { const s = getComputedStyle(quote, name); return { content: s.content, size: s.fontSize, opacity: s.opacity }; };
    return { frame: { width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth, visual: visualViewport.width, touch: navigator.maxTouchPoints },
      cards: cards.map(rect), buttons: buttons.map(b => ({ ...rect(b), icon: b.querySelector("svg").getAttribute("class"), iconRect: rect(b.querySelector("svg")), disabled: b.disabled })),
      times: cards.map(c => c.querySelector(".episode-highlight-play span").textContent),
      quotes: cards.map(c => c.querySelector("blockquote").textContent),
      style: { padding: c.padding, radius: c.borderRadius, border: c.borderWidth, shadow: c.boxShadow, background: c.backgroundColor, quotePadding: q.padding, font: q.fontSize, line: q.lineHeight,
        before: pseudo("::before"), after: pseudo("::after"), timeFont: getComputedStyle(card.querySelector(".episode-highlight-play span")).fontFamily },
      manual: Boolean(document.querySelector(".episode-highlight-manual-tools")) };
  });
}

async function mediaState(page) {
  return page.evaluate(() => { const a = document.querySelector("audio"); return { paused: a?.paused ?? true, time: a?.currentTime ?? 0, duration: a?.duration, ready: a?.readyState, src: a?.currentSrc }; });
}

async function readLocated(page) {
  return page.evaluate(() => {
    const block = document.querySelector(".workspace-side-panel .transcript-visual-block.located"), id = block?.dataset.locatedSentenceId;
    const sentence = block?.querySelector(`[data-transcript-id="${id}"]`), pane = document.querySelector(".workspace-pane-scroll"), player = document.querySelector(".global-player");
    const rect = n => { if (!n) return null; const r = n.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: r.height }; };
    const p = rect(pane), media = player && getComputedStyle(player).display !== "none" ? rect(player) : null;
    return { id, text: sentence?.textContent, block: rect(block), sentence: rect(sentence), reading: p ? { top: p.top, bottom: media && media.top > p.top ? Math.min(p.bottom, media.top - 16) : p.bottom - 80 } : null,
      located: document.querySelectorAll(".workspace-side-panel .transcript-visual-block.located").length,
      childLocated: block?.querySelectorAll("[data-transcript-id].located").length,
      selected: document.querySelector('.workspace-tabs [aria-selected="true"]')?.textContent,
      name: document.querySelector(".workspace-side-panel .transcript-speaker-heading strong")?.textContent };
  });
}

function assertLocated(s) {
  assert.equal(s.located, 1); assert.equal(s.childLocated, 0); assert.ok(s.id && s.text);
  assert.match(s.selected, /Highlights|高亮/);
  assert.ok(s.sentence.top >= s.reading.top + 10, JSON.stringify(s));
  assert.ok(s.sentence.bottom <= s.reading.bottom - 10, JSON.stringify(s));
  if (s.block.height <= s.reading.bottom - s.reading.top - 24) {
    assert.ok(s.block.top >= s.reading.top + 10, "Paragraph top must not hide behind header");
    assert.ok(s.block.bottom <= s.reading.bottom - 10, "Paragraph bottom must stay above player");
  }
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
const report = { episodeId, knowledgeRunId: detail.ai.knowledge.run_id, media, viewports: [], unresolved: null, cleanedDisplay: null, faithfulDisplay: null };
try {
  for (const [width, height] of [[320, 780], [390, 844], [768, 1024], [1024, 900], [1440, 900]]) {
    const run = await setup(browser, width, height), { page } = run;
    try {
      const state = await readCards(page);
      assert.equal(state.cards.length, highlights.length); assert.equal(state.frame.width, width); assert.equal(state.frame.scroll, width);
      assert.ok(Math.abs(state.frame.visual - width) < 1); if (width < 1024) assert.ok(state.frame.touch > 0);
      assert.equal(state.manual, false); assert.ok(state.times.every(t => /^\d{2,}:\d{2}$/.test(t)));
      assert.ok(Math.abs(state.buttons[0].width - 99.0078125) < .1); assert.equal(state.buttons[0].height, 40);
      assert.deepEqual(state.buttons.slice(1).map(b => [b.width, b.height]), [[40, 40], [40, 40]]);
      assert.ok(state.buttons.every(b => !b.disabled && b.iconRect.width === 16 && b.iconRect.height === 16));
      assert.match(state.buttons[0].icon, /circle-play/); assert.match(state.buttons[1].icon, /crosshair/); assert.match(state.buttons[2].icon, /lucide-share(?:\s|$)/);
      assert.equal(state.buttons[0].x, state.cards[0].x + 12); assert.equal(state.buttons[1].x, state.buttons[0].x + state.buttons[0].width);
      assert.equal(state.buttons[2].x - state.buttons[1].x - 40, 8);
      assert.equal(state.style.padding, "8px 12px 12px"); assert.equal(state.style.quotePadding, "8px 12px"); assert.equal(state.style.radius, "6px");
      assert.equal(state.style.border, "0px"); assert.equal(state.style.shadow, "none"); assert.match(state.style.timeFont, /Roboto Mono/);
      assert.equal(state.style.font, width < 1024 ? "16px" : "18px"); assert.equal(state.style.line, width < 1024 ? "24px" : "28px");
      assert.equal(state.style.before.size, "60px"); assert.equal(state.style.before.opacity, "0.2"); assert.equal(state.style.after.opacity, "0.2");
      assert.equal(state.cards[0].width, width < 640 ? width - 32 : width < 1024 ? width - 48 : 672);
      assert.ok(state.cards.slice(1).every((c, i) => Math.abs(c.y - state.cards[i].bottom - 24) < 1));
      await page.screenshot({ path: `${out}/${width}-cards.png`, fullPage: true });
      const share = page.locator(".episode-highlight-share").first(); await share.click();
      await page.locator(".transcript-highlight-dialog").waitFor();
      assert.equal(await page.locator(".transcript-highlight-card blockquote").textContent(), state.quotes[0]);
      await page.locator(".transcript-highlight-dialog").press("Escape");
      await page.waitForFunction(() => document.activeElement?.classList.contains("episode-highlight-share"));
      const index = Math.min(2, highlights.length - 1), locate = page.locator(".episode-highlight-locate").nth(index), locations = [];
      const before = await mediaState(page);
      for (let repeat = 0; repeat < 2; repeat++) {
        await locate.click(); await page.locator(".workspace-side-panel .transcript-visual-block.located").waitFor();
        await page.waitForTimeout(100); const located = await readLocated(page); assertLocated(located); locations.push(located);
        const after = await mediaState(page); assert.equal(after.paused, before.paused); assert.ok(Math.abs(after.time - before.time) < .2);
        if (!repeat) await page.screenshot({ path: `${out}/${width}-located.png` });
        await page.waitForFunction(() => !document.querySelector(".workspace-side-panel .transcript-visual-block.located"));
        await page.getByRole("button", { name: /Close transcript panel|关闭逐字稿侧栏/ }).click();
      }
      await page.locator(".episode-highlight-play").first().click();
      await page.waitForFunction(() => { const a = document.querySelector("audio"); return a && !a.paused && a.readyState >= 2 && Number.isFinite(a.duration) && a.duration > 0; });
      const playing = await mediaState(page);
      await page.waitForFunction(time => document.querySelector("audio")?.currentTime > time + .2, playing.time);
      await locate.click(); await page.locator(".workspace-side-panel .transcript-visual-block.located").waitFor();
      const playingLocated = await readLocated(page); assertLocated(playingLocated);
      assert.equal((await mediaState(page)).paused, false); assert.ok((await mediaState(page)).time - playing.time < 8, "Locate must not seek playing audio");
      await page.evaluate(() => document.querySelector("audio").pause());
      assert.deepEqual(run.unexpected, []); assert.deepEqual(run.errors, []);
      report.viewports.push({ width, passed: true, state, locations, playing, playingLocated, isolatedWrites: run.writes });
    } catch (error) {
      report.viewports.push({ width, passed: false, error: String(error), stack: error.stack, errors: run.errors, unexpected: run.unexpected, located: await readLocated(page) });
      await page.screenshot({ path: `${out}/${width}-failure.png` });
    } finally { await run.context.close(); }
    console.log(JSON.stringify({ width, passed: report.viewports.at(-1).passed, error: report.viewports.at(-1).error }));
  }
  const run = await setup(browser, 390, 844, true);
  try {
    const state = await readCards(run.page); assert.equal(state.cards.length, 1); assert.equal(state.times[0], "—");
    assert.ok(state.buttons.every(b => b.disabled)); assert.equal(run.writes.length, 0); assert.deepEqual(run.unexpected, []);
    report.unresolved = { passed: true, state };
  } finally { await run.context.close(); }
  const clean = await setup(browser, 390, 844, false, true);
  try {
    const state = await readCards(clean.page);
    assert.equal(state.quotes[0], "We may need to wait for approval.");
    assert.equal(state.times[0], "00:42", "Exact source quote must beat background time and cleaned text");
    await clean.page.locator(".episode-highlight-locate").click();
    await clean.page.locator(".workspace-side-panel .transcript-visual-block.located").waitFor();
    const located = await readLocated(clean.page);
    assert.equal(located.id, "cleanup-source");
    assert.match(located.text, /you know/);
    assert.equal((await mediaState(clean.page)).paused, true);
    assert.deepEqual(clean.unexpected, []); assert.deepEqual(clean.errors, []);
    report.cleanedDisplay = { passed: true, state, located };
  } finally { await clean.context.close(); }
  const faithful = await setup(browser, 390, 844, false, "faithful");
  try {
    const state = await readCards(faithful.page);
    assert.equal(state.quotes[0], "The proposed service may still require approval.");
    assert.equal(state.times[0], "00:42", "Rewritten display must locate using the original source quote");
    await faithful.page.locator(".episode-highlight-locate").click();
    await faithful.page.locator(".workspace-side-panel .transcript-visual-block.located").waitFor();
    const located = await readLocated(faithful.page);
    assertLocated(located);
    assert.equal(located.id, "cleanup-source");
    assert.match(located.text, /It, you know/);
    assert.equal((await mediaState(faithful.page)).paused, true);
    assert.deepEqual(faithful.unexpected, []); assert.deepEqual(faithful.errors, []);
    report.faithfulDisplay = { passed: true, state, located };
  } finally { await faithful.context.close(); }
} finally {
  await browser.close(); writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 2)); console.log(out);
}
if (report.viewports.some(r => !r.passed)) process.exitCode = 1;
