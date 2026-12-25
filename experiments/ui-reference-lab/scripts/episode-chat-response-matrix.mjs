#!/usr/bin/env node

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const base = new URL(process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000");
assert.ok(["localhost", "127.0.0.1"].includes(base.hostname), "Local regression only");
const out = join(root, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-episode-chat-response-matrix`);
mkdirSync(out, { recursive: true });
const episodeId = 4402;
const answer = "隔离回归：节目讨论业务整合。[1]\n\n**1. 业务安排**\n- **统一管理**：两项业务由同一负责人运营。[1]\n- **财报归类**：最新季度财报已合并两项业务。[2]\n\n**2. 行业解读**\n- 行业人士表示，工厂可同时承接国内外询价。[2]\n\n你是否想了解： A) 这两项业务原本分别服务哪些客户？ B) 同期零售品牌如何调整价格？";
const citations = [12.5, 42].map((time) => ({ episode_id: episodeId, episode_title: "隔离回归节目", podcast_title: "测试播客", start_seconds: time, text: "隔离测试来源", source_layer: "corrected" }));
const result = { question: "业务有什么变化？", answer, citations, mode: "fixture" };
const initial = [
  { id: "fixture-user", role: "user", content: result.question },
  { id: "fixture-assistant", role: "assistant", content: answer, result },
];
const cases = [[320, 720], [390, 844], [768, 1024], [1024, 900], [1440, 900]];
const report = { evidence: "Isolated UI fixtures; no paid model calls or real history writes", cases: [] };

async function geometry(page) {
  return page.evaluate(() => {
    const rect = (e) => e?.getBoundingClientRect().toJSON();
    const tail = document.querySelector(".episode-chat-follow-ups");
    const starts = [...tail.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && /^[AB][)）]/.test(node.textContent.trim())).map((node) => {
      const range = document.createRange();
      range.setStart(node, 0); range.setEnd(node, 2);
      return { text: node.textContent, rect: range.getBoundingClientRect().toJSON() };
    });
    const notice = document.querySelector(".action-notice");
    const style = notice && getComputedStyle(notice);
    const swatch = document.createElement("canvas");
    swatch.width = swatch.height = 1;
    const colorContext = swatch.getContext("2d");
    const rgba = (color) => {
      colorContext.clearRect(0, 0, 1, 1);
      colorContext.fillStyle = color;
      colorContext.fillRect(0, 0, 1, 1);
      return [...colorContext.getImageData(0, 0, 1, 1).data];
    };
    return {
      viewport: { width: innerWidth, height: innerHeight, visibleWidth: visualViewport.width, offsetLeft: visualViewport.offsetLeft, clientWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth, touch: navigator.maxTouchPoints },
      panel: rect(document.querySelector(".episode-chat-panel")),
      tail: { rect: rect(tail), heading: rect(tail.querySelector("strong")), font: getComputedStyle(tail).font, fontSize: getComputedStyle(tail).fontSize, lineHeight: getComputedStyle(tail).lineHeight, starts },
      notice: notice ? { rect: rect(notice), text: notice.textContent, padding: style.padding, fontSize: style.fontSize, lineHeight: style.lineHeight, fontFamily: style.fontFamily, radius: style.borderRadius, icon: rect(notice.querySelector("svg")) } : null,
      dividers: document.querySelectorAll(".episode-chat-answer-copy hr").length,
      lists: [...document.querySelectorAll(".episode-chat-answer-copy ul")].map((list) => ({
        type: getComputedStyle(list).listStyleType,
        markerColor: getComputedStyle(list.querySelector("li"), "::marker").color,
        markerRgba: rgba(getComputedStyle(list.querySelector("li"), "::marker").color),
      })),
      rawMarkdown: /\*\*|\[1\]|\[2\]/.test(document.querySelector(".episode-chat-answer-copy").innerText),
    };
  });
}

async function runCase(browser, width, height) {
  const context = await browser.newContext({ viewport: { width, height }, screen: { width, height }, deviceScaleFactor: 1, isMobile: width < 1024, hasTouch: width < 1024, colorScheme: "light" });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base.origin });
  const page = await context.newPage();
  const errors = [], requests = [], blockedMutations = [];
  let messages = structuredClone(initial), revision = 0, scenario = "success";
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/**", async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path.endsWith("/chat-history")) {
      if (request.method() === "PUT") {
        const body = request.postDataJSON();
        assert.equal(body.revision, revision, "History write must use the last revision");
        messages = body.messages; revision += 1;
      }
      return route.fulfill({ json: { episode_id: episodeId, revision, messages } });
    }
    if (!["GET", "HEAD"].includes(request.method())) {
      blockedMutations.push(path);
      return route.fulfill({ status: 403, json: { detail: "Regression blocked a non-fixture mutation" } });
    }
    return route.continue();
  });
  await page.exposeBinding("__chatResponseFixture", (_, request) => {
    requests.push(request);
    return { ...result, question: request.question, slow: scenario === "stop" };
  });
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      if (new URL(String(input), location.href).pathname !== "/api/ask/stream") return original(input, init);
      const result = await window.__chatResponseFixture(JSON.parse(init.body));
      const timers = [];
      return new Response(new ReadableStream({
        start(controller) {
          const emit = (event) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
          emit({ type: "sources", citations: result.citations });
          timers.push(setTimeout(() => emit({ type: "delta", text: result.answer.slice(0, 36) }), 100));
          timers.push(setTimeout(() => emit({ type: "delta", text: result.answer.slice(36) }), result.slow ? 2200 : 500));
          timers.push(setTimeout(() => { emit({ type: "done", result }); controller.close(); }, result.slow ? 2600 : 700));
        },
        cancel() { timers.forEach(clearTimeout); window.__chatStreamCancelled = true; },
      }), { headers: { "Content-Type": "text/event-stream" } });
    };
  });
  try {
    await page.goto(new URL(`/dashboard/episodes/${episodeId}`, base).href, { waitUntil: "domcontentloaded" });
    await page.locator(".episode-ask-fab").click();
    await page.locator(".episode-chat-follow-ups").waitFor();
    await page.waitForTimeout(400);
    const first = await geometry(page);
    assert.equal(first.viewport.visibleWidth, width);
    assert.equal(first.viewport.clientWidth, first.viewport.scrollWidth);
    assert.equal(first.panel.width, width < 1024 ? width : 672);
    assert.equal(first.tail.fontSize, "16px");
    assert.equal(first.tail.lineHeight, "28px");
    assert.equal(first.tail.starts.length, 2);
    assert.ok(first.tail.starts[0].rect.top >= first.tail.heading.bottom);
    assert.ok(first.tail.starts[1].rect.top >= first.tail.starts[0].rect.top + 27);
    assert.equal(first.dividers, 1);
    assert.ok(first.lists.length > 0);
    assert.ok(first.lists.every((list) => list.type === "disc"), "Global resets must not hide answer bullets");
    // The production CSS optimizer serializes OKLCH as Lab; compare rendered channels.
    for (const list of first.lists) assert.deepEqual(list.markerRgba, [209, 213, 220, 255]);
    assert.equal(first.rawMarkdown, false);
    await page.locator(".episode-chat-panel").screenshot({ path: join(out, `answer-${width}.png`) });

    const copy = page.locator(".episode-chat-copy").first();
    await copy.click();
    const notice = page.locator(".action-notice");
    await notice.filter({ hasText: /已复制到剪贴板|Copied to clipboard/ }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), answer);
    await page.waitForTimeout(450);
    const copied = await geometry(page);
    assert.equal(copied.notice.rect.width, width < 640 ? width - 32 : 356);
    assert.equal(copied.notice.rect.height, 53.5);
    assert.equal(copied.notice.rect.y, width < 640 ? 20 : 32);
    assert.equal(copied.notice.padding, "16px");
    assert.equal(copied.notice.fontSize, "13px");
    assert.equal(copied.notice.radius, "8px");
    assert.equal(copied.notice.icon.width, 20);
    assert.ok(copied.notice.rect.left >= copied.viewport.offsetLeft);
    assert.ok(copied.notice.rect.right <= copied.viewport.offsetLeft + copied.viewport.visibleWidth);
    await notice.screenshot({ path: join(out, `copy-${width}.png`) });
    await copy.focus(); await page.keyboard.press("Enter");
    await page.waitForTimeout(3750);
    assert.equal(await notice.count(), 1, "Repeated keyboard copy must reset the dismissal timer");
    await notice.waitFor({ state: "detached", timeout: 1500 });

    await page.evaluate(() => {
      window.__savedClipboard = navigator.clipboard;
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => Promise.reject(new Error("denied")) } });
    });
    await copy.click();
    await notice.filter({ hasText: /复制失败|Could not copy/ }).waitFor();
    assert.equal(await notice.locator("svg").count(), 0, "Clipboard failure must not show a success icon");
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
        writeText: () => new Promise((resolve) => { window.__resolvePendingCopy = resolve; }),
      } });
    });
    await copy.click();
    assert.match(await notice.innerText(), /复制失败|Could not copy/, "Pending clipboard work must not claim success");
    await page.locator(".episode-chat-clear").click();
    await page.locator(".episode-chat-confirm button:not(.danger)").click();
    assert.equal(messages.length, 2, "Cancel must preserve the fixture history");
    await page.locator(".episode-chat-clear").click();
    await page.locator(".episode-chat-confirm .danger").click();
    await notice.filter({ hasText: /聊天记录已清空|Chat history cleared/ }).waitFor();
    assert.equal(await notice.count(), 1, "Clear and copy share one notification");
    assert.equal(messages.length, 0);
    await page.evaluate(() => {
      window.__resolvePendingCopy();
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: window.__savedClipboard });
    });
    await page.waitForTimeout(100);
    assert.match(await notice.innerText(), /聊天记录已清空|Chat history cleared/, "A late copy result must not replace a newer action notice");

    scenario = "stop";
    const input = page.locator(".episode-chat-composer-shell textarea");
    await input.fill("业务有什么变化？"); await input.press("Enter");
    await page.locator(".episode-chat-answer-copy").waitFor();
    assert.equal(await page.locator(".episode-chat-body").getAttribute("aria-busy"), "true", "Partial answer must be visible while generation is still busy");
    await page.locator(".episode-chat-stop").click();
    await page.waitForFunction(() => window.__chatStreamCancelled);
    const partial = await page.locator(".episode-chat-answer-copy").innerText();
    await page.waitForTimeout(300);
    assert.equal(await page.locator(".episode-chat-answer-copy").innerText(), partial);
    scenario = "success";
    await page.locator(".episode-chat-error button").click();
    await page.waitForFunction(() => document.querySelector(".episode-chat-body")?.getAttribute("aria-busy") === "false");
    assert.equal(await page.locator(".episode-chat-message.is-user").count(), 1, "Retry must not duplicate the question");
    await input.fill("a"); await input.press("Enter");
    await page.waitForFunction(() => document.querySelector(".episode-chat-body")?.getAttribute("aria-busy") === "false");
    assert.equal(requests.at(-1).question, "这两项业务原本分别服务哪些客户？");
    assert.equal(await page.locator(".episode-chat-message.is-user").last().innerText(), "a");
    assert.ok(requests.every((request) => request.episode_id === episodeId));
    await page.reload(); await page.locator(".episode-ask-fab").click();
    await page.locator(".episode-chat-message.is-user").last().waitFor();
    assert.equal(await page.locator(".episode-chat-message.is-user").last().innerText(), "a", "Reload restores the fixture snapshot");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.locator(".episode-chat-copy").last().click();
    await notice.waitFor();
    assert.equal(await notice.evaluate((e) => getComputedStyle(e).animationName), "none");
    assert.deepEqual(blockedMutations, []);
    assert.deepEqual(errors, []);
    return { width, height, status: "passed", first, copied, requests: requests.map(({ question, episode_id }) => ({ question, episode_id })), fixtureRevision: revision };
  } catch (error) {
    await page.screenshot({ path: join(out, `failure-${width}.png`) }).catch(() => {});
    return { width, height, status: "failed", error: String(error.stack), errors, blockedMutations };
  } finally { await context.close(); }
}

const browser = await chromium.launch({ executablePath: process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
try {
  for (const [width, height] of cases) {
    const result = await runCase(browser, width, height);
    report.cases.push(result);
    console.log(width, result.status, result.error || "");
  }
} finally {
  await browser.close();
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
  console.log(out);
}
process.exitCode = report.cases.some((row) => row.status !== "passed") ? 1 : 0;
