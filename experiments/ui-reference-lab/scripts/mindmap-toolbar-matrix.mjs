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
const outputDir = join(artifactRoot, `${runStamp}-mindmap-toolbar-matrix`);

const viewports = [
  { name: "phone-320", width: 320, height: 720 },
  { name: "phone-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "desktop-1024", width: 1024, height: 900 },
  { name: "desktop-1440", width: 1440, height: 1000 },
];

const reference = {
  // Podwise's matched `.mindmap-container-auto-height` rule uses the compact
  // chrome offset below 1024px and the desktop chrome offset from 1024px up.
  canvasHeight: (viewport) => viewport.height - (viewport.width >= 1024 ? 24.75 : 11.75) * 16,
  viewSwitch: { width: 88, height: 40 },
  viewButton: { width: 40, height: 28 },
  download: { width: 40, height: 40 },
  graphButton: { width: 36, height: 32 },
  graphControlsWide: { width: 146, height: 34 },
  graphControlsNarrow: { width: 110, height: 34 },
  fullscreenWide: 34,
  fullscreenPhone: 32,
  trailingGap: 4,
};

async function settle(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
  });
  await page.waitForTimeout(120);
}

function closeEnough(actual, expected, tolerance = 0.8) {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance;
}

function visualChanged(before, after) {
  return ["color", "backgroundColor", "borderColor", "transform"]
    .some((key) => before[key] !== after[key]);
}

async function visualState(locator) {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      color: style.color,
      backgroundColor: style.backgroundColor,
      borderColor: style.borderColor,
      transform: style.transform,
      outlineStyle: style.outlineStyle,
      outlineWidth: Number.parseFloat(style.outlineWidth),
      focusVisible: element.matches(":focus-visible"),
    };
  });
}

