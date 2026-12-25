#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { installMindmapFixtureRoutes, mindmapFixtureEpisode } from "./mindmap-browser-fixture.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const labRoot = resolve(scriptDir, "..");
const artifactRoot = join(labRoot, "artifacts");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const browserPath = process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const runStamp = new Date().toISOString().replace(/[:.]/g, "-");
const outputDir = join(artifactRoot, `${runStamp}-mindmap-canvas-matrix`);

const viewports = [
  { name: "phone-320", width: 320, height: 720 },
  { name: "phone-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "desktop-1024", width: 1024, height: 900 },
  { name: "desktop-1440", width: 1440, height: 1000 },
];

const themes = [
  { name: "light", colorScheme: "light", canvas: "rgb(251, 250, 247)", text: "rgb(52, 48, 61)", muted: "rgb(104, 100, 114)", timeBackground: "rgba(246, 243, 236, 0.8)" },
  { name: "dark", colorScheme: "dark", canvas: "rgb(17, 16, 24)", text: "rgb(184, 177, 196)", muted: "rgb(184, 177, 196)", timeBackground: "rgba(32, 28, 41, 0.8)" },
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

async function installMediaAudit(context) {
  await context.addInitScript(() => {
    const audit = { playCalls: 0, pauseCalls: 0, currentTimeWrites: [] };
    Object.defineProperty(window, "__mindmapMediaAudit", { value: audit, configurable: true });
    const prototype = HTMLMediaElement.prototype;
    const originalPlay = prototype.play;
    const originalPause = prototype.pause;
    prototype.play = function auditedPlay(...args) {
      audit.playCalls += 1;
      return originalPlay.apply(this, args);
    };
    prototype.pause = function auditedPause(...args) {
      audit.pauseCalls += 1;
      return originalPause.apply(this, args);
    };
    const currentTime = Object.getOwnPropertyDescriptor(prototype, "currentTime");
    if (currentTime?.get && currentTime.set && currentTime.configurable) {
      Object.defineProperty(prototype, "currentTime", {
        ...currentTime,
        set(value) {
          audit.currentTimeWrites.push(Number(value));
          currentTime.set.call(this, value);
        },
      });
    }
  });
}

async function readMediaState(page) {
  return page.evaluate(() => ({
    audit: {
      playCalls: window.__mindmapMediaAudit?.playCalls || 0,
      pauseCalls: window.__mindmapMediaAudit?.pauseCalls || 0,
      currentTimeWrites: [...(window.__mindmapMediaAudit?.currentTimeWrites || [])],
    },
    media: [...document.querySelectorAll("audio,video")].map((media) => ({
      tag: media.tagName.toLowerCase(),
      paused: media.paused,
      currentTime: Number(media.currentTime.toFixed(3)),
      readyState: media.readyState,
      duration: Number.isFinite(media.duration) ? Number(media.duration.toFixed(3)) : null,
    })),
  }));
}

function assertMediaStateUnchanged(before, after, label, failures) {
  if (after.audit.playCalls !== before.audit.playCalls) failures.push(`${label} called media.play(): ${JSON.stringify({ before, after })}`);
  if (after.audit.pauseCalls !== before.audit.pauseCalls) failures.push(`${label} called media.pause(): ${JSON.stringify({ before, after })}`);
  if (after.audit.currentTimeWrites.length !== before.audit.currentTimeWrites.length) failures.push(`${label} wrote media.currentTime: ${JSON.stringify({ before, after })}`);
  if (after.media.length !== before.media.length) failures.push(`${label} changed the mounted media set: ${JSON.stringify({ before, after })}`);
  before.media.forEach((media, index) => {
    const next = after.media[index];
    if (!next || next.paused !== media.paused || Math.abs(next.currentTime - media.currentTime) > 0.05) {
      failures.push(`${label} changed media playback state: ${JSON.stringify({ before: media, after: next })}`);
    }
  });
}

async function readDisclosureState(branch) {
  return branch.evaluate((element) => {
    const row = element.querySelector(":scope > .mindmap-outline-row")
      || element.querySelector(":scope > .mindmap-outline-child-shell > .mindmap-outline-node-clip > .mindmap-outline-row");
    const label = row?.querySelector(".mindmap-outline-node-label[aria-expanded]");
    const subtree = element.querySelector(":scope > .mindmap-outline-branches")
      || element.querySelector(":scope > .mindmap-outline-child-shell > .mindmap-outline-node-clip > .mindmap-outline-branches");
    const animations = document.getAnimations().filter((animation) => {
      const target = animation.effect?.target;
      return target instanceof Element && Boolean(target.closest(".podcast-mindmap-outline"));
    });
    const marker = row?.querySelector(".mindmap-outline-marker");
    const outline = element.closest(".podcast-mindmap-outline");
    const content = outline?.closest(".workspace-content-mindmap");
    return {
      expanded: label?.getAttribute("aria-expanded") || null,
      subtreeCount: subtree ? 1 : 0,
      childCount: subtree?.children.length || 0,
      animationCount: animations.length,
      markerBackground: marker ? getComputedStyle(marker).backgroundColor : "",
      canvasBackground: content ? getComputedStyle(content).backgroundColor : "",
    };
  });
}

async function sampleDisclosureToggle(page, branch, trigger, closing) {
  const before = await readDisclosureState(branch);
  await trigger.click();
  const immediate = await readDisclosureState(branch);
  await page.evaluate(() => new Promise((resolveFrame) => requestAnimationFrame(resolveFrame)));
  const nextFrame = await readDisclosureState(branch);
  return { closing, before, immediate, nextFrame };
}

async function openMindmap(page, episode, mode = "graph") {
  await page.goto(`${baseUrl}/dashboard/episodes/${episode.id}?tab=mindmap`, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await settle(page);
  await page.locator(".podcast-mindmap").waitFor({ state: "visible", timeout: 15_000 });
  const viewTabs = page.locator(".mindmap-view-switch [role='tab']");
  await viewTabs.nth(mode === "outline" ? 0 : 1).click();
  if (mode === "graph") {
    await page.locator(".podcast-mindmap-graph").waitFor({ state: "visible", timeout: 15_000 });
    await page.waitForFunction(() => document.querySelector(".podcast-mindmap-graph")?.getAttribute("aria-busy") === "false", null, { timeout: 15_000 });
  } else {
    await page.locator(".podcast-mindmap-outline").waitFor({ state: "visible", timeout: 15_000 });
  }
}

async function readLocateOutcome(page) {
  return page.evaluate(() => {
    const blocks = [...document.querySelectorAll(".workspace-side-panel .transcript-visual-block.located")];
    const block = blocks[0];
    const targetId = block?.getAttribute("data-located-sentence-id") || "";
    const targetPresent = Boolean(block && [...block.querySelectorAll("[data-transcript-id], [data-transcript-translation-id]")].some((node) => (
      node.getAttribute("data-transcript-id") === targetId || node.getAttribute("data-transcript-translation-id") === targetId
    )));
    return {
      split: Boolean(document.querySelector(".episode-layout.is-split .workspace-side-panel")),
      selectedTab: document.querySelector(".workspace-tabs button[aria-selected='true']")?.textContent?.trim() || "",
      url: window.location.href,
      locatedCount: blocks.length,
      locatedId: targetId,
      locatedText: block?.textContent?.trim() || "",
      targetPresent,
    };
  });
}

async function runInteractionContract(browser, episode) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1, hasTouch: false, reducedMotion: "no-preference", colorScheme: "light" });
  await installMediaAudit(context);
  await context.addInitScript(() => {
    localStorage.setItem("shengzhi-locale", "zh");
    localStorage.setItem("shengzhi-theme", "light");
    localStorage.setItem("shengzhi-content-size", "m");
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const forbiddenRequests = await installMindmapFixtureRoutes(page);
  const failures = [];
  const runtimeErrors = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  const report = {};
  try {
    console.log("[mindmap-interaction] graph text");
    await openMindmap(page, episode, "graph");
    const graphText = page.locator(".podcast-mindmap-graph .mindmap-node-line:not(.is-translation)").first();
    const graphTextBefore = await readMediaState(page);
    await graphText.click();
    await page.waitForTimeout(80);
    const graphTextAfter = await readMediaState(page);
    assertMediaStateUnchanged(graphTextBefore, graphTextAfter, "Graph node text click", failures);
    if (await page.locator(".episode-layout.is-split").count()) failures.push("Graph node text click opened a split workspace");
    if (new URL(page.url()).searchParams.has("layout")) failures.push(`Graph node text click changed the layout URL: ${page.url()}`);
    const selectionBefore = await page.evaluate(() => ({
      transform: document.querySelector(".podcast-mindmap-graph > g")?.getAttribute("transform") || "",
      folded: document.querySelectorAll(".podcast-mindmap-graph .markmap-node.markmap-fold").length,
    }));
    const textBox = await graphText.boundingBox();
    if (!textBox || textBox.width < 4) {
      failures.push("Graph node text has no native selection target");
    } else {
      await page.mouse.move(textBox.x + 2, textBox.y + textBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(textBox.x + textBox.width - 2, textBox.y + textBox.height / 2, { steps: 12 });
      await page.mouse.up();
    }
    await page.waitForTimeout(80);
    const selectionAfter = await page.evaluate(() => ({
      text: window.getSelection()?.toString().trim() || "",
      transform: document.querySelector(".podcast-mindmap-graph > g")?.getAttribute("transform") || "",
      folded: document.querySelectorAll(".podcast-mindmap-graph .markmap-node.markmap-fold").length,
    }));
    const graphSelectionAfter = await readMediaState(page);
    assertMediaStateUnchanged(graphTextAfter, graphSelectionAfter, "Graph text drag selection", failures);
    if (!selectionAfter.text) failures.push(`Graph text drag did not create a native Selection: ${JSON.stringify(selectionAfter)}`);
    if (selectionAfter.transform !== selectionBefore.transform || selectionAfter.folded !== selectionBefore.folded) failures.push(`Graph text drag panned or folded the map: ${JSON.stringify({ before: selectionBefore, after: selectionAfter })}`);
    if (await page.locator(".episode-layout.is-split").count()) failures.push("Graph text drag selection opened a split workspace");
    report.graphText = { before: graphTextBefore, after: graphTextAfter, selectionBefore, selectionAfter, afterSelection: graphSelectionAfter };
    await page.evaluate(() => window.getSelection()?.removeAllRanges());

    console.log("[mindmap-interaction] graph locate");
    await openMindmap(page, episode, "graph");
    const graphLocate = page.locator(".podcast-mindmap-graph .mindmap-node-time[data-locate-seconds]").first();
    const graphLocateSeconds = Number(await graphLocate.getAttribute("data-locate-seconds"));
    const graphLocateBefore = await readMediaState(page);
    await graphLocate.click();
    await page.locator(".episode-layout.is-split .workspace-side-panel").waitFor({ state: "visible", timeout: 10_000 });
    await page.locator(".workspace-side-panel .transcript-visual-block.located").waitFor({ state: "visible", timeout: 10_000 });
    await page.waitForFunction(() => new URL(window.location.href).searchParams.get("layout") === "transcript", null, { timeout: 3_000 }).catch(() => {});
    const graphLocated = await readLocateOutcome(page);
    const graphLocateAfter = await readMediaState(page);
    assertMediaStateUnchanged(graphLocateBefore, graphLocateAfter, "Graph timestamp Locate", failures);
    if (!graphLocated.split || !/思维导图|Mindmap/.test(graphLocated.selectedTab) || new URL(graphLocated.url).searchParams.get("layout") !== "transcript") failures.push(`Graph Locate did not preserve Mindmap while opening Transcript split: ${JSON.stringify(graphLocated)}`);
    if (graphLocated.locatedCount !== 1 || !graphLocated.locatedId || !graphLocated.targetPresent) failures.push(`Graph Locate did not focus one transcript visual block: ${JSON.stringify(graphLocated)}`);
    report.graphLocate = { seconds: graphLocateSeconds, before: graphLocateBefore, after: graphLocateAfter, outcome: graphLocated };

    console.log("[mindmap-interaction] outline motion");
    await openMindmap(page, episode, "outline");
    const topBranch = page.locator(".podcast-mindmap-outline > ol > li").first();
    const topLabel = topBranch.locator(":scope > .mindmap-outline-row .mindmap-outline-top-label");
    const outlineTextBefore = await readMediaState(page);
    const collapse = await sampleDisclosureToggle(page, topBranch, topLabel, true);
    assertDisclosureToggle(collapse, "Outline collapse", failures);
    const outlineTextAfterCollapse = await readMediaState(page);
    assertMediaStateUnchanged(outlineTextBefore, outlineTextAfterCollapse, "Outline node text collapse", failures);
    if (await page.locator(".episode-layout.is-split").count()) failures.push("Outline node text click opened a split workspace");
    const expand = await sampleDisclosureToggle(page, topBranch, topLabel, false);
    assertDisclosureToggle(expand, "Outline expand", failures);
    const outlineTextAfterExpand = await readMediaState(page);
    assertMediaStateUnchanged(outlineTextAfterCollapse, outlineTextAfterExpand, "Outline node text expand", failures);
    report.outlineMotion = { collapse, expand, before: outlineTextBefore, afterCollapse: outlineTextAfterCollapse, afterExpand: outlineTextAfterExpand };

    console.log("[mindmap-interaction] outline nested marker");
    const nestedBranch = page.locator(".mindmap-outline-branches[data-depth='0'] > li.has-children").first();
    const nestedMarker = nestedBranch.locator(":scope > .mindmap-outline-child-shell > .mindmap-outline-node-clip > .mindmap-outline-row .mindmap-outline-toggle");
    const nestedMarkerBefore = await readMediaState(page);
    const nestedExpand = await sampleDisclosureToggle(page, nestedBranch, nestedMarker, false);
    assertDisclosureToggle(nestedExpand, "Outline nested marker expand", failures);
    const nestedMarkerAfterExpand = await readMediaState(page);
    assertMediaStateUnchanged(nestedMarkerBefore, nestedMarkerAfterExpand, "Outline nested marker expand", failures);
    const nestedCollapse = await sampleDisclosureToggle(page, nestedBranch, nestedMarker, true);
    assertDisclosureToggle(nestedCollapse, "Outline nested marker collapse", failures);
    const nestedMarkerAfterCollapse = await readMediaState(page);
    assertMediaStateUnchanged(nestedMarkerAfterExpand, nestedMarkerAfterCollapse, "Outline nested marker collapse", failures);
    report.outlineNestedMarker = { expand: nestedExpand, collapse: nestedCollapse, before: nestedMarkerBefore, afterExpand: nestedMarkerAfterExpand, afterCollapse: nestedMarkerAfterCollapse };

    console.log("[mindmap-interaction] outline locate");
    const outlineLocate = page.locator(".podcast-mindmap-outline .mindmap-timestamp[data-locate-seconds]").first();
    const outlineLocateSeconds = Number(await outlineLocate.getAttribute("data-locate-seconds"));
    const outlineLocateBefore = await readMediaState(page);
    await outlineLocate.click();
    await page.locator(".episode-layout.is-split .workspace-side-panel").waitFor({ state: "visible", timeout: 10_000 });
    await page.locator(".workspace-side-panel .transcript-visual-block.located").waitFor({ state: "visible", timeout: 10_000 });
    await page.waitForFunction(() => new URL(window.location.href).searchParams.get("layout") === "transcript", null, { timeout: 3_000 }).catch(() => {});
    const outlineLocated = await readLocateOutcome(page);
    const outlineLocateAfter = await readMediaState(page);
    assertMediaStateUnchanged(outlineLocateBefore, outlineLocateAfter, "Outline timestamp Locate", failures);
    if (!outlineLocated.split || !/思维导图|Mindmap/.test(outlineLocated.selectedTab) || new URL(outlineLocated.url).searchParams.get("layout") !== "transcript") failures.push(`Outline Locate did not preserve Mindmap while opening Transcript split: ${JSON.stringify(outlineLocated)}`);
    if (outlineLocated.locatedCount !== 1 || !outlineLocated.locatedId || !outlineLocated.targetPresent) failures.push(`Outline Locate did not focus one transcript visual block: ${JSON.stringify(outlineLocated)}`);
    report.outlineLocate = { seconds: outlineLocateSeconds, before: outlineLocateBefore, after: outlineLocateAfter, outcome: outlineLocated };

    // Reveal timing needs a motion-enabled context, which only this contract
    // has (the per-viewport runs use reducedMotion: "reduce" for deterministic
    // geometry, so their reveal metrics legitimately read frames=1).
    // Reference (real pointer clicks, Outline -> Graph): fresh svg.markmap,
    // t=47ms scale 1.00002 -> t=555ms fitted; Summary -> Mindmap replays the
    // same curve; the Outline/Graph choice is remembered across both.
    console.log("[mindmap-interaction] reveal timing and view memory");
    await openMindmap(page, episode, "graph");
    const viewTabs = page.locator(".mindmap-view-switch [role='tab']");
    const settledTransform = await page.evaluate(() => document.querySelector(".podcast-mindmap-graph > g")?.getAttribute("transform") || null);
    await viewTabs.nth(0).click();
    await page.locator(".podcast-mindmap-outline").waitFor({ state: "visible", timeout: 10_000 });
    if (await page.locator(".podcast-mindmap-graph").count()) failures.push("Outline keeps the Graph SVG in the DOM; the reference unmounts it");
    const recordReveal = () => page.evaluate(() => {
      window.__mindmapRevealFrames = [];
      const startedAt = performance.now();
      let last = null;
      const tick = () => {
        const transform = document.querySelector(".podcast-mindmap-graph > g")?.getAttribute("transform") || null;
        if (transform !== last) { window.__mindmapRevealFrames.push({ t: Math.round(performance.now() - startedAt), transform }); last = transform; }
        if (performance.now() - startedAt < 2200) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const readReveal = async () => {
      const frames = (await page.evaluate(() => window.__mindmapRevealFrames || [])).filter((frame) => frame.transform);
      const firstScale = frames.length ? Number(frames[0].transform.match(/scale\(([-+\d.eE]+)\)/)?.[1]) : Number.NaN;
      return { frames: frames.length, firstScale, spanMs: frames.length > 1 ? frames[frames.length - 1].t - frames[0].t : 0, first: frames[0]?.transform || null, last: frames[frames.length - 1]?.transform || null };
    };
    const assertReveal = (reveal, label) => {
      if (reveal.frames < 6) failures.push(`${label} did not animate the reveal: ${JSON.stringify(reveal)}`);
      if (!(Math.abs(reveal.firstScale - 1) < 0.05)) failures.push(`${label} reveal did not start from identity: ${reveal.first}`);
      if (reveal.spanMs < 300 || reveal.spanMs > 900) failures.push(`${label} reveal span ${reveal.spanMs}ms is outside the reference's ~500ms transition`);
      if (reveal.last !== settledTransform) failures.push(`${label} settled on a different transform: ${JSON.stringify({ before: settledTransform, after: reveal.last })}`);
    };
    await recordReveal();
    await viewTabs.nth(1).click();
    await page.waitForFunction(() => document.querySelector(".podcast-mindmap-graph")?.getAttribute("aria-busy") === "false", null, { timeout: 15_000 });
    await page.waitForTimeout(1200);
    const outlineToGraph = await readReveal();
    assertReveal(outlineToGraph, "Outline -> Graph");
    if (await page.locator(".mindmap-loading:not(.mindmap-error)").count()) failures.push("Outline -> Graph mounted a loading placeholder");

    // View memory: the choice survives leaving the tab and a reload.
    await viewTabs.nth(0).click();
    await page.locator(".podcast-mindmap-outline").waitFor({ state: "visible", timeout: 10_000 });
    const storedPreference = await page.evaluate(() => localStorage.getItem("pnlab-mindmap-view"));
    if (storedPreference !== "outline") failures.push(`Outline choice was not persisted: ${storedPreference}`);
    const workspaceTabs = page.locator(".workspace-tabs [role='tab']");
    await workspaceTabs.nth(0).click();
    await page.waitForFunction(() => !document.querySelector(".podcast-mindmap"), null, { timeout: 10_000 });
    await workspaceTabs.filter({ hasText: /思维导图|Mindmap/ }).first().click();
    await page.locator(".podcast-mindmap").waitFor({ state: "visible", timeout: 10_000 });
    const rememberedAfterTab = await page.evaluate(() => document.querySelector(".mindmap-view-switch [role='tab'][aria-selected='true']")?.getAttribute("aria-label") || null);
    if (!/大纲|outline/i.test(rememberedAfterTab || "")) failures.push(`Returning to the Mindmap tab forgot the Outline choice: ${rememberedAfterTab}`);
    await page.waitForURL((url) => url.searchParams.get("tab") === "mindmap");
    await page.reload({ waitUntil: "domcontentloaded" });
    await settle(page);
    await page.locator(".podcast-mindmap").waitFor({ state: "visible", timeout: 15_000 });
    const rememberedAfterReload = await page.evaluate(() => document.querySelector(".mindmap-view-switch [role='tab'][aria-selected='true']")?.getAttribute("aria-label") || null);
    if (!/大纲|outline/i.test(rememberedAfterReload || "")) failures.push(`Reload forgot the Outline choice: ${rememberedAfterReload}`);

    // Summary -> Mindmap (Graph) replays the same reveal on a fresh mount.
    await viewTabs.nth(1).click();
    await page.waitForFunction(() => document.querySelector(".podcast-mindmap-graph")?.getAttribute("aria-busy") === "false", null, { timeout: 15_000 });
    await workspaceTabs.nth(0).click();
    await page.waitForFunction(() => !document.querySelector(".podcast-mindmap"), null, { timeout: 10_000 });
    await recordReveal();
    await workspaceTabs.filter({ hasText: /思维导图|Mindmap/ }).first().click();
    await page.waitForFunction(() => document.querySelector(".podcast-mindmap-graph")?.getAttribute("aria-busy") === "false", null, { timeout: 15_000 });
    await page.waitForTimeout(1200);
    const summaryToMindmap = await readReveal();
    assertReveal(summaryToMindmap, "Summary -> Mindmap");
    report.reveal = { outlineToGraph, summaryToMindmap, rememberedAfterTab, rememberedAfterReload, storedPreference };

    if (runtimeErrors.length) failures.push(`interaction runtime errors: ${runtimeErrors.join(" | ")}`);
    if (forbiddenRequests.length) failures.push(`interaction unexpected API mutations: ${forbiddenRequests.join(" | ")}`);
    return { ...report, runtimeErrors, forbiddenRequests, failures };
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
    return { ...report, runtimeErrors, forbiddenRequests, failures };
  } finally {
    await context.close();
  }
}

function assertDisclosureToggle(transition, label, failures) {
  const expectedBefore = transition.closing ? "true" : "false";
  const expectedAfter = transition.closing ? "false" : "true";
  const expectedSubtree = transition.closing ? 0 : 1;
  if (transition.before.expanded !== expectedBefore) failures.push(`${label} began in the wrong state: ${JSON.stringify(transition)}`);
  for (const [phase, state] of [["immediate", transition.immediate], ["next-frame", transition.nextFrame]]) {
    if (state.expanded !== expectedAfter || state.subtreeCount !== expectedSubtree || state.animationCount !== 0) failures.push(`${label} ${phase} state is not the reference instant disclosure: ${JSON.stringify(state)}`);
    if (transition.closing && state.markerBackground === state.canvasBackground) failures.push(`${label} ${phase} marker did not fill when closed: ${JSON.stringify(state)}`);
    if (!transition.closing && state.markerBackground !== state.canvasBackground) failures.push(`${label} ${phase} marker did not return hollow when open: ${JSON.stringify(state)}`);
  }
}

function rect(element) {
  if (!element) return null;
  const value = element.getBoundingClientRect();
  return { x: +value.x.toFixed(2), y: +value.y.toFixed(2), width: +value.width.toFixed(2), height: +value.height.toFixed(2), right: +value.right.toFixed(2), bottom: +value.bottom.toFixed(2) };
}

async function readCanvas(page) {
  return page.evaluate(() => {
    const getRect = (element) => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return { x: +value.x.toFixed(2), y: +value.y.toFixed(2), width: +value.width.toFixed(2), height: +value.height.toFixed(2), right: +value.right.toFixed(2), bottom: +value.bottom.toFixed(2) };
    };
    const visible = (element) => {
      if (!element) return false;
      const style = getComputedStyle(element);
      const value = element.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0 && value.width > 0 && value.height > 0;
    };
    const root = document.querySelector(".podcast-mindmap");
    const content = root?.closest(".workspace-content-mindmap");
    const workspace = root?.closest(".episode-workspace");
    const related = document.querySelector(".related-episodes");
    const relatedHeading = related?.querySelector(".related-heading");
    const relatedTrack = related?.querySelector(".related-episodes-track");
    const graph = document.querySelector("svg.podcast-mindmap-graph");
    const svg = graph;
    const container = graph?.querySelector(":scope > g");
    const transform = container?.getAttribute("transform") || "";
    const scale = Number.parseFloat(transform.match(/scale\(([-+\d.eE]+)\)/)?.[1] || "NaN");
    const outline = document.querySelector(".podcast-mindmap-outline");
    const firstBranch = outline?.querySelector(":scope > ol > li");
    const firstTopLabel = outline?.querySelector(":scope > ol > li .mindmap-outline-top-label");
    const firstTopTitle = firstTopLabel?.querySelector(".mindmap-outline-label-line");
    const firstTopic = firstTopLabel?.closest(".mindmap-outline-topic");
    const firstLeaf = outline?.querySelector(".mindmap-outline-branches[data-depth='1'] .mindmap-outline-node-label")
      || outline?.querySelector(".mindmap-outline-branches .mindmap-outline-node-label");
    const firstRow = outline?.querySelector(":scope > ol > li .mindmap-outline-row");
    const firstMarkerColumn = firstRow?.querySelector(".mindmap-outline-marker-column");
    const firstMarkerSpacer = firstRow?.querySelector(".mindmap-outline-marker-spacer");
    const firstChildShell = outline?.querySelector(".mindmap-outline-child-shell");
    const outlineTimestamp = outline?.querySelector(".mindmap-timestamp");
    const topMarker = outline?.querySelector(":scope > ol > li .mindmap-outline-marker");
    const childMarker = outline?.querySelector(".mindmap-outline-branches[data-depth='0'] > li.has-children > .mindmap-outline-child-shell > .mindmap-outline-node-clip > .mindmap-outline-row .mindmap-outline-marker");
    const terminalMarker = outline?.querySelector(".mindmap-outline-branches[data-depth='1'] > li > .mindmap-outline-child-shell > .mindmap-outline-node-clip > .mindmap-outline-row .mindmap-outline-marker");
    const terminalRow = terminalMarker?.closest(".mindmap-outline-row");
    const terminalShell = terminalRow?.closest(".mindmap-outline-child-shell");
    const terminalText = terminalRow?.querySelector(".mindmap-outline-node-label");
    const childRail = outline?.querySelector(".mindmap-outline-child-rail");
    const firstBranchList = firstBranch?.querySelector(":scope > .mindmap-outline-branches");
    const directBranchItems = firstBranchList ? [...firstBranchList.children] : [];
    const topLevelItems = [...(outline?.querySelectorAll(":scope > ol > li") || [])];
    const allDirectBranchItems = [...(outline?.querySelectorAll(":scope > ol > li > .mindmap-outline-branches[data-depth='0'] > li") || [])];
    const topLevelDisclosures = topLevelItems
      .map((item) => item.querySelector(":scope > .mindmap-outline-row .mindmap-outline-top-label[aria-expanded]"))
      .filter(Boolean);
    const directDisclosures = allDirectBranchItems
      .map((item) => item.querySelector(":scope > .mindmap-outline-child-shell > .mindmap-outline-node-clip > .mindmap-outline-row .mindmap-outline-node-label[aria-expanded]"))
      .filter(Boolean);
    const legacyBranchBefore = firstBranchList ? getComputedStyle(firstBranchList, "::before") : null;
    const legacyBranchAfter = firstBranchList ? getComputedStyle(firstBranchList, "::after") : null;
    const legacyItemBefore = directBranchItems[0] ? getComputedStyle(directBranchItems[0], "::before") : null;
    const legacyItemAfter = directBranchItems[0] ? getComputedStyle(directBranchItems[0], "::after") : null;
    const titleRange = firstTopTitle ? document.createRange() : null;
    if (titleRange && firstTopTitle) titleRange.selectNodeContents(firstTopTitle);
    const loading = document.querySelector(".mindmap-loading");
    const stage = document.querySelector(".podcast-mindmap-stage");
    const graphText = graph?.querySelector(".mindmap-node-line:not(.is-translation)");
    const graphTimestamp = graph?.querySelector(".mindmap-node-time");
    const graphTimestampIcon = graphTimestamp?.querySelector(".mindmap-node-time-icon");
    const nodeElements = [...(graph?.querySelectorAll(".markmap-node") || [])];
    const expandableCircle = graph?.querySelector(".markmap-node-expandable > circle:not(.mindmap-node-hit-target)");
    const terminalCircle = graph?.querySelector(".markmap-node-terminal > circle:not(.mindmap-node-hit-target)");
    const expandableHitTarget = graph?.querySelector(".mindmap-node-hit-layer > circle.mindmap-node-hit-target");
    const toolbar = root?.querySelector(".mindmap-toolbar");
    const toolbarLeading = root?.querySelector(".mindmap-toolbar-leading");
    const toolbarTrailing = root?.querySelector(".mindmap-toolbar-trailing");
    const nodeRects = nodeElements.map((element) => element.getBoundingClientRect());
    const nodeTexts = nodeElements.map((element) => element.textContent?.trim() || "");
    const graphNodeGeometry = nodeElements.map((element) => {
      const foreign = element.querySelector(":scope > foreignObject.markmap-foreign");
      const circle = element.querySelector(":scope > circle:not(.mindmap-node-hit-target)");
      const copy = foreign?.querySelector(".mindmap-node-copy");
      if (!foreign || !circle || !copy) return null;
      const foreignX = Number(foreign.getAttribute("x"));
      const foreignWidth = Number(foreign.getAttribute("width"));
      const circleCx = Number(circle.getAttribute("cx"));
      const circleRadius = Number(circle.getAttribute("r"));
      const copyRect = copy.getBoundingClientRect();
      const circleRect = circle.getBoundingClientRect();
      return {
        depth: copy.getAttribute("data-depth") || "",
        timed: copy.getAttribute("data-timed") || "",
        text: copy.textContent?.trim() || "",
        foreignX,
        foreignWidth,
        circleCx,
        circleRadius,
        svgClearance: +(circleCx - circleRadius - (foreignX + foreignWidth)).toFixed(2),
        renderedClearance: +(circleRect.left - copyRect.right).toFixed(2),
      };
    }).filter(Boolean);
    const timedNodeTexts = [...(graph?.querySelectorAll(".mindmap-node-time") || [])]
      .map((element) => element.closest(".markmap-node")?.textContent?.trim() || "")
      .filter(Boolean);
    const timedNodeDepths = [...(graph?.querySelectorAll(".mindmap-node-time") || [])]
      .map((element) => element.closest(".mindmap-node-copy")?.getAttribute("data-depth") || "");
    return {
      root: getRect(root),
      rootBackground: root ? getComputedStyle(root).backgroundColor : "",
      content: getRect(content),
      contentBackground: content ? getComputedStyle(content).backgroundColor : "",
      contentPadding: content ? getComputedStyle(content).padding : "",
      workspace: getRect(workspace),
      workspaceBackground: workspace ? getComputedStyle(workspace).backgroundColor : "",
      related: getRect(related),
      relatedBackground: related ? getComputedStyle(related).backgroundColor : "",
      relatedHeading: getRect(relatedHeading),
      relatedHeadingBackground: relatedHeading ? getComputedStyle(relatedHeading).backgroundColor : "",
      relatedTrack: getRect(relatedTrack),
      relatedTrackBackground: relatedTrack ? getComputedStyle(relatedTrack).backgroundColor : "",
      graph: getRect(graph),
      stage: getRect(stage),
      stageCount: root?.querySelectorAll(".podcast-mindmap-stage").length || 0,
      svg: getRect(svg),
      graphBusy: graph?.getAttribute("aria-busy"),
      graphChildren: graph?.childElementCount || 0,
      nodeCount: graph?.querySelectorAll(".markmap-node").length || 0,
      foldedNodeCount: graph?.querySelectorAll(".markmap-node.markmap-fold").length || 0,
      nodeTexts,
      graphNodeGeometry,
      // Terminal leaves render no circle, so the census can only cover the
      // nodes that actually own one. Counting them separately keeps the
      // "every measurable node was measured" assertion exact once the
      // recursive toggle really reveals leaves.
      circleNodeCount: nodeElements.filter((element) =>
        element.querySelector(":scope > foreignObject.markmap-foreign .mindmap-node-copy")
        && element.querySelector(":scope > circle:not(.mindmap-node-hit-target)")).length,
      timedNodeTexts,
      timedNodeDepths,
      nodeSpan: nodeRects.length ? {
        width: +(Math.max(...nodeRects.map((value) => value.right)) - Math.min(...nodeRects.map((value) => value.left))).toFixed(2),
        height: +(Math.max(...nodeRects.map((value) => value.bottom)) - Math.min(...nodeRects.map((value) => value.top))).toFixed(2),
      } : null,
      nodeBounds: nodeRects.length ? {
        left: +Math.min(...nodeRects.map((value) => value.left)).toFixed(2),
        top: +Math.min(...nodeRects.map((value) => value.top)).toFixed(2),
        right: +Math.max(...nodeRects.map((value) => value.right)).toFixed(2),
        bottom: +Math.max(...nodeRects.map((value) => value.bottom)).toFixed(2),
      } : null,
      textCount: graph?.querySelectorAll(".markmap-foreign").length || 0,
      transform,
      scale,
      graphBackground: graph ? getComputedStyle(graph).backgroundColor : "",
      graphCursor: graph ? getComputedStyle(graph).cursor : "",
      stageBackground: stage ? getComputedStyle(stage).backgroundColor : "",
      bodyOverflow: document.body.style.overflow,
      visualViewport: window.visualViewport
        ? { width: +window.visualViewport.width.toFixed(2), height: +window.visualViewport.height.toFixed(2), offsetLeft: +window.visualViewport.offsetLeft.toFixed(2), offsetTop: +window.visualViewport.offsetTop.toFixed(2) }
        : { width: innerWidth, height: innerHeight, offsetLeft: 0, offsetTop: 0 },
      rootSurface: root ? {
        borderRadius: getComputedStyle(root).borderRadius,
        boxShadow: getComputedStyle(root).boxShadow,
      } : null,
      toolbar: getRect(toolbar),
      toolbarLeading: toolbarLeading ? { rect: getRect(toolbarLeading), display: getComputedStyle(toolbarLeading).display } : null,
      toolbarTrailing: getRect(toolbarTrailing),
      toolbarTrailingCount: root?.querySelectorAll(".mindmap-toolbar-trailing").length || 0,
      fullscreenCount: root?.querySelectorAll(".mindmap-fullscreen-toggle").length || 0,
      graphControlsCount: root?.querySelectorAll(".mindmap-graph-controls").length || 0,
      outlineBackground: outline ? getComputedStyle(outline).backgroundColor : "",
      outlineMinHeight: outline ? getComputedStyle(outline).minHeight : "",
      loadingVisible: visible(loading),
      horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      outline: getRect(outline),
      outlineDisclosure: {
        rowCount: outline?.querySelectorAll(".mindmap-outline-row").length || 0,
        topLevelCount: topLevelItems.length,
        directRowCount: allDirectBranchItems.length,
        renderedDepths: [...(outline?.querySelectorAll(".mindmap-outline-branches[data-depth]") || [])]
          .map((element) => Number(element.getAttribute("data-depth"))),
        topLevelExpandableCount: topLevelDisclosures.length,
        topLevelExpandedCount: topLevelDisclosures.filter((element) => element.getAttribute("aria-expanded") === "true").length,
        topLevelCollapsedCount: topLevelDisclosures.filter((element) => element.getAttribute("aria-expanded") === "false").length,
        directExpandableCount: directDisclosures.length,
        directExpandedCount: directDisclosures.filter((element) => element.getAttribute("aria-expanded") === "true").length,
        directCollapsedCount: directDisclosures.filter((element) => element.getAttribute("aria-expanded") === "false").length,
      },
      graphText: graphText ? {
        color: getComputedStyle(graphText).color,
        fontFamily: getComputedStyle(graphText).fontFamily,
        fontSize: getComputedStyle(graphText).fontSize,
        fontWeight: getComputedStyle(graphText).fontWeight,
        lineHeight: getComputedStyle(graphText).lineHeight,
        cursor: getComputedStyle(graphText).cursor,
        userSelect: getComputedStyle(graphText).userSelect,
      } : null,
      graphInteractionSemantics: {
        expandableCount: graph?.querySelectorAll(".markmap-node-expandable").length || 0,
        terminalCount: graph?.querySelectorAll(".markmap-node-terminal").length || 0,
        classifiedCount: graph?.querySelectorAll(".markmap-node-expandable, .markmap-node-terminal").length || 0,
        expandableCursor: expandableCircle ? getComputedStyle(expandableCircle).cursor : "",
        terminalCursor: terminalCircle ? getComputedStyle(terminalCircle).cursor : "",
        terminalCirclePresent: Boolean(terminalCircle),
        hitTargetCount: graph?.querySelectorAll(".mindmap-node-hit-layer > circle.mindmap-node-hit-target").length || 0,
        hitTargetCursor: expandableHitTarget ? getComputedStyle(expandableHitTarget).cursor : "",
        hitTargetPointerEvents: expandableHitTarget ? getComputedStyle(expandableHitTarget).pointerEvents : "",
        hitTargetRadius: expandableHitTarget ? Number(expandableHitTarget.getAttribute("r")) : null,
      },
      graphTimestamp: graphTimestamp ? {
        rect: getRect(graphTimestamp),
        text: graphTimestamp.textContent?.trim() || "",
        color: getComputedStyle(graphTimestamp).color,
        backgroundColor: getComputedStyle(graphTimestamp).backgroundColor,
        fontFamily: getComputedStyle(graphTimestamp).fontFamily,
        fontSize: getComputedStyle(graphTimestamp).fontSize,
        fontWeight: getComputedStyle(graphTimestamp).fontWeight,
        lineHeight: getComputedStyle(graphTimestamp).lineHeight,
        padding: getComputedStyle(graphTimestamp).padding,
        borderRadius: getComputedStyle(graphTimestamp).borderRadius,
        iconRect: getRect(graphTimestampIcon),
        iconWidth: graphTimestampIcon ? getComputedStyle(graphTimestampIcon).width : "",
        iconHeight: graphTimestampIcon ? getComputedStyle(graphTimestampIcon).height : "",
      } : null,
      firstBranch: firstBranch ? {
        rect: getRect(firstBranch),
        lineColor: getComputedStyle(firstBranch.querySelector(".mindmap-outline-branches > li") || firstBranch).getPropertyValue("--node-color").trim(),
        childCount: firstBranch.querySelectorAll(":scope > .mindmap-outline-branches > li").length,
      } : null,
      firstTopLabel: firstTopLabel ? {
        color: getComputedStyle(firstTopLabel).color,
        fontFamily: getComputedStyle(firstTopLabel).fontFamily,
        fontSize: getComputedStyle(firstTopLabel).fontSize,
        fontWeight: getComputedStyle(firstTopLabel).fontWeight,
        lineHeight: getComputedStyle(firstTopLabel).lineHeight,
      } : null,
      outlineFlow: firstTopLabel && firstTopic && outlineTimestamp ? {
        topic: getRect(firstTopic),
        timestamp: getRect(outlineTimestamp),
        labelDisplay: getComputedStyle(firstTopLabel).display,
        titleFragments: [...(titleRange?.getClientRects() || [])].map((fragment) => ({
          x: +fragment.x.toFixed(2),
          y: +fragment.y.toFixed(2),
          width: +fragment.width.toFixed(2),
          height: +fragment.height.toFixed(2),
        })),
      } : null,
      firstLeaf: firstLeaf ? {
        rect: getRect(firstLeaf),
        color: getComputedStyle(firstLeaf).color,
        fontFamily: getComputedStyle(firstLeaf).fontFamily,
        fontSize: getComputedStyle(firstLeaf).fontSize,
        fontWeight: getComputedStyle(firstLeaf).fontWeight,
        lineHeight: getComputedStyle(firstLeaf).lineHeight,
        focusVisible: firstLeaf.matches(":focus-visible"),
      } : null,
      outlineGeometry: {
        row: firstRow ? { rect: getRect(firstRow), minHeight: getComputedStyle(firstRow).minHeight } : null,
        markerColumn: firstMarkerColumn ? { rect: getRect(firstMarkerColumn), minHeight: getComputedStyle(firstMarkerColumn).minHeight } : null,
        markerSpacer: firstMarkerSpacer ? {
          rect: getRect(firstMarkerSpacer),
          flexBasis: getComputedStyle(firstMarkerSpacer).flexBasis,
          backgroundColor: getComputedStyle(firstMarkerSpacer).backgroundColor,
        } : null,
        childShell: firstChildShell ? { rect: getRect(firstChildShell), minHeight: getComputedStyle(firstChildShell).minHeight, height: getComputedStyle(firstChildShell).height } : null,
      },
      outlineTimestamp: outlineTimestamp ? {
        rect: getRect(outlineTimestamp),
        text: outlineTimestamp.textContent?.trim() || "",
        color: getComputedStyle(outlineTimestamp).color,
        backgroundColor: getComputedStyle(outlineTimestamp).backgroundColor,
        fontFamily: getComputedStyle(outlineTimestamp).fontFamily,
        fontSize: getComputedStyle(outlineTimestamp).fontSize,
        fontWeight: getComputedStyle(outlineTimestamp).fontWeight,
        lineHeight: getComputedStyle(outlineTimestamp).lineHeight,
        padding: getComputedStyle(outlineTimestamp).padding,
        borderRadius: getComputedStyle(outlineTimestamp).borderRadius,
        iconRect: getRect(outlineTimestamp.querySelector("svg")),
      } : null,
      topMarker: topMarker ? {
        rect: getRect(topMarker),
        borderWidth: getComputedStyle(topMarker).borderWidth,
        backgroundColor: getComputedStyle(topMarker).backgroundColor,
        ariaExpanded: topMarker.getAttribute("aria-expanded"),
      } : null,
      childMarker: childMarker ? {
        rect: getRect(childMarker),
        borderWidth: getComputedStyle(childMarker).borderWidth,
        backgroundColor: getComputedStyle(childMarker).backgroundColor,
        ariaExpanded: childMarker.getAttribute("aria-expanded"),
      } : null,
      terminalMarker: terminalMarker ? {
        rect: getRect(terminalMarker),
        borderWidth: getComputedStyle(terminalMarker).borderWidth,
        backgroundColor: getComputedStyle(terminalMarker).backgroundColor,
        row: getRect(terminalRow),
        shell: getRect(terminalShell),
        text: getRect(terminalText),
      } : null,
      childRail: childRail ? {
        rect: getRect(childRail),
        borderLeftWidth: getComputedStyle(childRail).borderLeftWidth,
        borderBottomWidth: getComputedStyle(childRail).borderBottomWidth,
        boxShadow: getComputedStyle(childRail).boxShadow,
      } : null,
      legacyConnectorPseudo: {
        branchBefore: legacyBranchBefore ? { content: legacyBranchBefore.content, display: legacyBranchBefore.display } : null,
        branchAfter: legacyBranchAfter ? { content: legacyBranchAfter.content, display: legacyBranchAfter.display } : null,
        itemBefore: legacyItemBefore ? { content: legacyItemBefore.content, display: legacyItemBefore.display } : null,
        itemAfter: legacyItemAfter ? { content: legacyItemAfter.content, display: legacyItemAfter.display } : null,
      },
      connectorGeometry: directBranchItems.map((item, index) => {
        const shell = item.querySelector(":scope > .mindmap-outline-child-shell");
        const rail = shell?.querySelector(":scope > .mindmap-outline-child-rail");
        const clip = shell?.querySelector(":scope > .mindmap-outline-node-clip");
        const marker = clip?.querySelector(".mindmap-outline-marker");
        if (!shell || !rail || !clip || !marker || !topMarker) return null;
        const shellStyle = getComputedStyle(shell);
        const railStyle = getComputedStyle(rail);
        const clipStyle = getComputedStyle(clip);
        const railRect = rail.getBoundingClientRect();
        const markerRect = marker.getBoundingClientRect();
        const parentRect = topMarker.getBoundingClientRect();
        const borderLeft = Number.parseFloat(railStyle.borderLeftWidth);
        const borderBottom = Number.parseFloat(railStyle.borderBottomWidth);
        return {
          index,
          shellPaddingLeft: shellStyle.paddingLeft,
          shellOverflow: shellStyle.overflow,
          clipOverflow: clipStyle.overflow,
          rail: getRect(rail),
          railLeft: railStyle.left,
          railTop: railStyle.top,
          railWidth: railStyle.width,
          railHeight: railStyle.height,
          railRadius: railStyle.borderEndStartRadius,
          railShadow: railStyle.boxShadow,
          railZIndex: railStyle.zIndex,
          parentMarkerCenterX: +(parentRect.x + parentRect.width / 2).toFixed(2),
          railVerticalCenterX: +(railRect.x + borderLeft / 2).toFixed(2),
          childMarkerCenterY: +(markerRect.y + markerRect.height / 2).toFixed(2),
          railElbowCenterY: +(railRect.bottom - borderBottom / 2).toFixed(2),
          railRightToMarkerLeft: +(railRect.right - markerRect.x).toFixed(2),
        };
      }),
      graphMarker: svg?.getAttribute("data-matrix-marker") || "",
    };
  });
}

function matrixScale(state) {
  return Number.isFinite(state.scale) ? state.scale : Number.NaN;
}

function expectedCanvasHeight(viewport) {
  const chromeOffsetRem = viewport.width >= 1024 ? 24.75 : 11.75;
  return viewport.height - chromeOffsetRem * 16;
}

function assertRelatedSurface(state, theme, viewport, label, failures) {
  if (!state.stage || !state.relatedHeading || !state.relatedTrack) {
    failures.push(`${label} Related boundary geometry is unavailable`);
    return;
  }
  const expectedTrackHeight = viewport.width < 640 ? 138 : 154;
  const stageToHeading = state.relatedHeading.y - state.stage.bottom;
  const headingToTrack = state.relatedTrack.y - state.relatedHeading.bottom;
  if (Math.abs(stageToHeading - 64) > .6 || Math.abs(state.relatedHeading.height - 24) > .6 || Math.abs(headingToTrack - 8) > .6 || Math.abs(state.relatedTrack.height - expectedTrackHeight) > .6) {
    failures.push(`${label} canvas-to-Related distance chain differs: ${JSON.stringify({ stageToHeading, headingHeight: state.relatedHeading.height, headingToTrack, trackHeight: state.relatedTrack.height, expectedTrackHeight })}`);
  }
  if (state.workspaceBackground !== theme.canvas || state.contentBackground !== theme.canvas || state.stageBackground !== theme.canvas || state.graphBackground !== theme.canvas) {
    failures.push(`${label} canvas, tail gap, and heading owner do not share one surface: ${JSON.stringify({ workspace: state.workspaceBackground, content: state.contentBackground, stage: state.stageBackground, graph: state.graphBackground, expected: theme.canvas })}`);
  }
  if (state.relatedBackground !== "rgba(0, 0, 0, 0)" || state.relatedHeadingBackground !== "rgba(0, 0, 0, 0)") {
    failures.push(`${label} Related section or heading paints an unexpected band: ${state.relatedBackground}/${state.relatedHeadingBackground}`);
  }
  if (!state.relatedTrackBackground || state.relatedTrackBackground === "rgba(0, 0, 0, 0)" || state.relatedTrackBackground === theme.canvas) {
    failures.push(`${label} Related track is not the first raised surface: ${state.relatedTrackBackground}`);
  }
}

function assertGraphContained(state, label, failures) {
  if (!state.graph || !state.nodeBounds) {
    failures.push(`${label} graph bounds are unavailable`);
    return;
  }
  const tolerance = 2;
  const { graph, nodeBounds } = state;
  if (nodeBounds.left < graph.x - tolerance || nodeBounds.right > graph.right + tolerance || nodeBounds.top < graph.y - tolerance || nodeBounds.bottom > graph.bottom + tolerance) {
    failures.push(`${label} nodes escape Graph border-box: ${JSON.stringify({ graph, nodeBounds })}`);
  }
  if (state.nodeSpan && state.nodeSpan.width > graph.width * 1.01) {
    failures.push(`${label} node span exceeds Graph border-box: ${JSON.stringify({ graph, nodeSpan: state.nodeSpan })}`);
  }
}

function assertGraphNodeContract(state, label, failures) {
  const geometry = state.graphNodeGeometry || [];
  if (!geometry.length || geometry.length !== state.circleNodeCount) {
    failures.push(`${label} node geometry census is incomplete: ${JSON.stringify({ geometry: geometry.length, circleNodes: state.circleNodeCount, nodeCount: state.nodeCount })}`);
    return;
  }
  if (state.circleNodeCount > state.nodeCount) {
    failures.push(`${label} reports more circle nodes than rendered nodes: ${JSON.stringify({ circleNodes: state.circleNodeCount, nodeCount: state.nodeCount })}`);
    return;
  }
  const obscured = geometry.filter((node) => node.circleRadius !== 6 || node.svgClearance < 2 || node.renderedClearance < -0.01);
  if (obscured.length) failures.push(`${label} node circles overlap copy: ${JSON.stringify(obscured)}`);
  if (!state.timedNodeDepths?.length || state.timedNodeDepths.some((depth) => depth !== "1")) {
    failures.push(`${label} timestamps are not limited to first-level parent branches: ${JSON.stringify(state.timedNodeDepths)}`);
  }
  const nestedLocateCount = geometry.filter((node) => Number(node.depth) > 1 && node.timed === "true").length;
  if (nestedLocateCount) failures.push(`${label} retains ${nestedLocateCount} nested timestamp controls`);
}

async function runSplitSurfaceContract(browser, episode, theme) {
  const context = await browser.newContext({ viewport: { width: 1470, height: 799 }, deviceScaleFactor: 1, hasTouch: false, reducedMotion: "reduce", colorScheme: theme.colorScheme });
  await installMediaAudit(context);
  await context.addInitScript((storedTheme) => {
    localStorage.setItem("shengzhi-locale", "zh");
    localStorage.setItem("shengzhi-theme", storedTheme);
    localStorage.setItem("shengzhi-content-size", "m");
    localStorage.setItem("pnlab-mindmap-view", "graph");
  }, theme.name);
  const page = await context.newPage();
  const forbiddenRequests = await installMindmapFixtureRoutes(page);
  const failures = [];
  const runtimeErrors = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  try {
    await page.goto(`${baseUrl}/dashboard/episodes/${episode.id}?tab=mindmap&layout=transcript`, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await page.locator(".podcast-mindmap-graph").waitFor({ state: "visible", timeout: 15_000 });
    await page.waitForFunction(() => document.querySelector(".podcast-mindmap-graph")?.getAttribute("aria-busy") === "false", null, { timeout: 15_000 });
    const mediaBefore = await readMediaState(page);
    const graph = await readCanvas(page);
    const expectedHeight = expectedCanvasHeight({ width: 1470, height: 799 });
    if (!graph.stage || !graph.graph || Math.abs(graph.stage.height - expectedHeight) > .6 || Math.abs(graph.graph.height - expectedHeight) > .6) failures.push(`${theme.name} split Graph height is ${graph.stage?.height}/${graph.graph?.height}, expected ${expectedHeight}`);
    if (graph.contentBackground !== theme.canvas || graph.stageBackground !== theme.canvas || graph.graphBackground !== theme.canvas) failures.push(`${theme.name} split Graph surfaces diverge: ${graph.contentBackground}/${graph.stageBackground}/${graph.graphBackground}`);
    assertRelatedSurface(graph, theme, { width: 1470, height: 799 }, `${theme.name} split Graph`, failures);
    if (!graph.content || !graph.workspace || Math.abs(graph.content.x - graph.workspace.x) > .5 || Math.abs(graph.content.right - graph.workspace.right) > 1.5) failures.push(`${theme.name} split Mindmap content surface does not reach both main-pane edges: ${JSON.stringify({ content: graph.content, workspace: graph.workspace })}`);
    if (graph.contentPadding !== "16px 24px 0px") failures.push(`${theme.name} split Mindmap content padding is ${graph.contentPadding}`);
    if (graph.stageCount !== 1 || graph.graphControlsCount !== 1 || graph.toolbarTrailingCount !== 1 || graph.fullscreenCount !== 1) failures.push(`${theme.name} split Graph lost Graph-only controls: ${JSON.stringify({ stage: graph.stageCount, controls: graph.graphControlsCount, trailing: graph.toolbarTrailingCount, fullscreen: graph.fullscreenCount })}`);
    await page.screenshot({ path: join(outputDir, `${theme.name}-split-graph.png`), fullPage: false });

    await page.locator(".mindmap-view-switch [role='tab']").nth(0).click();
    await page.locator(".podcast-mindmap-outline").waitFor({ state: "visible", timeout: 15_000 });
    const outline = await readCanvas(page);
    if (outline.contentBackground !== theme.canvas) failures.push(`${theme.name} split Outline lost the continuous pane surface: ${outline.contentBackground}`);
    if (!outline.content || !outline.workspace || Math.abs(outline.content.x - outline.workspace.x) > .5 || Math.abs(outline.content.right - outline.workspace.right) > 1.5) failures.push(`${theme.name} split Outline surface does not reach both main-pane edges: ${JSON.stringify({ content: outline.content, workspace: outline.workspace })}`);
    if (outline.rootBackground !== "rgba(0, 0, 0, 0)" || outline.outlineBackground !== "rgba(0, 0, 0, 0)") failures.push(`${theme.name} split Outline paints a separate canvas: ${outline.rootBackground}/${outline.outlineBackground}`);
    if (outline.stageCount || outline.graph || outline.graphControlsCount || outline.toolbarTrailingCount || outline.fullscreenCount) failures.push(`${theme.name} split Outline retains Graph-only DOM: ${JSON.stringify({ stage: outline.stageCount, graph: outline.graph, controls: outline.graphControlsCount, trailing: outline.toolbarTrailingCount, fullscreen: outline.fullscreenCount })}`);
    if (!outline.root || !outline.outline || outline.outlineMinHeight !== "0px" || Math.abs(outline.root.height - outline.outline.height) > .5) failures.push(`${theme.name} split Outline is not natural-height: ${JSON.stringify({ root: outline.root, outline: outline.outline, minHeight: outline.outlineMinHeight })}`);
    await page.screenshot({ path: join(outputDir, `${theme.name}-split-outline.png`), fullPage: false });
    const mediaAfter = await readMediaState(page);
    assertMediaStateUnchanged(mediaBefore, mediaAfter, `${theme.name} split Graph/Outline switch`, failures);
    if (runtimeErrors.length) failures.push(`runtime errors: ${runtimeErrors.join(" | ")}`);
    if (forbiddenRequests.length) failures.push(`unexpected API mutations: ${forbiddenRequests.join(" | ")}`);
    return { theme: theme.name, viewport: { width: 1470, height: 799 }, graph, outline, runtimeErrors, forbiddenRequests, failures };
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
    return { theme: theme.name, viewport: { width: 1470, height: 799 }, runtimeErrors, forbiddenRequests, failures };
  } finally {
    await context.close();
  }
}

async function runViewport(browser, episode, viewport, theme) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: true, reducedMotion: "reduce", colorScheme: theme.colorScheme });
  await context.addInitScript((storedTheme) => {
    localStorage.setItem("shengzhi-locale", "zh");
    localStorage.setItem("shengzhi-theme", storedTheme);
    localStorage.setItem("shengzhi-content-size", "m");
  }, theme.name);
  const page = await context.newPage();
  const forbiddenRequests = await installMindmapFixtureRoutes(page);
  const cdp = await context.newCDPSession(page);
  const failures = [];
  const runtimeErrors = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  try {
    await page.goto(`${baseUrl}/dashboard/episodes/${episode.id}`, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await page.locator(".workspace-tabs button").filter({ hasText: "思维导图" }).click();
    // Mobile follows Podwise's list-first default; the graph track must be
    // selected explicitly before measuring canvas geometry.
    await page.locator(".mindmap-view-switch [role='tab']").nth(1).click();
    await page.locator(".podcast-mindmap-graph").waitFor({ state: "visible", timeout: 15_000 });
    await page.waitForFunction(() => document.querySelector(".podcast-mindmap-graph")?.getAttribute("aria-busy") === "false", null, { timeout: 15_000 });
    await page.waitForFunction(() => {
      const graph = document.querySelector(".podcast-mindmap-graph");
      const group = graph?.querySelector(":scope > g");
      const transform = group?.getAttribute("transform") || "";
      const scale = Number.parseFloat(transform.match(/scale\(([-+\d.eE]+)\)/)?.[1] || "NaN");
      const node = graph?.querySelector(".markmap-node");
      const rect = node?.getBoundingClientRect();
      return graph?.getAttribute("aria-busy") === "false" && Number.isFinite(scale) && scale > 0 && Boolean(rect && rect.width > 0 && rect.height > 0);
    }, null, { timeout: 15_000 });
    const initial = await readCanvas(page);
    const scale = matrixScale(initial);
    const expectedHeight = expectedCanvasHeight(viewport);
    if (initial.graphBusy !== "false" || initial.graphChildren < 1 || initial.nodeCount < 1 || initial.textCount < 1) failures.push("Graph is blank or still busy after cold start");
    if (initial.nodeCount < 13) failures.push(`Evidence hierarchy has only ${initial.nodeCount} nodes`);
    if (initial.timedNodeTexts.length < 3 || new Set(initial.timedNodeTexts).size !== initial.timedNodeTexts.length) failures.push(`Mindmap does not preserve at least three distinct timed branches: ${JSON.stringify(initial.timedNodeTexts)}`);
    if (initial.timedNodeTexts.some((value) => !/^\d{2,}:\d{2}/.test(value))) failures.push(`Graph timestamps are not zero-padded MM:SS labels: ${JSON.stringify(initial.timedNodeTexts)}`);
    assertGraphNodeContract(initial, "Graph cold start", failures);
    if (initial.foldedNodeCount < 1) failures.push("Smallest evidence nodes are not folded by default");
    if (!initial.nodeSpan || initial.nodeSpan.width < initial.graph.width * 0.6) failures.push(`Evidence hierarchy uses too little horizontal canvas: ${JSON.stringify(initial.nodeSpan)}`);
    if (!initial.stage || !initial.graph || !initial.svg || Math.abs(initial.stage.height - expectedHeight) > .6 || Math.abs(initial.graph.height - expectedHeight) > .6 || Math.abs(initial.svg.height - expectedHeight) > .6) failures.push(`Graph canvas geometry is ${JSON.stringify({ expectedHeight, stage: initial.stage, graph: initial.graph, svg: initial.svg })}`);
    if (initial.graphBackground !== theme.canvas || initial.stageBackground !== theme.canvas) failures.push(`${theme.name} Graph and stage backgrounds are not the shared canvas color: ${initial.graphBackground}/${initial.stageBackground}`);
    if (initial.contentBackground !== theme.canvas) failures.push(`${theme.name} Mindmap pane does not use the Graph canvas color: ${initial.contentBackground}`);
    assertRelatedSurface(initial, theme, viewport, `${theme.name} ${viewport.name} Graph`, failures);
    if (!initial.content || !initial.workspace || Math.abs(initial.content.x - initial.workspace.x) > .5 || Math.abs(initial.content.right - initial.workspace.right) > 1.5) failures.push(`Mindmap surface does not span the episode pane: ${JSON.stringify({ content: initial.content, workspace: initial.workspace })}`);
    const expectedPanePadding = viewport.width < 640 ? "16px 14px 0px" : viewport.width < 1024 ? "16px 20px 0px" : "16px 24px 0px";
    if (initial.contentPadding !== expectedPanePadding) failures.push(`Mindmap pane padding is ${initial.contentPadding}, expected ${expectedPanePadding}`);
    if (initial.stageCount !== 1 || initial.graphControlsCount !== 1 || initial.toolbarTrailingCount !== 1 || initial.fullscreenCount !== 1) failures.push(`Graph mode control/canvas ownership is ${JSON.stringify({ stage: initial.stageCount, controls: initial.graphControlsCount, trailing: initial.toolbarTrailingCount, fullscreen: initial.fullscreenCount })}`);
    if (!initial.graphText || initial.graphText.color !== theme.text || initial.graphText.fontSize !== "16px" || initial.graphText.lineHeight !== "20px" || initial.graphText.fontWeight !== "300") failures.push(`${theme.name} Graph label typography is ${JSON.stringify(initial.graphText)}`);
    if (initial.graphCursor !== "default" || initial.graphText?.cursor !== "text" || initial.graphText?.userSelect !== "text") failures.push(`Graph blank/text pointer semantics are ${JSON.stringify({ graphCursor: initial.graphCursor, graphText: initial.graphText })}`);
    const graphSemantics = initial.graphInteractionSemantics;
    if (!graphSemantics || graphSemantics.expandableCount < 1 || graphSemantics.classifiedCount !== initial.nodeCount || graphSemantics.expandableCursor !== "pointer" || (graphSemantics.terminalCount > 0 && graphSemantics.terminalCursor !== "default") || graphSemantics.hitTargetCount !== graphSemantics.expandableCount || graphSemantics.hitTargetCursor !== "pointer" || graphSemantics.hitTargetPointerEvents !== "all" || !Number.isFinite(graphSemantics.hitTargetRadius) || graphSemantics.hitTargetRadius < 8) failures.push(`Graph node pointer semantics are ${JSON.stringify(graphSemantics)}`);
    if (!initial.graphTimestamp || !/^\d{2,}:\d{2}$/.test(initial.graphTimestamp.text) || initial.graphTimestamp.color !== theme.muted || initial.graphTimestamp.backgroundColor !== theme.timeBackground || initial.graphTimestamp.fontSize !== "14px" || initial.graphTimestamp.fontWeight !== "300" || initial.graphTimestamp.lineHeight !== "20px" || initial.graphTimestamp.padding !== "0px 4px" || initial.graphTimestamp.borderRadius !== "9999px" || !initial.graphTimestamp.fontFamily.includes("Roboto Mono") || initial.graphTimestamp.iconWidth !== "14px" || initial.graphTimestamp.iconHeight !== "14px") failures.push(`${theme.name} Graph timestamp treatment is ${JSON.stringify(initial.graphTimestamp)}`);
    if (!Number.isFinite(scale) || scale < 0.149 || scale > 1.701) failures.push(`Initial real graph scale is ${scale}`);
    if (initial.horizontalOverflow > 0.5) failures.push(`Initial horizontal overflow is ${initial.horizontalOverflow}px`);
    await page.screenshot({ path: join(outputDir, `${theme.name}-${viewport.name}-graph.png`), fullPage: false });

    const graph = page.locator(".podcast-mindmap-graph");
    const box = await graph.boundingBox();
    if (!box) throw new Error("Graph has no pointer target");
    await graph.evaluate((element) => element.setAttribute("data-matrix-marker", "keep"));
    // Markmap nodes can cover the visual centre on compact layouts and consume
    // the initial pointerdown as a node event, and on short viewports the fixed
    // compact player overlaps the canvas' bottom inset. Hit-test upward for a
    // point the canvas actually owns instead of assuming a fixed inset, so the
    // matrix measures panning itself rather than whatever sits on top.
    const panOrigin = await page.evaluate(() => {
      const graph = document.querySelector(".podcast-mindmap-graph");
      if (!graph) return null;
      const rect = graph.getBoundingClientRect();
      for (const dx of [Math.min(24, rect.width * 0.08), rect.width * 0.5, rect.width - Math.min(24, rect.width * 0.08)]) {
        for (let dy = Math.min(24, rect.height * 0.08); dy < rect.height * 0.92; dy += 12) {
          const x = rect.left + dx;
          const y = rect.bottom - dy;
          const element = document.elementFromPoint(x, y);
          if (element && graph.contains(element) && !element.closest(".markmap-node, .mindmap-node-hit-layer")) return { x, y };
        }
      }
      return null;
    });
    if (!panOrigin) throw new Error("Graph exposes no empty canvas point to pan from");
    const beforeDrag = await readCanvas(page);
    await page.mouse.move(panOrigin.x, panOrigin.y);
    await page.mouse.down();
    await page.mouse.move(panOrigin.x + 86, panOrigin.y - 32, { steps: 12 });
    await page.mouse.up();
    const afterDrag = await readCanvas(page);
    if (afterDrag.transform === beforeDrag.transform) failures.push("Continuous canvas drag did not change the SVG transform");

    const beforeTouchDrag = await readCanvas(page);
    const touchStart = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...touchStart, radiusX: 2, radiusY: 2, force: 1, id: 17 }] });
    for (let step = 1; step <= 6; step += 1) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: touchStart.x + step * 9, y: touchStart.y + step * 4, radiusX: 2, radiusY: 2, force: 1, id: 17 }],
      });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(80);
    const afterTouchDrag = await readCanvas(page);
    if (afterTouchDrag.transform === beforeTouchDrag.transform) failures.push("Touch canvas drag did not change the SVG transform");

    const beforeWheel = await readCanvas(page);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 260);
    const afterWheel = await readCanvas(page);
    if (afterWheel.transform === beforeWheel.transform) failures.push("Canvas wheel movement did not change the SVG transform");

    const fit = page.locator(".mindmap-fit");
    await fit.click();
    const afterFit = await readCanvas(page);
    if (!Number.isFinite(afterFit.scale) || afterFit.scale < 0.149 || afterFit.scale > 1.701) failures.push(`Fit real scale is ${afterFit.scale}`);

    const foldedNode = page.locator(".markmap-node-expandable.markmap-fold").first();
    let afterNodeExpand = null;
    if (await foldedNode.count()) {
      const foldedNodeCount = afterFit.nodeCount;
      const foldedPath = await foldedNode.getAttribute("data-path");
      if (!foldedPath) throw new Error("Folded expandable node has no data path");
      const disclosureCircle = page.locator(`.mindmap-node-hit-layer > circle.mindmap-node-hit-target[data-mindmap-hit-path="${foldedPath}"]`);
      if (await disclosureCircle.count() !== 1) throw new Error(`Folded expandable node has ${await disclosureCircle.count()} hit targets`);
      const hitTargetStyle = await disclosureCircle.evaluate((element) => {
        const value = element.getBoundingClientRect();
        return { cursor: getComputedStyle(element).cursor, pointerEvents: getComputedStyle(element).pointerEvents, rect: { x: value.x, y: value.y, width: value.width, height: value.height } };
      });
      if (hitTargetStyle.cursor !== "pointer" || hitTargetStyle.pointerEvents !== "all" || hitTargetStyle.rect.width <= 0 || hitTargetStyle.rect.height <= 0) failures.push(`Expandable hit target is not a stable pointer surface: ${JSON.stringify(hitTargetStyle)}`);
      await disclosureCircle.click({ position: { x: hitTargetStyle.rect.width / 2, y: hitTargetStyle.rect.height / 2 } });
      await page.waitForFunction((count) => document.querySelectorAll(".podcast-mindmap-graph .markmap-node").length > count, foldedNodeCount);
      await page.waitForTimeout(260);
      afterNodeExpand = await readCanvas(page);
      if (afterNodeExpand.graphInteractionSemantics?.terminalCount < 1 || (afterNodeExpand.graphInteractionSemantics.terminalCirclePresent && afterNodeExpand.graphInteractionSemantics.terminalCursor !== "default") || afterNodeExpand.graphInteractionSemantics.classifiedCount !== afterNodeExpand.nodeCount) failures.push(`Expanded branch terminal pointer semantics are ${JSON.stringify(afterNodeExpand.graphInteractionSemantics)}`);
      await disclosureCircle.click({ position: { x: 0.25, y: hitTargetStyle.rect.height / 2 } });
      await page.waitForFunction((count) => document.querySelectorAll(".podcast-mindmap-graph .markmap-node").length === count, foldedNodeCount);
      await page.waitForTimeout(260);
    } else {
      failures.push("Graph has no folded expandable circle for the pointer contract");
    }

    const fullscreenButton = page.locator(".mindmap-fullscreen-toggle");
    const beforeFullscreen = await readCanvas(page);
    await fullscreenButton.click();
    await page.locator(".podcast-mindmap.mindmap-fullscreen").waitFor({ state: "visible" });
    await page.evaluate(() => new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));
    await page.waitForTimeout(80);
    const fullscreen = await readCanvas(page);
    const visual = fullscreen.visualViewport;
    if (!fullscreen.root || Math.abs(fullscreen.root.x - visual.offsetLeft) > 1 || Math.abs(fullscreen.root.y - visual.offsetTop) > 1 || Math.abs(fullscreen.root.width - visual.width) > 1 || Math.abs(fullscreen.root.height - visual.height) > 1) failures.push(`Fullscreen root does not match the visual viewport: ${JSON.stringify({ root: fullscreen.root, visual })}`);
    if (!fullscreen.stage || !fullscreen.graph || Math.abs(fullscreen.stage.width - visual.width) > 1 || Math.abs(fullscreen.stage.height - visual.height) > 1 || Math.abs(fullscreen.graph.width - visual.width) > 1 || Math.abs(fullscreen.graph.height - visual.height) > 1) failures.push(`Fullscreen canvas does not fill the visual viewport: ${JSON.stringify({ stage: fullscreen.stage, graph: fullscreen.graph, visual })}`);
    if (fullscreen.rootSurface?.borderRadius !== "0px" || fullscreen.rootSurface?.boxShadow !== "none") failures.push(`Fullscreen retained modal framing: ${JSON.stringify(fullscreen.rootSurface)}`);
    if (fullscreen.toolbarLeading?.display !== "none" || !fullscreen.toolbar || !fullscreen.toolbarTrailing || Math.abs(fullscreen.toolbar.y - visual.offsetTop - 8) > 1 || Math.abs(fullscreen.toolbarTrailing.right - visual.offsetLeft - visual.width + 8) > 1) failures.push(`Fullscreen toolbar is not a top-right overlay: ${JSON.stringify({ toolbar: fullscreen.toolbar, leading: fullscreen.toolbarLeading, trailing: fullscreen.toolbarTrailing, visual })}`);
    if (fullscreen.bodyOverflow !== "hidden") failures.push(`Fullscreen did not lock body scrolling: ${fullscreen.bodyOverflow}`);
    // The reference does not re-fit on the fullscreen transition: sampling
    // Podwise across enter/exit keeps `transform` byte-identical while the
    // The canvas moves between its viewport-derived normal height and the full
    // visual viewport. Assert the diagram stays put through that resize.
    if (fullscreen.transform !== beforeFullscreen.transform) failures.push(`Fullscreen entry moved the diagram: ${JSON.stringify({ before: beforeFullscreen.transform, after: fullscreen.transform })}`);
    if (fullscreen.nodeCount !== beforeFullscreen.nodeCount) failures.push(`Fullscreen entry re-rendered the graph: ${JSON.stringify({ before: beforeFullscreen.nodeCount, after: fullscreen.nodeCount })}`);
    if (fullscreen.loadingVisible) failures.push("Fullscreen entry flashed the loading placeholder");
    assertGraphContained(fullscreen, "Fullscreen Graph", failures);
    await page.screenshot({ path: join(outputDir, `${theme.name}-${viewport.name}-fullscreen.png`), fullPage: false });
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".podcast-mindmap")?.classList.contains("mindmap-fullscreen"));
    await page.evaluate(() => new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));
    const afterFullscreen = await readCanvas(page);
    if (afterFullscreen.bodyOverflow === "hidden" || Math.abs((afterFullscreen.graph?.height ?? Number.NaN) - expectedHeight) > .6 || !await fullscreenButton.evaluate((element) => element === document.activeElement)) failures.push(`Fullscreen exit did not restore normal state: ${JSON.stringify({ bodyOverflow: afterFullscreen.bodyOverflow, expectedHeight, graph: afterFullscreen.graph, focused: await fullscreenButton.evaluate((element) => element === document.activeElement) })}`);
    if (afterFullscreen.transform !== beforeFullscreen.transform) failures.push(`Fullscreen exit moved the diagram: ${JSON.stringify({ before: beforeFullscreen.transform, after: afterFullscreen.transform })}`);

    // Outline <-> Graph on the reference (real pointer clicks): while Outline is
    // shown `svg.markmap` is absent from the DOM, and returning mounts a fresh
    // SVG that replays the ~500ms reveal from identity (t=47ms scale 1.00002 ->
    // t=555ms fitted) to exactly the transform it had before leaving. A reused
    // SVG node cannot do this: d3-zoom keeps `__zoom` on the node, so the next
    // fit() would interpolate from the final transform to itself.
    const viewSwitchTabs = page.locator(".mindmap-view-switch [role='tab']");
    await page.evaluate(() => document.querySelector(".podcast-mindmap-graph")?.setAttribute("data-matrix-life", "previous-node"));
    const beforeLeave = await readCanvas(page);
    await viewSwitchTabs.nth(0).click();
    await page.waitForTimeout(220);
    if (await page.locator(".podcast-mindmap-graph").count()) failures.push("Outline still keeps the Graph SVG mounted");
    await page.evaluate(() => {
      window.__mindmapRevealFrames = [];
      const startedAt = performance.now();
      let last = null;
      const tick = () => {
        const transform = document.querySelector(".podcast-mindmap-graph > g")?.getAttribute("transform") || null;
        if (transform !== last) { window.__mindmapRevealFrames.push({ t: Math.round(performance.now() - startedAt), transform }); last = transform; }
        if (performance.now() - startedAt < 1800) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await viewSwitchTabs.nth(1).click();
    await page.waitForTimeout(120);
    const rejoinEarly = await readCanvas(page);
    if (rejoinEarly.loadingVisible) failures.push("Returning to Graph flashed the loading placeholder");
    await page.waitForFunction(() => document.querySelector(".podcast-mindmap-graph")?.getAttribute("aria-busy") === "false", null, { timeout: 15_000 });
    await settle(page);
    await page.waitForTimeout(700);
    const rejoin = await readCanvas(page);
    const revealFrames = (await page.evaluate(() => window.__mindmapRevealFrames || [])).filter((frame) => frame.transform);
    const sameGraphNode = await page.evaluate(() => document.querySelector(".podcast-mindmap-graph")?.getAttribute("data-matrix-life") === "previous-node");
    if (sameGraphNode) failures.push("Returning to Graph reused the previous SVG node; the reveal cannot start from identity on a node that still carries d3-zoom state");
    // This context runs with reducedMotion: "reduce", so the reveal is a single
    // frame here by design; timing is asserted in runInteractionContract.
    const firstScale = revealFrames.length ? Number(revealFrames[0].transform.match(/scale\(([-+\d.eE]+)\)/)?.[1]) : Number.NaN;
    if (!revealFrames.length) failures.push("Returning to Graph never rendered a transform");
    if (rejoin.transform !== beforeLeave.transform) failures.push(`Returning to Graph settled on a different transform: ${JSON.stringify({ before: beforeLeave.transform, after: rejoin.transform })}`);
    if (rejoin.nodeCount !== beforeLeave.nodeCount) failures.push(`Returning to Graph rendered a different tree: ${JSON.stringify({ before: beforeLeave.nodeCount, after: rejoin.nodeCount })}`);
    if (rejoin.loadingVisible) failures.push("Returning to Graph left the loading placeholder mounted");
    const reveal = { frames: revealFrames.length, firstScale, spanMs: revealFrames.length > 1 ? revealFrames[revealFrames.length - 1].t - revealFrames[0].t : 0 };
    assertGraphContained(afterFullscreen, "Graph after fullscreen exit", failures);

    // The toggle rebuilds the tree through the shared projection, so the DOM
    // genuinely re-lays out here. A fixed 250ms sampled a half-finished join and
    // only passed while the control was a no-op.
    const recursive = page.locator(".mindmap-toggle-recursive");
    // The reveal track above legitimately mounted a fresh SVG; re-mark the
    // current node so this assertion scopes to the toggle alone.
    await page.locator(".podcast-mindmap-graph").evaluate((element) => element.setAttribute("data-matrix-marker", "keep"));
    const beforeRecursive = await readCanvas(page);
    if (await recursive.getAttribute("aria-pressed") !== "false") failures.push("Recursive toggle did not start from the default folded view");
    await recursive.click();
    await settle(page);
    await page.waitForTimeout(400);
    const afterExpand = await readCanvas(page);
    if (afterExpand.graphMarker !== "keep") failures.push("Recursive expand recreated the SVG instead of reusing the canvas");
    if (afterExpand.loadingVisible || afterExpand.graphBusy !== "false" || afterExpand.nodeCount < 1) failures.push("Recursive expand flashed blank or left Graph busy");
    if (afterExpand.nodeCount <= beforeRecursive.nodeCount) failures.push(`Recursive expand did not reveal more nodes: ${JSON.stringify({ before: beforeRecursive.nodeCount, after: afterExpand.nodeCount })}`);
    if (await recursive.getAttribute("aria-pressed") !== "true") failures.push("Recursive toggle did not report the expanded state");
    assertGraphNodeContract(afterExpand, "Graph recursive expand", failures);
    await recursive.click();
    await settle(page);
    await page.waitForTimeout(400);
    const afterCollapse = await readCanvas(page);
    if (afterCollapse.graphMarker !== "keep" || afterCollapse.nodeCount !== beforeRecursive.nodeCount) failures.push(`Recursive collapse did not restore the initial view: ${JSON.stringify({ initial: beforeRecursive.nodeCount, restored: afterCollapse.nodeCount })}`);
    if (await recursive.getAttribute("aria-pressed") !== "false") failures.push("Recursive toggle did not report the restored default state");
    assertGraphNodeContract(afterCollapse, "Graph recursive collapse", failures);

    const viewTabs = page.locator(".mindmap-view-switch [role='tab']");
    await viewTabs.nth(0).click();
    await page.locator(".podcast-mindmap-outline").waitFor({ state: "visible" });
    const outline = await readCanvas(page);
    const compactOutline = viewport.width <= 1023;
    const expectedOutlineTypography = compactOutline
      ? { fontSize: "16px", lineHeight: "24px", fontWeight: "400", rowHeight: 24, markerSpacer: 8 }
      : { fontSize: "18px", lineHeight: "28px", fontWeight: "400", rowHeight: 28, markerSpacer: 8 };
    const expectedOutlineWidth = viewport.width <= 390
      ? viewport.width - 32
      : viewport.width <= 1023
        ? viewport.width - 48
        : 672;
    if (outline.contentBackground !== theme.canvas) failures.push(`${theme.name} Outline page surface is not the shared canvas color: ${outline.contentBackground}`);
    if (outline.rootBackground !== "rgba(0, 0, 0, 0)" || outline.outlineBackground !== "rgba(0, 0, 0, 0)") failures.push(`${theme.name} Outline still paints an independent canvas: ${outline.rootBackground}/${outline.outlineBackground}`);
    if (outline.stageCount || outline.stage || outline.graph || outline.graphControlsCount || outline.toolbarTrailingCount || outline.fullscreenCount) failures.push(`Outline retains Graph-only DOM: ${JSON.stringify({ stageCount: outline.stageCount, stage: outline.stage, graph: outline.graph, controls: outline.graphControlsCount, trailing: outline.toolbarTrailingCount, fullscreen: outline.fullscreenCount })}`);
    if (outline.outlineMinHeight !== "0px" || !outline.root || !outline.outline || Math.abs(outline.root.height - outline.outline.height) > .5) failures.push(`Outline is not a natural-height reading flow: ${JSON.stringify({ minHeight: outline.outlineMinHeight, root: outline.root, outline: outline.outline })}`);
    if (outline.outline?.width <= 0 || !outline.firstBranch || outline.firstBranch.childCount < 1) failures.push("Outline tree has no visible branch structure");
    if (Math.abs((outline.outline?.width || 0) - expectedOutlineWidth) > 0.5) failures.push(`${theme.name} Outline width is ${outline.outline?.width}px; expected ${expectedOutlineWidth}px at ${viewport.width}px`);
    if (!outline.firstTopLabel || outline.firstTopLabel.color !== theme.text || outline.firstTopLabel.fontSize !== expectedOutlineTypography.fontSize || outline.firstTopLabel.lineHeight !== expectedOutlineTypography.lineHeight || outline.firstTopLabel.fontWeight !== expectedOutlineTypography.fontWeight || !outline.firstTopLabel.fontFamily.includes("Inter")) failures.push(`${theme.name} Outline top-level typography is ${JSON.stringify(outline.firstTopLabel)}`);
    if (!outline.firstLeaf || outline.firstLeaf.color !== theme.text || outline.firstLeaf.fontSize !== expectedOutlineTypography.fontSize || outline.firstLeaf.lineHeight !== expectedOutlineTypography.lineHeight || outline.firstLeaf.fontWeight !== expectedOutlineTypography.fontWeight || !outline.firstLeaf.fontFamily.includes("Inter")) failures.push(`${theme.name} Outline child typography is ${JSON.stringify(outline.firstLeaf)}`);
    const disclosure = outline.outlineDisclosure;
    if (!disclosure || disclosure.topLevelCount < 1 || disclosure.directRowCount < 1 || disclosure.rowCount !== disclosure.topLevelCount + disclosure.directRowCount) failures.push(`Outline default visible rows do not stop after direct children: ${JSON.stringify(disclosure)}`);
    if (!disclosure || disclosure.topLevelExpandableCount < 1 || disclosure.topLevelExpandedCount !== disclosure.topLevelExpandableCount || disclosure.topLevelCollapsedCount !== 0) failures.push(`Outline top-level sections do not start expanded: ${JSON.stringify(disclosure)}`);
    if (!disclosure || disclosure.directExpandableCount < 1 || disclosure.directCollapsedCount !== disclosure.directExpandableCount || disclosure.directExpandedCount !== 0) failures.push(`Outline expandable direct children do not start collapsed: ${JSON.stringify(disclosure)}`);
    if (!disclosure || disclosure.renderedDepths.some((depth) => depth !== 0)) failures.push(`Outline renders a descendant list beyond the default second visual level: ${JSON.stringify(disclosure)}`);
    if (!outline.outlineTimestamp || !/^\d{2,}:\d{2}$/.test(outline.outlineTimestamp.text) || outline.outlineTimestamp.color !== theme.muted || outline.outlineTimestamp.backgroundColor !== theme.timeBackground || outline.outlineTimestamp.fontSize !== "14px" || outline.outlineTimestamp.lineHeight !== "20px" || outline.outlineTimestamp.fontWeight !== "400" || outline.outlineTimestamp.padding !== "0px 4px" || outline.outlineTimestamp.borderRadius !== "9999px" || !outline.outlineTimestamp.fontFamily.includes("Roboto Mono") || Math.abs((outline.outlineTimestamp.iconRect?.width || 0) - 14.59) > 0.02 || outline.outlineTimestamp.iconRect?.height !== 14) failures.push(`${theme.name} Outline timestamp treatment is ${JSON.stringify(outline.outlineTimestamp)}`);
    const outlineFlow = outline.outlineFlow;
    if (viewport.width <= 1023) {
      const [firstFragment, secondFragment] = outlineFlow?.titleFragments || [];
      if (!outlineFlow || outlineFlow.labelDisplay !== "contents" || !firstFragment || Math.abs(firstFragment.x - (outlineFlow.timestamp.right + 4.5)) > 0.1 || (viewport.width <= 390 && (!secondFragment || Math.abs(secondFragment.x - outlineFlow.topic.x) > 0.1))) failures.push(`${theme.name} compact Outline title does not wrap around the timestamp: ${JSON.stringify(outlineFlow)}`);
    } else {
      const [firstFragment] = outlineFlow?.titleFragments || [];
      if (!outlineFlow || outlineFlow.labelDisplay === "contents" || !firstFragment || Math.abs(firstFragment.x - (outlineFlow.timestamp.right + 5.06)) > 0.1) failures.push(`${theme.name} Outline title/timestamp gap is ${JSON.stringify(outlineFlow)}`);
    }
    const geometry = outline.outlineGeometry;
    if (geometry?.row?.minHeight !== `${expectedOutlineTypography.rowHeight}px` || geometry?.markerColumn?.minHeight !== `${expectedOutlineTypography.rowHeight}px` || geometry?.childShell?.minHeight !== `${expectedOutlineTypography.rowHeight}px` || geometry?.markerSpacer?.rect?.height !== expectedOutlineTypography.markerSpacer || geometry?.markerSpacer?.flexBasis !== `${expectedOutlineTypography.markerSpacer}px` || geometry?.markerSpacer?.backgroundColor !== theme.canvas) failures.push(`${theme.name} Outline responsive row geometry or rail mask is ${JSON.stringify(geometry)}`);
    if (outline.topMarker?.rect?.width !== 12 || outline.topMarker?.rect?.height !== 12 || outline.topMarker.borderWidth !== "2px" || outline.topMarker.backgroundColor !== theme.canvas || outline.topMarker.ariaExpanded !== "true") failures.push(`Outline top-level marker geometry/state is ${JSON.stringify(outline.topMarker)}`);
    // Expandable direct children start closed in the reference, so their 12px
    // disclosure markers are filled. Terminal evidence markers are checked
    // separately after opening one direct child below.
    if (outline.childMarker?.rect?.width !== 12 || outline.childMarker?.rect?.height !== 12 || outline.childMarker.borderWidth !== "2px" || outline.childMarker.backgroundColor === theme.canvas || outline.childMarker.ariaExpanded !== "false") failures.push(`Outline child marker geometry/state is ${JSON.stringify(outline.childMarker)}`);
    if (outline.childRail?.borderLeftWidth !== "4px" || outline.childRail?.borderBottomWidth !== "4px") failures.push(`Outline child rail geometry is ${JSON.stringify(outline.childRail)}`);
    const legacyPseudo = outline.legacyConnectorPseudo;
    if ([legacyPseudo?.branchBefore, legacyPseudo?.branchAfter, legacyPseudo?.itemBefore, legacyPseudo?.itemAfter]
      .some((pseudo) => pseudo && (pseudo.content !== "none" || pseudo.display !== "none"))) {
      failures.push(`Outline retained legacy connector pseudo-elements: ${JSON.stringify(legacyPseudo)}`);
    }
    const expectedConnector = viewport.width >= 1024
      ? { shellPaddingLeft: "16px", railWidth: "14px" }
      : { shellPaddingLeft: "12px", railWidth: "10px" };
    const connectors = outline.connectorGeometry || [];
    if (connectors.length !== outline.firstBranch?.childCount || connectors.some((connector) => !connector)) failures.push(`Outline connector census is incomplete: ${JSON.stringify(connectors)}`);
    connectors.filter(Boolean).forEach((connector, index) => {
      if (connector.shellPaddingLeft !== expectedConnector.shellPaddingLeft || connector.shellOverflow !== "visible" || connector.clipOverflow !== "hidden") failures.push(`Outline connector wrapper ${index} is ${JSON.stringify(connector)}`);
      if (connector.railLeft !== "8px" || connector.railTop !== "-9984px" || connector.railWidth !== expectedConnector.railWidth || connector.railHeight !== "10000px" || connector.railRadius !== "6px" || connector.railZIndex !== String(-(index + 1))) failures.push(`Outline connector rail ${index} is ${JSON.stringify(connector)}`);
      if (!connector.railShadow.includes(theme.canvas)) failures.push(`Outline connector rail ${index} does not use the canvas masking ring: ${JSON.stringify(connector)}`);
      if (Math.abs(connector.parentMarkerCenterX - connector.railVerticalCenterX) > 0.5 || Math.abs(connector.childMarkerCenterY - connector.railElbowCenterY) > 0.5 || Math.abs(connector.railRightToMarkerLeft - 2) > 0.5) failures.push(`Outline connector centers are misaligned at ${index}: ${JSON.stringify(connector)}`);
    });
    if (await page.locator(".mindmap-graph-controls").count()) failures.push("Graph controls remain mounted in Outline mode");
    if (outline.horizontalOverflow > 0.5) failures.push(`Outline horizontal overflow is ${outline.horizontalOverflow}px`);
    await page.screenshot({ path: join(outputDir, `${theme.name}-${viewport.name}-outline.png`), fullPage: false });
    const nestedToggle = page.locator(".mindmap-outline-branches[data-depth='0'] .mindmap-outline-node-label[aria-expanded='false']").first();
    let terminalOutline = outline;
    if (await nestedToggle.count()) {
      await nestedToggle.click();
      terminalOutline = await readCanvas(page);
    }
    const terminalMarker = terminalOutline.terminalMarker;
    if (!terminalMarker || terminalMarker.rect?.width !== 4 || terminalMarker.rect?.height !== 4 || terminalMarker.borderWidth !== "0px" || Math.abs(terminalMarker.rect.x - terminalMarker.row.x - 4) > 0.5 || Math.abs(terminalMarker.text.x - terminalMarker.row.x - 12) > 0.5 || Math.abs(terminalMarker.row.x - terminalMarker.shell.x - Number.parseFloat(expectedConnector.shellPaddingLeft)) > 0.5) failures.push(`Outline terminal marker geometry is ${JSON.stringify(terminalMarker)}`);
    let outlineHover = null;
    if (viewport.width >= 1024) {
      const interactiveRow = page.locator(".mindmap-outline-branches[data-depth='0'] > li .mindmap-outline-row.is-interactive").first();
      if (await interactiveRow.count()) {
        await interactiveRow.hover();
        outlineHover = await interactiveRow.evaluate((element) => {
          const marker = element.querySelector(".mindmap-outline-marker");
          const markerStyle = marker ? getComputedStyle(marker) : null;
          return {
            cursor: getComputedStyle(element).cursor,
            outlineWidth: markerStyle?.outlineWidth || "",
            outlineStyle: markerStyle?.outlineStyle || "",
            outlineColor: markerStyle?.outlineColor || "",
          };
        });
        if (outlineHover.cursor !== "pointer" || outlineHover.outlineWidth !== "3px" || outlineHover.outlineStyle !== "solid" || outlineHover.outlineColor === theme.text) failures.push(`Outline hover marker state is ${JSON.stringify(outlineHover)}`);
      }
    }
    const leaf = page.locator(".mindmap-outline-branches span.mindmap-outline-node-label").first();
    if (await leaf.count()) {
      const leafSemantics = await leaf.evaluate((element) => ({ tag: element.tagName, tabIndex: element.tabIndex, ariaExpanded: element.getAttribute("aria-expanded") }));
      if (leafSemantics.tag !== "SPAN" || leafSemantics.tabIndex !== -1 || leafSemantics.ariaExpanded !== null) failures.push(`Outline inert leaf has interactive semantics: ${JSON.stringify(leafSemantics)}`);
    }
    const nestedMarkerToggle = page.locator(".mindmap-outline-branches[data-depth='0'] > li.has-children > .mindmap-outline-child-shell > .mindmap-outline-node-clip > .mindmap-outline-row .mindmap-outline-toggle").first();
    if (await nestedMarkerToggle.count()) {
      const nestedBranch = page.locator(".mindmap-outline-branches[data-depth='0'] > li.has-children").first();
      const nestedCollapse = await sampleDisclosureToggle(page, nestedBranch, nestedMarkerToggle, true);
      assertDisclosureToggle(nestedCollapse, "Outline nested marker collapse", failures);
      const nestedExpand = await sampleDisclosureToggle(page, nestedBranch, nestedMarkerToggle, false);
      assertDisclosureToggle(nestedExpand, "Outline nested marker expand", failures);
    } else {
      failures.push("Outline nested expandable marker is not an interactive disclosure control");
    }
    const toggle = page.locator(".mindmap-outline-toggle").first();
    if (await toggle.count()) {
      const branch = page.locator(".podcast-mindmap-outline > ol > li").first();
      const collapse = await sampleDisclosureToggle(page, branch, toggle, true);
      assertDisclosureToggle(collapse, "Outline viewport collapse", failures);
      const expand = await sampleDisclosureToggle(page, branch, toggle, false);
      assertDisclosureToggle(expand, "Outline viewport expand", failures);
    }
    await viewTabs.nth(1).click();
    await page.waitForFunction(() => {
      const graph = document.querySelector(".podcast-mindmap-graph");
      return graph?.getAttribute("aria-busy") === "false" && Boolean(graph.querySelector(".markmap-node")) && /scale\((?!0(?:[),]|$))[-+\d.eE]+\)/.test(graph.querySelector(":scope > g")?.getAttribute("transform") || "");
    }, null, { timeout: 15_000 });
    const graphAgain = await readCanvas(page);
    if (graphAgain.graphChildren < 1 || graphAgain.nodeCount < 1) failures.push("Graph was blank after Outline -> Graph transition");
    assertGraphContained(graphAgain, "Graph after Outline -> Graph", failures);
    assertGraphNodeContract(graphAgain, "Graph after Outline -> Graph", failures);
    if (runtimeErrors.length) failures.push(`runtime errors: ${runtimeErrors.join(" | ")}`);
    if (forbiddenRequests.length) failures.push(`unexpected API mutations: ${forbiddenRequests.join(" | ")}`);
    return { theme: theme.name, viewport, initial, afterDrag, beforeTouchDrag, afterTouchDrag, afterWheel, afterFit, afterNodeExpand, fullscreen, afterFullscreen, reveal, afterCollapse, afterExpand, outline, terminalOutline, outlineHover, graphAgain, runtimeErrors, forbiddenRequests, failures };
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
    return { theme: theme.name, viewport, runtimeErrors, failures };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const episode = mindmapFixtureEpisode;
const browser = await chromium.launch({ headless: true, executablePath: browserPath });
const results = [];
const splitResults = [];
let interaction = null;
const interactionOnly = process.env.UI_LAB_INTERACTION_ONLY === "1";
const selectedTheme = process.env.UI_LAB_THEME || "";
const selectedViewport = process.env.UI_LAB_VIEWPORT || "";
const skipInteraction = process.env.UI_LAB_SKIP_INTERACTION === "1";
try {
  if (!interactionOnly) {
    for (const theme of themes.filter((item) => !selectedTheme || item.name === selectedTheme)) {
      for (const viewport of viewports.filter((item) => !selectedViewport || item.name === selectedViewport)) results.push(await runViewport(browser, episode, viewport, theme));
      if (!selectedViewport) splitResults.push(await runSplitSurfaceContract(browser, episode, theme));
    }
  }
  if (!skipInteraction) interaction = await runInteractionContract(browser, episode);
} finally {
  await browser.close();
}

const report = { baseUrl, episode, themes, viewports, results, splitResults, interaction };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
const failures = [
  ...results.flatMap((result) => result.failures.map((failure) => `${result.theme}/${result.viewport.name}: ${failure}`)),
  ...splitResults.flatMap((result) => result.failures.map((failure) => `${result.theme}/split-1470: ${failure}`)),
  ...(interaction?.failures || []).map((failure) => `interaction/desktop-1440: ${failure}`),
];
console.log(JSON.stringify({ outputDir, episode, viewports: results.length, failures }, null, 2));
if (failures.length) process.exitCode = 1;
