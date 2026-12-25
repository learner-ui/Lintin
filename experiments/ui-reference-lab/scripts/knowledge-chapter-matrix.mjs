#!/usr/bin/env node

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { installMindmapFixtureRoutes, mindmapFixtureDetail } from "./mindmap-browser-fixture.mjs";

const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const realEpisodeId = Number(process.env.UI_LAB_EPISODE_ID || 4255);
const realLabel = `real-${realEpisodeId}`;
const realOnly = process.env.UI_LAB_REAL_ONLY === "1";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseUrl).hostname)) throw new Error("Local URLs only");
const outputDir = join(dirname(fileURLToPath(import.meta.url)), "../artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-knowledge-chapter-matrix`);
mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const reports = [];

function fixture(count) {
  const detail = structuredClone(mindmapFixtureDetail);
  const chapters = Array.from({ length: count }, (_, index) => ({
    kind: "chapter", name: `主题 ${index + 1}：阶段变化与限定条件`, timestamp: index === count - 1 ? null : index * 30,
    children: [{ name: `子主题 ${index + 1}`, children: [`事实 ${index + 1}：方案仍需验证，尚未确认实施。`] }],
  }));
  const groups = count > 2 ? Array.from({ length: 4 }, (_, index) => {
    const children = chapters.slice(Math.floor(index * count / 4), Math.floor((index + 1) * count / 4));
    return { kind: "group", name: `Part ${index + 1}: 连续议题组`, timestamp: children[0].timestamp, children };
  }) : [];
  detail.ai.knowledge.output.mindmap.children = groups.length ? groups : chapters;
  detail.ai.knowledge.output.outline = chapters.map((chapter) => ({ title: chapter.name, start_seconds: chapter.timestamp, preview: "这一段讨论方案的阶段变化，保留适用条件与未确认的结论。", ...(groups.length ? { group: groups.find((group) => group.children.includes(chapter)).name } : {}) }));
  detail.ai.knowledge.display_output = detail.ai.knowledge.output;
  return detail;
}

async function noOverflow(page) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
}