async function readSurface(page) {
  return page.evaluate(() => {
    const rect = (element) => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return {
        x: Number(value.x.toFixed(2)),
        y: Number(value.y.toFixed(2)),
        width: Number(value.width.toFixed(2)),
        height: Number(value.height.toFixed(2)),
        right: Number(value.right.toFixed(2)),
        bottom: Number(value.bottom.toFixed(2)),
      };
    };
    const visible = (element) => {
      if (!element) return false;
      const style = getComputedStyle(element);
      const value = element.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0 && value.width > 0 && value.height > 0;
    };
    const colorAlpha = (value) => {
      if (!value || value === "transparent") return 0;
      const functional = value.match(/\/\s*([\d.]+)\s*\)$/);
      if (functional) return Number(functional[1]);
      const rgba = value.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/);
      return rgba ? Number(rgba[1]) : 1;
    };
    const root = document.querySelector(".podcast-mindmap");
    const content = root?.closest(".workspace-content-mindmap");
    const workspace = root?.closest(".episode-workspace");
    const toolbar = root?.querySelector(".mindmap-toolbar");
    const leading = root?.querySelector(".mindmap-toolbar-leading");
    const trailing = root?.querySelector(".mindmap-toolbar-trailing");
    const viewSwitch = root?.querySelector(".mindmap-view-switch");
    const viewButtons = [...(viewSwitch?.querySelectorAll("button") || [])];
    const download = root?.querySelector(".mindmap-download");
    const graphControls = root?.querySelector(".mindmap-graph-controls");
    const graphButtons = [...(graphControls?.querySelectorAll("button") || [])];
    const fullscreen = root?.querySelector(".mindmap-fullscreen-toggle");
    const stage = root?.querySelector(".podcast-mindmap-stage");
    const graph = root?.querySelector(".podcast-mindmap-graph");
    const outline = root?.querySelector(".podcast-mindmap-outline");
    const hint = root?.querySelector(".mindmap-hint");
    const toolbarRect = rect(toolbar);
    const rootRect = rect(root);
    const controlsRect = rect(graphControls);
    const fullscreenRect = rect(fullscreen);
    const controlsStyle = graphControls ? getComputedStyle(graphControls) : null;
    const fullscreenStyle = fullscreen ? getComputedStyle(fullscreen) : null;
    return {
      rootRect,
      rootBackground: root ? getComputedStyle(root).backgroundColor : "",
      contentRect: rect(content),
      contentBackground: content ? getComputedStyle(content).backgroundColor : "",
      contentPadding: content ? getComputedStyle(content).padding : "",
      workspaceRect: rect(workspace),
      toolbarRect,
      leadingRect: rect(leading),
      trailingRect: rect(trailing),
      viewSwitchRect: rect(viewSwitch),
      viewButtons: viewButtons.map((button) => ({
        rect: rect(button),
        selected: button.getAttribute("aria-selected"),
        icon: rect(button.querySelector("svg")),
      })),
      downloadRect: rect(download),
      downloadIcon: rect(download?.querySelector("svg")),
      controlsRect,
      controlsSurface: controlsStyle ? {
        backgroundColor: controlsStyle.backgroundColor,
        backgroundAlpha: colorAlpha(controlsStyle.backgroundColor),
        restingAlpha: controlsStyle.getPropertyValue("--ui-glass-resting-alpha").trim(),
        backdropFilter: controlsStyle.backdropFilter,
      } : null,
      graphButtons: graphButtons.map((button) => ({
        className: button.className,
        label: button.getAttribute("aria-label") || "",
        visible: visible(button),
        rect: rect(button),
        icon: rect(button.querySelector("svg") || button.querySelector(".mindmap-recursive-icon")),
      })),
      fullscreenRect,
      fullscreenSurface: fullscreenStyle ? {
        backgroundColor: fullscreenStyle.backgroundColor,
        backgroundAlpha: colorAlpha(fullscreenStyle.backgroundColor),
        restingAlpha: fullscreenStyle.getPropertyValue("--ui-glass-resting-alpha").trim(),
        backdropFilter: fullscreenStyle.backdropFilter,
      } : null,
      fullscreenIcon: rect(fullscreen?.querySelector("svg")),
      trailingGap: controlsRect && fullscreenRect ? Number((fullscreenRect.x - controlsRect.right).toFixed(2)) : null,
      stageRect: rect(stage),
      stageCount: root?.querySelectorAll(".podcast-mindmap-stage").length || 0,
      graphRect: rect(graph),
      graphBusy: graph?.getAttribute("aria-busy"),
      graphChildren: graph?.childElementCount || 0,
      graphMarkupLength: graph?.innerHTML.length || 0,
      graphBackground: graph ? getComputedStyle(graph).backgroundColor : "",
      outlineRect: rect(outline),
      outlineBackground: outline ? getComputedStyle(outline).backgroundColor : "",
      trailingCount: root?.querySelectorAll(".mindmap-toolbar-trailing").length || 0,
      fullscreenCount: root?.querySelectorAll(".mindmap-fullscreen-toggle").length || 0,
      zoom: Number.parseFloat(graphControls?.getAttribute("data-zoom") || "NaN"),
      activeView: viewButtons.findIndex((button) => button.getAttribute("aria-selected") === "true"),
      toolbarText: toolbar?.innerText.replace(/\s+/g, "") || "",
      hint: hint ? {
        rect: rect(hint),
        clipPath: getComputedStyle(hint).clipPath,
        overflow: getComputedStyle(hint).overflow,
      } : null,
      toolbarContained: Boolean(rootRect && toolbarRect && toolbarRect.x >= rootRect.x - .5 && toolbarRect.right <= rootRect.right + .5),
      controlsContained: Boolean(rootRect && leading && trailing && rect(leading).x >= rootRect.x - .5 && rect(trailing).right <= rootRect.right + .5),
      horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      viewportWidth: innerWidth,
    };
  });
}

