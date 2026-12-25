#!/usr/bin/env node

// Per-tab scroll memory for the episode workspace, replayed against the exact
// protocol measured on the reference (see workspace-tab-scroll.ts):
//
//   S = scroll position at which the sticky tab bar sticks
//   with memory:    target = current >= S ? max(saved, S) : saved
//   without memory: target = min(current, S)        (saved 0 counts as none)
//
// The reference numbers at 1440x560 were T1 250->205->250, T2 100->205,
// 500->205, ->500, T3 0->500, X1 50->50, 30->50, X2 240->205, C2 180->180.
// Absolute values differ per layout, so every expectation is derived from the
// measured S of the page under test and compared with a 1px tolerance.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { installMindmapFixtureRoutes, mindmapFixtureEpisode } from "./mindmap-browser-fixture.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const labRoot = resolve(scriptDir, "..");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const browserPath = process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const runStamp = new Date().toISOString().replace(/[:.]/g, "-");
const outputDir = join(labRoot, "artifacts", `${runStamp}-episode-tab-memory-matrix`);

const viewports = [
  // Heights are deliberately short so the fixture's Mindmap tab (the shortest
  // tab) can scroll past the sticky threshold; the rule is height-independent.
  { name: "phone-390", width: 390, height: 480, hasTouch: true },
  { name: "tablet-768", width: 768, height: 600, hasTouch: true },
  { name: "desktop-1440", width: 1440, height: 560, hasTouch: false },
];

async function settle(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
  });
  await page.waitForTimeout(120);
}

async function readState(page) {
  return page.evaluate(() => {
    const nav = document.querySelector(".episode-sticky-nav");
    const content = nav?.nextElementSibling;
    const stickyTop = nav ? Number.parseFloat(getComputedStyle(nav).top) : Number.NaN;
    const threshold = nav && content
      ? Math.round(content.getBoundingClientRect().top + window.scrollY - nav.getBoundingClientRect().height - stickyTop)
      : null;
    return {
      scrollY: Math.round(window.scrollY),
      maxScroll: Math.max(0, document.documentElement.scrollHeight - window.innerHeight),
      navTop: nav ? Math.round(nav.getBoundingClientRect().top) : null,
      stuck: nav ? nav.getBoundingClientRect().top <= stickyTop + 0.5 : null,
      threshold,
      tab: document.querySelector(".workspace-tabs [role='tab'][aria-selected='true']")?.textContent?.trim() || null,
    };
  });
}

async function scrollTo(page, top) {
  await page.evaluate((value) => window.scrollTo({ top: value, behavior: "auto" }), top);
  await page.waitForTimeout(160);
  return (await readState(page)).scrollY;
}

async function switchTab(page, label) {
  await page.locator(".workspace-tabs [role='tab']", { hasText: label }).first().click();
  await page.waitForFunction((expected) => document.querySelector(".workspace-tabs [role='tab'][aria-selected='true']")?.textContent?.includes(expected), label, { timeout: 10_000 });
  await settle(page);
  await page.waitForTimeout(250);
  return readState(page);
}

function expectScroll(failures, label, actual, expected, maxScroll) {
  const clamped = Math.min(Math.max(0, expected), Math.max(0, maxScroll));
  if (Math.abs(actual - clamped) > 1) failures.push(`${label}: scrollY ${actual}, expected ${clamped}`);
}