try {
  const real = await (await fetch(`${baseUrl}/api/episodes/${realEpisodeId}`)).json();
  assert.ok(real.ai.knowledge.display_output, "real API must provide its non-destructive display projection");
  for (const width of [320, 390, 768, 1024, 1440]) {
    for (const count of realOnly ? [realLabel] : [2, 9, 15, realLabel]) {
      const name = `${width}-${count}`;
      const report = { name, errors: [], mutations: [] };
      const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width < 1024, isMobile: width < 640, deviceScaleFactor: width < 640 ? 2 : 1 });
      await context.addInitScript(() => {
        localStorage.setItem("shengzhi-locale", "zh");
        localStorage.setItem("pnlab-mindmap-view", "outline");
        localStorage.setItem("shengzhi-theme", "light");
        window.__chapterMediaCalls = 0;
        HTMLMediaElement.prototype.play = function () { window.__chapterMediaCalls += 1; return Promise.resolve(); };
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      page.on("pageerror", (error) => report.errors.push(error.message));
      try {
        const detail = count === realLabel ? real : fixture(count);
        const id = detail.episode.id;
        if (count !== realLabel) {
          report.mutations = await installMindmapFixtureRoutes(page);
          await page.route((url) => url.pathname === `/api/episodes/${id}`, (route) => route.fulfill({ json: detail }));
        } else {
          await page.route("**/api/**", (route) => {
            if (!["GET", "HEAD"].includes(route.request().method())) {
              report.mutations.push(route.request().method());
              return route.abort();
            }
            return route.continue();
          });
        }
        const output = detail.ai.knowledge.display_output ?? detail.ai.knowledge.output;
        const expected = output.outline.map((item) => item.title);
        const chapters = output.mindmap.children.flatMap((node) => node.kind === "group" ? node.children : [node]);
        const topics = chapters.flatMap((node) => node.children || []);
        const topicNames = topics.map((node) => typeof node === "string" ? node : node.name);
        const factNames = topics.flatMap((node) => typeof node === "string" ? [] : (node.children || []).map((fact) => typeof fact === "string" ? fact : fact.name));
        report.hierarchy = { source: count === realLabel ? "published-knowledge" : "authored-fixture", runId: detail.ai.knowledge.run_id, topics: topics.length, facts: factNames.length };
        await page.goto(`${baseUrl}/dashboard/episodes/${id}?tab=summary`);
        await page.locator(".summary-outline-item").first().waitFor();
        report.summary = await page.locator(".summary-outline-copy h3").allTextContents();
        assert.deepEqual(report.summary, expected);
        if (count === realLabel) {
          assert.equal(await page.locator(".summary-lead .episode-translation-source-copy").textContent(), output.summary);
          assert.equal(await page.locator(".summary-lead").evaluate((node) => getComputedStyle(node).whiteSpace), "pre-line");
          assert.deepEqual(await page.locator(".summary-takeaway-list > li .episode-translation-source-copy").allTextContents(), output.takeaways);
          assert.deepEqual(await page.locator(".qa-answer .episode-translation-source-copy").allTextContents(), output.qa.map((item) => item.answer));
          report.reading = { summary: true, completeTakeaways: output.takeaways.length, questions: output.qa.length, paragraphs: output.summary.split(/\n\n/).length };
        }
        assert.deepEqual(await page.locator(".summary-outline-play").evaluateAll((buttons) => buttons.map((button) => button.disabled)), output.outline.map((item) => item.start_seconds == null));
        const groups = output.mindmap.children.filter((node) => node.kind === "group");
        assert.deepEqual(await page.locator(".summary-outline-group").allTextContents(), groups.map((node) => node.name));
        await page.locator(".summary-outline-toggle").first().click();
        assert.equal(await page.locator(".summary-outline-item").first().getAttribute("data-state"), "open");
        await page.locator(".summary-outline-toggle").first().click();
        await noOverflow(page);
        await page.locator(".summary-outline-list").scrollIntoViewIfNeeded();
        await page.locator(".summary-outline-list").evaluate((list) => {
          const top = document.querySelector(".workspace-tabs").getBoundingClientRect().bottom + 24;
          let owner = list.parentElement;
          while (owner && !(owner.scrollHeight > owner.clientHeight && /auto|scroll/.test(getComputedStyle(owner).overflowY))) owner = owner.parentElement;
          const delta = list.getBoundingClientRect().top - top;
          if (owner) owner.scrollTop += delta;
          else window.scrollBy(0, delta);
        });
        await page.waitForTimeout(200);
        await page.screenshot({ path: join(outputDir, `${name}-summary.png`) });
        await page.getByRole("tab", { name: "思维导图", exact: true }).click();
        await page.locator(".podcast-mindmap-outline").waitFor();
        for (const title of expected) assert.equal(await page.locator(".podcast-mindmap-outline").getByText(title, { exact: true }).count(), 1);
        for (const title of topicNames) assert.equal(await page.locator(".podcast-mindmap-outline").getByText(title, { exact: true }).count(), 1, "Parts must not hide chapter topics");
        for (const title of factNames) assert.equal(await page.locator(".podcast-mindmap-outline").getByText(title, { exact: true }).count(), 0, "authored facts start collapsed, not deleted");
        if (factNames.length) {
          const firstToggle = page.getByRole("button", { name: `展开“${topicNames[0]}”`, exact: true }).first();
          report.hierarchy.outlineMarker = await firstToggle.evaluate((node) => ({ width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height }));
          assert.deepEqual(report.hierarchy.outlineMarker, { width: 12, height: 12 }, "expandable topics must not be styled as terminal facts");
          await firstToggle.click();
          assert.equal(await page.locator(".podcast-mindmap-outline").getByText(factNames[0], { exact: true }).count(), 1);
          const fact = page.locator(".mindmap-outline-branches > li:not(.has-children)").filter({ has: page.getByText(factNames[0], { exact: true }) });
          assert.equal(await fact.locator(".mindmap-outline-marker").evaluate((node) => node.getBoundingClientRect().width), 4, "facts remain terminal dots under Parts too");
          await page.getByRole("button", { name: `收起“${topicNames[0]}”`, exact: true }).first().click();
          assert.equal(await page.locator(".podcast-mindmap-outline").getByText(factNames[0], { exact: true }).count(), 0);
          report.hierarchy.outlineDisclosure = true;
        }
        const times = [...groups.map((group) => group.timestamp), ...output.outline.map((item) => item.start_seconds)].filter((value) => value != null).sort((a, b) => a - b);
        assert.deepEqual(await page.locator(".mindmap-timestamp[data-locate-seconds]").evaluateAll((nodes) => nodes.map((node) => Number(node.dataset.locateSeconds)).sort((a, b) => a - b)), times);
        assert.equal(await page.locator("button.mindmap-timestamp:not([data-locate-seconds])").count(), 0, "unknown times must not be clickable");
        await page.locator(".mindmap-outline-toggle").first().click();
        await page.locator(".mindmap-outline-toggle").first().click();
        assert.equal(await page.evaluate(() => window.__chapterMediaCalls), 0, "disclosure must not play media");
        await noOverflow(page);
        await page.screenshot({ path: join(outputDir, `${name}-tree.png`) });
        await page.locator(".mindmap-view-switch button").nth(1).click();
        await page.locator(".markmap-node").first().waitFor();
        await page.waitForTimeout(900);
        report.nodeWidths = await page.locator(".mindmap-node-line").evaluateAll((nodes) => nodes.map((node) => ({ text: node.textContent, width: node.getBoundingClientRect().width, cssWidth: getComputedStyle(node).width })));
        assert.ok(new Set(report.nodeWidths.map((node) => Math.round(parseFloat(node.cssWidth)))).size > 1, "node width must adapt to authored content");
        for (const title of expected) assert.equal(await page.locator(".mindmap-node-line").filter({ hasText: title }).count(), 1);
        for (const title of topicNames) assert.equal(await page.locator(".podcast-mindmap-graph").getByText(title, { exact: true }).count(), 1, "default graph must show topics beneath Parts");
        for (const title of factNames) assert.equal(await page.locator(".podcast-mindmap-graph").getByText(title, { exact: true }).count(), 0);
        assert.deepEqual(await page.locator(".mindmap-node-time").evaluateAll((nodes) => nodes.map((node) => Number(node.dataset.locateSeconds)).sort((a, b) => a - b)), times);
        assert.equal(await page.locator(".mindmap-node-line").filter({ hasText: "几个小时的节目不能把上传" }).count(), 0, "renderer must not append transcript quotes");
        await page.screenshot({ path: join(outputDir, `${name}-graph.png`) });
        if (factNames.length) {
          const topicNode = page.locator(".markmap-node").filter({ has: page.getByText(topicNames[0], { exact: true }) });
          const topicCircle = topicNode.locator(":scope > circle");
          const path = await topicNode.getAttribute("data-path");
          const hitTarget = page.locator(`.mindmap-node-hit-layer circle[data-mindmap-hit-path="${path}"]`);
          assert.equal(await topicCircle.count(), 1, "topic must have a real disclosure circle");
          assert.equal(await hitTarget.count(), 1, "topic must expose its actual pointer target");
          report.hierarchy.circle = await topicCircle.evaluate((node) => ({ cursor: getComputedStyle(node).cursor, fill: getComputedStyle(node).fill, rect: node.getBoundingClientRect().toJSON() }));
          assert.equal(report.hierarchy.circle.cursor, "pointer");
          const activate = () => width < 1024 ? hitTarget.tap() : hitTarget.click();
          const checkHitAlignment = async () => {
            const [visual, target] = await Promise.all([topicCircle.boundingBox(), hitTarget.boundingBox()]);
            assert.ok(visual && target);
            assert.ok(Math.abs(visual.x + visual.width / 2 - target.x - target.width / 2) < 1, "pointer target follows node x during layout");
            assert.ok(Math.abs(visual.y + visual.height / 2 - target.y - target.height / 2) < 1, "pointer target follows node y during layout");
          };
          await checkHitAlignment();
          await activate();
          report.hierarchy.afterClick = await page.locator(".mindmap-node-line").allTextContents();
          await page.getByText(factNames[0], { exact: true }).waitFor();
          // The graph uses a 500ms layout transition. Exercise settled taps
          // here; rapid gestures are a separate interaction case.
          await page.waitForTimeout(700);
          await checkHitAlignment();
          await page.screenshot({ path: join(outputDir, `${name}-graph-expanded.png`) });
          await activate();
          await page.getByText(factNames[0], { exact: true }).waitFor({ state: "detached" });
          await page.waitForTimeout(700);
          await checkHitAlignment();
          await activate();
          await page.getByText(factNames[0], { exact: true }).waitFor();
          await page.waitForTimeout(700);
          await checkHitAlignment();
          await activate();
          await page.getByText(factNames[0], { exact: true }).waitFor({ state: "detached" });
          report.hierarchy.graphDisclosure = true;
        }
        assert.equal(await page.evaluate(() => window.__chapterMediaCalls), 0, "topic disclosure must not play media");
        if (count === realLabel) {
          await page.getByRole("tab", { name: "关键词", exact: true }).click();
          await page.locator(".episode-keyword-item").first().waitFor();
          assert.deepEqual(await page.locator(".episode-keyword-description .episode-translation-source-copy").allTextContents(), output.keywords.map((item) => item.explanation));
          await noOverflow(page);
          await page.screenshot({ path: join(outputDir, `${name}-keywords.png`) });
          await page.getByRole("tab", { name: "高亮", exact: true }).click();
          await page.locator(".episode-highlight-card").first().waitFor();
          assert.deepEqual(await page.locator(".episode-highlight-card blockquote .episode-translation-source-copy").allTextContents(), output.highlights.map((item) => item.text));
          await noOverflow(page);
          await page.screenshot({ path: join(outputDir, `${name}-highlights.png`) });
          report.reading.keywords = output.keywords.length;
          report.reading.highlights = output.highlights.length;
        }
        assert.deepEqual(report.errors, []);
        assert.deepEqual(report.mutations, []);
        report.passed = true;
      } catch (error) { report.failure = error.message; }
      reports.push(report);
      await context.close();
      writeFileSync(join(outputDir, "report.json"), JSON.stringify(reports, null, 2));
      console.log(JSON.stringify({ name, passed: Boolean(report.passed), failure: report.failure }));
    }
  }
} finally { await browser.close(); }
writeFileSync(join(outputDir, "report.json"), JSON.stringify(reports, null, 2));
console.log(JSON.stringify({ outputDir, passed: reports.filter((item) => item.passed).length, total: reports.length, failures: reports.filter((item) => !item.passed) }, null, 2));
if (reports.some((item) => !item.passed)) process.exitCode = 1;