function checkInitial(state, viewport, failures) {
  const narrow = viewport.width <= 360;
  const phone = viewport.width < 640;
  if (state.activeView !== 1) failures.push(`default view index is ${state.activeView}, expected graph at index 1`);
  if (!closeEnough(state.viewSwitchRect?.width, reference.viewSwitch.width) || !closeEnough(state.viewSwitchRect?.height, reference.viewSwitch.height)) failures.push(`view switch is ${state.viewSwitchRect?.width}×${state.viewSwitchRect?.height}`);
  if (state.viewButtons.length !== 2 || state.viewButtons.some((button) => !closeEnough(button.rect?.width, reference.viewButton.width) || !closeEnough(button.rect?.height, reference.viewButton.height))) failures.push("view buttons are not two 40×28 controls");
  if (!closeEnough(state.downloadRect?.width, reference.download.width) || !closeEnough(state.downloadRect?.height, reference.download.height)) failures.push(`download control is ${state.downloadRect?.width}×${state.downloadRect?.height}`);
  const expectedGraphControls = narrow ? reference.graphControlsNarrow : reference.graphControlsWide;
  if (!closeEnough(state.controlsRect?.width, expectedGraphControls.width) || !closeEnough(state.controlsRect?.height, expectedGraphControls.height)) failures.push(`graph controls are ${state.controlsRect?.width}×${state.controlsRect?.height}, expected ${expectedGraphControls.width}×${expectedGraphControls.height}`);
  const visibleGraphButtons = state.graphButtons.filter((button) => button.visible);
  if (visibleGraphButtons.length !== (narrow ? 3 : 4)) failures.push(`${visibleGraphButtons.length} graph controls are visible`);
  if (visibleGraphButtons.some((button) => !closeEnough(button.rect?.width, reference.graphButton.width) || !closeEnough(button.rect?.height, reference.graphButton.height))) failures.push("a graph control is not 36×32");
  if (Boolean(state.graphButtons.find((button) => button.className.includes("mindmap-zoom-in"))?.visible) === narrow) failures.push("Zoom In visibility does not follow the 320/390 contract");
  const fullscreenSize = phone ? reference.fullscreenPhone : reference.fullscreenWide;
  if (!closeEnough(state.fullscreenRect?.width, fullscreenSize) || !closeEnough(state.fullscreenRect?.height, fullscreenSize)) failures.push(`fullscreen control is ${state.fullscreenRect?.width}×${state.fullscreenRect?.height}`);
  if (!closeEnough(state.trailingGap, reference.trailingGap)) failures.push(`zoom-to-fullscreen gap is ${state.trailingGap}px`);
  if (state.controlsSurface?.restingAlpha !== "18%" || state.controlsSurface.backgroundAlpha < .15 || state.controlsSurface.backgroundAlpha > .21 || state.controlsSurface.backdropFilter !== "none") failures.push(`graph control glass surface is ${JSON.stringify(state.controlsSurface)}`);
  if (state.fullscreenSurface?.restingAlpha !== "18%" || state.fullscreenSurface.backgroundAlpha < .15 || state.fullscreenSurface.backgroundAlpha > .21 || state.fullscreenSurface.backdropFilter !== "none") failures.push(`fullscreen glass surface is ${JSON.stringify(state.fullscreenSurface)}`);
  const expectedCanvasHeight = reference.canvasHeight(viewport);
  if (!closeEnough(state.stageRect?.height, expectedCanvasHeight) || !closeEnough(state.graphRect?.height, expectedCanvasHeight)) failures.push(`canvas height is ${state.stageRect?.height}/${state.graphRect?.height}px, expected ${expectedCanvasHeight}px`);
  if (state.graphBusy !== "false" || state.graphChildren < 1 || state.graphMarkupLength < 100) failures.push("graph canvas is busy, empty, or blank");
  if (!state.graphBackground || state.graphBackground === "rgba(0, 0, 0, 0)") failures.push("graph canvas has a transparent background");
  if (state.contentBackground !== state.graphBackground) failures.push(`Mindmap pane and Graph canvas colors differ: ${state.contentBackground}/${state.graphBackground}`);
  if (!state.contentRect || !state.workspaceRect || Math.abs(state.contentRect.x - state.workspaceRect.x) > .5 || Math.abs(state.contentRect.right - state.workspaceRect.right) > 1.5) failures.push(`Mindmap surface does not span the episode pane: ${JSON.stringify({ content: state.contentRect, workspace: state.workspaceRect })}`);
  const expectedPadding = viewport.width < 640 ? "16px 14px 0px" : viewport.width < 1024 ? "16px 20px 0px" : "16px 24px 0px";
  if (state.contentPadding !== expectedPadding) failures.push(`Mindmap pane padding is ${state.contentPadding}, expected ${expectedPadding}`);
  if (state.toolbarText) failures.push(`toolbar exposes visible text: ${state.toolbarText}`);
  const standardIcons = [...state.viewButtons.map((button) => button.icon), state.downloadIcon, state.fullscreenIcon].filter(Boolean);
  if (standardIcons.some((icon) => !closeEnough(icon.width, 16, 1.1) || !closeEnough(icon.height, 16, 1.1))) failures.push("one or more standard toolbar icons are not 16px");
  if (visibleGraphButtons.some((button) => !button.icon || !closeEnough(button.icon.width, 20, 1.1) || !closeEnough(button.icon.height, 20, 1.1))) failures.push("one or more Markmap graph icons are not 20px");
  if (!state.hint || !closeEnough(state.hint.rect?.width, 1) || !closeEnough(state.hint.rect?.height, 1) || state.hint.clipPath !== "inset(50%)" || state.hint.overflow !== "hidden") failures.push("reference-absent interaction hint remains visually exposed");
  if (!state.toolbarContained || !state.controlsContained) failures.push("toolbar controls leave the mind-map bounds");
  if (state.horizontalOverflow > .5) failures.push(`horizontal overflow is ${state.horizontalOverflow}px`);
}