async function runViewport(browser, episode, viewport) {
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1, hasTouch: viewport.hasTouch, reducedMotion: "reduce", colorScheme: "light" });
  await context.addInitScript(() => {
    localStorage.setItem("shengzhi-locale", "zh");
    localStorage.setItem("shengzhi-theme", "light");
    localStorage.setItem("shengzhi-content-size", "m");
    localStorage.setItem("pnlab-mindmap-view", "graph");
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const forbiddenRequests = await installMindmapFixtureRoutes(page);
  const failures = [];
  const runtimeErrors = [];
  const steps = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  const record = (label, state, expected) => { steps.push({ label, ...state, expected }); return state; };
  try {
    await page.goto(`${baseUrl}/dashboard/episodes/${episode.id}?tab=mindmap`, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await page.locator(".podcast-mindmap").waitFor({ state: "visible", timeout: 15_000 });
    const initial = await readState(page);
    const S = initial.threshold;
    if (!Number.isFinite(S) || S <= 0) throw new Error(`sticky threshold could not be measured: ${JSON.stringify(initial)}`);
    // Confirm the measured threshold is where the tab bar really sticks.
    await scrollTo(page, Math.max(0, S - 12));
    const justBefore = await readState(page);
    await scrollTo(page, S + 6);
    const justAfter = await readState(page);
    if (justBefore.stuck || !justAfter.stuck) failures.push(`threshold ${S} does not match the sticky nav: ${JSON.stringify({ justBefore, justAfter })}`);
    const mindmapMax = initial.maxScroll;
    if (mindmapMax < S + 20) failures.push(`Mindmap tab cannot scroll past the sticky threshold at this viewport (maxScroll ${mindmapMax}, S ${S})`);

    // Reset both tabs to top so neither carries memory.
    await scrollTo(page, 0);
    await switchTab(page, "摘要");
    await scrollTo(page, 0);
    await switchTab(page, "思维导图");

    // C2: no memory on the target, header not yet stuck -> keep current.
    await scrollTo(page, Math.max(0, S - 25));
    const c2 = record("C2 Mindmap@S-25 -> Summary(no memory)", await switchTab(page, "摘要"), Math.max(0, S - 25));
    expectScroll(failures, "C2", c2.scrollY, Math.max(0, S - 25), c2.maxScroll);
    const backFromC2 = record("C2 back -> Mindmap(saved S-25)", await switchTab(page, "思维导图"), Math.max(0, S - 25));
    expectScroll(failures, "C2 back", backFromC2.scrollY, Math.max(0, S - 25), backFromC2.maxScroll);

    // T1: current above S, target has no memory -> min(current, S); returning restores exactly.
    await scrollTo(page, 0);
    await switchTab(page, "摘要");
    await scrollTo(page, 0);
    await switchTab(page, "思维导图");
    const t1Start = await scrollTo(page, S + 45);
    const t1a = record("T1 Mindmap@S+45 -> Summary(no memory)", await switchTab(page, "摘要"), S);
    expectScroll(failures, "T1 -> Summary", t1a.scrollY, S, t1a.maxScroll);
    const t1b = record("T1 -> Mindmap(saved S+45)", await switchTab(page, "思维导图"), t1Start);
    expectScroll(failures, "T1 -> Mindmap", t1b.scrollY, t1Start, t1b.maxScroll);

    // T2: leaving below S with a deep saved target restores exactly; coming back
    // from a stuck header clamps the shallow memory up to S.
    await scrollTo(page, Math.max(0, S - 105));
    const t2a = record("T2 Mindmap@S-105 -> Summary(saved S)", await switchTab(page, "摘要"), S);
    expectScroll(failures, "T2 -> Summary", t2a.scrollY, S, t2a.maxScroll);
    const deep = await scrollTo(page, S + 295);
    const t2b = record("T2 Summary@deep -> Mindmap(saved S-105)", await switchTab(page, "思维导图"), S);
    expectScroll(failures, "T2 -> Mindmap", t2b.scrollY, S, t2b.maxScroll);
    const t2c = record("T2 -> Summary(saved deep)", await switchTab(page, "摘要"), deep);
    expectScroll(failures, "T2 -> Summary again", t2c.scrollY, deep, t2c.maxScroll);

    // T3: leaving from the very top restores the deep memory exactly.
    await switchTab(page, "思维导图");
    await scrollTo(page, 0);
    const t3 = record("T3 Mindmap@0 -> Summary(saved deep)", await switchTab(page, "摘要"), deep);
    expectScroll(failures, "T3 -> Summary", t3.scrollY, deep, t3.maxScroll);

    // X1: both sides below S -> exact restore; saved 0 counts as no memory.
    await scrollTo(page, 0);
    await switchTab(page, "思维导图");
    await scrollTo(page, 0);
    await switchTab(page, "摘要");
    await scrollTo(page, 0);
    await switchTab(page, "思维导图");
    await scrollTo(page, 50);
    const x1a = record("X1 Mindmap@50 -> Summary(saved 0)", await switchTab(page, "摘要"), 50);
    expectScroll(failures, "X1 -> Summary", x1a.scrollY, 50, x1a.maxScroll);
    await scrollTo(page, 30);
    const x1b = record("X1 Summary@30 -> Mindmap(saved 50)", await switchTab(page, "思维导图"), 50);
    expectScroll(failures, "X1 -> Mindmap", x1b.scrollY, 50, x1b.maxScroll);

    // X2: stuck header, shallow memory on the target -> S.
    await scrollTo(page, S + 35);
    const x2 = record("X2 Mindmap@S+35 -> Summary(saved 30)", await switchTab(page, "摘要"), S);
    expectScroll(failures, "X2 -> Summary", x2.scrollY, S, x2.maxScroll);

    // Tab switches must never reset to the top when the page was scrolled.
    if (steps.some((step) => step.expected > 0 && step.scrollY === 0)) failures.push("a tab switch reset the page to the top");

    if (runtimeErrors.length) failures.push(`runtime errors: ${runtimeErrors.join(" | ")}`);
    if (forbiddenRequests.length) failures.push(`unexpected API mutations: ${forbiddenRequests.join(" | ")}`);
    return { viewport, threshold: S, steps, runtimeErrors, forbiddenRequests, failures };
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
    return { viewport, steps, runtimeErrors, forbiddenRequests, failures };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: browserPath });
const episode = mindmapFixtureEpisode;
const results = [];
for (const viewport of viewports) {
  console.log(`[episode-tab-memory] ${viewport.name}`);
  results.push(await runViewport(browser, episode, viewport));
}
await browser.close();
const failures = results.flatMap((result) => result.failures.map((failure) => `${result.viewport.name}: ${failure}`));
const report = { baseUrl, episode, viewports, results, failures };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ outputDir, viewports: results.length, thresholds: results.map((result) => `${result.viewport.name}=${result.threshold}`), failures }, null, 2));
if (failures.length) process.exitCode = 1;