async function runViewport(browser, episode, viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: "reduce", colorScheme: "light", acceptDownloads: true });
  await context.addInitScript(() => {
    localStorage.setItem("shengzhi-locale", "zh");
    localStorage.setItem("shengzhi-theme", "light");
    localStorage.setItem("shengzhi-content-size", "m");
  });
  const page = await context.newPage();
  const forbiddenRequests = await installMindmapFixtureRoutes(page);
  const runtimeErrors = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  const failures = [];
  try {
    await page.goto(`${baseUrl}/dashboard/episodes/${episode.id}`, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await page.locator(".workspace-tabs button").filter({ hasText: "思维导图" }).click();
    // Podwise is list-first on mobile; this toolbar matrix targets the Graph
    // controls, so select that tab explicitly before measuring the canvas.
    if (viewport.width < 768) await page.locator(".mindmap-view-switch [role='tab']").nth(1).click();
    const graph = page.locator(".podcast-mindmap-graph");
    await graph.waitFor({ state: "visible", timeout: 15_000 });
    await page.waitForFunction(() => {
      const canvas = document.querySelector(".podcast-mindmap-graph");
      return canvas?.getAttribute("aria-busy") === "false" && Boolean(canvas.querySelector(".markmap-node"));
    }, null, { timeout: 15_000 });
    await page.locator(".podcast-mindmap").scrollIntoViewIfNeeded();
    await page.waitForFunction(() => {
      const canvas = document.querySelector(".podcast-mindmap-graph");
      return canvas?.getAttribute("aria-busy") === "false" && Boolean(canvas.querySelector(".markmap-node"));
    }, null, { timeout: 15_000 });
    await page.waitForTimeout(100);

    const initial = await readSurface(page);
    checkInitial(initial, viewport, failures);
    await page.screenshot({ path: join(outputDir, `${viewport.name}.png`), fullPage: false });

    const downloadButton = page.locator(".mindmap-download");
    const defaultVisual = await visualState(downloadButton);
    await downloadButton.hover();
    const hoverVisual = await visualState(downloadButton);
    if (!visualChanged(defaultVisual, hoverVisual)) failures.push("Download hover has no visible reference feedback");

    await downloadButton.focus();
    // Programmatic focus alone is not :focus-visible in Chromium; enter
    // keyboard modality and return to the same control with Tab navigation.
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    const focusVisual = await visualState(downloadButton);
    if (!focusVisual.focusVisible || focusVisual.outlineStyle !== "solid" || focusVisual.outlineWidth < 1.5) failures.push("keyboard focus treatment is missing");

    const fitButton = page.locator(".mindmap-fit");
    const fitBox = await fitButton.boundingBox();
    let pointerDownVisual = null;
    if (fitBox) {
      await page.mouse.move(fitBox.x + fitBox.width / 2, fitBox.y + fitBox.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(70);
      pointerDownVisual = await visualState(fitButton);
      await page.mouse.move(0, 0);
      await page.mouse.up();
      if (pointerDownVisual.transform === "none" || pointerDownVisual.transform === "matrix(1, 0, 0, 1, 0, 0)") failures.push("pointer-down feedback does not compress the icon button");
    } else {
      failures.push("Fit button has no pointer target");
    }

    const controls = page.locator(".mindmap-graph-controls");
    const initialZoom = Number.parseFloat(await controls.getAttribute("data-zoom"));
    const zoomIn = page.locator(".mindmap-zoom-in");
    if (viewport.width > 360) {
      await zoomIn.click();
      await page.waitForFunction((previous) => Number.parseFloat(document.querySelector(".mindmap-graph-controls")?.getAttribute("data-zoom") || "0") > previous, initialZoom);
    }
    const beforeZoomOut = Number.parseFloat(await controls.getAttribute("data-zoom"));
    await page.locator(".mindmap-zoom-out").click();
    if (beforeZoomOut > .31) {
      await page.waitForFunction((previous) => Number.parseFloat(document.querySelector(".mindmap-graph-controls")?.getAttribute("data-zoom") || "9") < previous, beforeZoomOut);
    } else if (Number.parseFloat(await controls.getAttribute("data-zoom")) !== beforeZoomOut) {
      failures.push("Zoom Out changed the clamped 30% lower bound");
    }
    await fitButton.click();
    const fittedZoom = Number.parseFloat(await controls.getAttribute("data-zoom"));
    if (!Number.isFinite(fittedZoom) || fittedZoom < .3 || fittedZoom > 1.7) failures.push(`Fit produced invalid zoom ${fittedZoom}`);

    const recursive = page.locator(".mindmap-toggle-recursive");
    if (await recursive.getAttribute("aria-pressed") !== "false") failures.push("graph is not initially expanded");
    await recursive.click();
    await page.waitForFunction(() => document.querySelector(".mindmap-toggle-recursive")?.getAttribute("aria-pressed") === "true");
    await page.waitForFunction(() => {
      const canvas = document.querySelector(".podcast-mindmap-graph");
      return canvas?.getAttribute("aria-busy") === "false" && canvas.childElementCount > 0;
    }, null, { timeout: 15_000 });
    if (await graph.evaluate((element) => element.childElementCount) < 1) failures.push("recursive collapse blanked the canvas");

    const fullscreenButton = page.locator(".mindmap-fullscreen-toggle");
    await fullscreenButton.click();
    await page.locator(".podcast-mindmap.mindmap-fullscreen").waitFor({ state: "visible" });
    const fullscreenState = await page.locator(".podcast-mindmap.mindmap-fullscreen").evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const stage = element.querySelector(".podcast-mindmap-stage")?.getBoundingClientRect();
      const graph = element.querySelector(".podcast-mindmap-graph")?.getBoundingClientRect();
      const leading = element.querySelector(".mindmap-toolbar-leading");
      const style = getComputedStyle(element);
      return {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        stage: stage ? { x: stage.x, y: stage.y, width: stage.width, height: stage.height } : null,
        graph: graph ? { x: graph.x, y: graph.y, width: graph.width, height: graph.height } : null,
        leadingDisplay: leading ? getComputedStyle(leading).display : "",
        borderRadius: style.borderRadius,
        boxShadow: style.boxShadow,
        bodyOverflow: document.body.style.overflow,
        visualViewport: window.visualViewport ? { width: window.visualViewport.width, height: window.visualViewport.height } : { width: innerWidth, height: innerHeight },
      };
    });
    if (!closeEnough(fullscreenState.x, 0) || !closeEnough(fullscreenState.y, 0) || !closeEnough(fullscreenState.width, fullscreenState.visualViewport.width, 1) || !closeEnough(fullscreenState.height, fullscreenState.visualViewport.height, 1) || !closeEnough(fullscreenState.stage?.height, fullscreenState.visualViewport.height, 1) || !closeEnough(fullscreenState.graph?.height, fullscreenState.visualViewport.height, 1) || fullscreenState.leadingDisplay !== "none" || fullscreenState.borderRadius !== "0px" || fullscreenState.boxShadow !== "none" || fullscreenState.bodyOverflow !== "hidden") failures.push(`fullscreen geometry or scroll lock differs: ${JSON.stringify(fullscreenState)}`);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector(".podcast-mindmap")?.classList.contains("mindmap-fullscreen"));
    if (await page.evaluate(() => document.body.style.overflow === "hidden")) failures.push("Escape did not restore document scrolling");
    if (!await fullscreenButton.evaluate((element) => element === document.activeElement)) failures.push("Escape did not restore focus to the fullscreen trigger");

    const downloadPromise = page.waitForEvent("download", { timeout: 8_000 });
    await downloadButton.click();
    const download = await downloadPromise;
    const suggestedFilename = download.suggestedFilename();
    if (!suggestedFilename.endsWith(".svg")) failures.push(`graph download is ${suggestedFilename}, expected SVG`);
    await download.cancel().catch(() => {});

    const viewTabs = page.locator(".mindmap-view-switch [role='tab']");
    await viewTabs.nth(0).click();
    await page.locator(".podcast-mindmap-outline").waitFor({ state: "visible" });
    const outlineState = await readSurface(page);
    if (await page.locator(".mindmap-graph-controls").count()) failures.push("graph controls remain mounted in outline view");
    if (outlineState.fullscreenCount) failures.push("Fullscreen remains mounted in Outline view");
    if (outlineState.trailingCount) failures.push("the trailing Graph toolbar remains mounted in Outline view");
    if (outlineState.stageCount || outlineState.graphRect) failures.push("the fixed Graph canvas remains mounted in Outline view");
    if (outlineState.rootBackground !== "rgba(0, 0, 0, 0)" || outlineState.outlineBackground !== "rgba(0, 0, 0, 0)") failures.push(`Outline still paints an independent canvas: ${outlineState.rootBackground}/${outlineState.outlineBackground}`);
    if (!outlineState.rootRect || !outlineState.outlineRect || Math.abs(outlineState.rootRect.height - outlineState.outlineRect.height) > .5) failures.push(`Outline does not own the natural Mindmap height: ${JSON.stringify({ root: outlineState.rootRect, outline: outlineState.outlineRect })}`);
    if (await viewTabs.nth(0).getAttribute("aria-selected") !== "true") failures.push("outline tab does not expose its selected state");
    await viewTabs.nth(1).click();
    await page.waitForFunction(() => document.querySelector(".podcast-mindmap-graph")?.getAttribute("aria-busy") === "false");

    if (runtimeErrors.length) failures.push(`runtime errors: ${runtimeErrors.join(" | ")}`);
    if (forbiddenRequests.length) failures.push(`unexpected API mutations: ${forbiddenRequests.join(" | ")}`);
    return { viewport, initial, interactions: { defaultVisual, hoverVisual, focusVisual, pointerDownVisual, initialZoom, fittedZoom, suggestedFilename, fullscreenState }, runtimeErrors, forbiddenRequests, failures };
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
    return { viewport, runtimeErrors, failures };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const episode = mindmapFixtureEpisode;
const browser = await chromium.launch({ headless: true, executablePath: browserPath });
const results = [];
try {
  for (const viewport of viewports) results.push(await runViewport(browser, episode, viewport));
} finally {
  await browser.close();
}

const report = { baseUrl, reference, episode, results };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
const failures = results.flatMap((result) => result.failures.map((failure) => `${result.viewport.name}: ${failure}`));
console.log(JSON.stringify({ outputDir, episode, viewports: results.length, failures }, null, 2));
if (failures.length) process.exitCode = 1;
