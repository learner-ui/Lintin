#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { installMindmapFixtureRoutes, mindmapFixtureEpisode } from "./mindmap-browser-fixture.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const labRoot = resolve(scriptDir, "..");
const artifactRoot = join(labRoot, "artifacts");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const browserPath = process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const runStamp = new Date().toISOString().replace(/[:.]/g, "-");
const outputDir = join(artifactRoot, `${runStamp}-episode-split-matrix`);

const viewports = [
  { name: "phone-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "tablet-1024", width: 1024, height: 900 },
  { name: "desktop-1280", width: 1280, height: 900 },
  { name: "desktop-1440", width: 1440, height: 900 },
  { name: "desktop-2048", width: 2048, height: 1110 },
];

async function readSplit(page) {
  return page.evaluate(() => {
    const rect = (element) => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return {
        x: +value.x.toFixed(2),
        y: +value.y.toFixed(2),
        width: +value.width.toFixed(2),
        height: +value.height.toFixed(2),
        right: +value.right.toFixed(2),
        bottom: +value.bottom.toFixed(2),
      };
    };
    const visible = (element) => Boolean(element && getComputedStyle(element).display !== "none" && getComputedStyle(element).visibility !== "hidden" && element.getBoundingClientRect().width > 0);
    const layout = document.querySelector(".episode-layout");
    const appShell = document.querySelector(".app-shell");
    const sidebar = document.querySelector(".sidebar");
    const sidebarNav = document.querySelector(".sidebar .side-nav");
    const mainStage = document.querySelector(".main-stage");
    const workspace = document.querySelector(".episode-workspace");
    const panel = document.querySelector(".workspace-side-panel");
    const card = document.querySelector(".workspace-pane-card");
    const actions = [...document.querySelectorAll(".episode-actions > .episode-action-group:first-child > button, .episode-actions > .episode-action-group:first-child > .action-popover-wrap")];
    const directButtons = [...document.querySelectorAll(".episode-actions > .episode-action-group:first-child button")].filter(visible).map((item) => item.className);
    const actionMenu = document.querySelector(".episode-actions .action-menu");
    const panelScroll = document.querySelector(".workspace-pane-scroll");
    const topbar = document.querySelector(".episode-topbar");
    const scrim = document.querySelector(".dashboard-scroll-scrim");
    const back = document.querySelector(".episode-topbar-back");
    const swap = document.querySelector(".workspace-pane-swap");
    const exportButton = document.querySelector(".episode-actions-right button[aria-label='导出'], .episode-actions-right button[aria-label='Export']");
    const translateButton = document.querySelector(".episode-actions-right button[aria-label='翻译'], .episode-actions-right button[aria-label='Translate']");
    const tabs = document.querySelector(".workspace-tabs");
    const tabButtons = [...document.querySelectorAll(".workspace-tabs button")].filter(visible);
    const viewControls = document.querySelector(".workspace-view-controls");
    const transcriptViewButton = [...document.querySelectorAll(".workspace-view-controls button")].find((button) => /逐字稿|Transcript/i.test(button.getAttribute("aria-label") || ""));
    const transcriptViewIcon = transcriptViewButton?.querySelector("svg");
    const swapIcon = swap?.querySelector("svg");
    const panelHeading = document.querySelector(".workspace-pane-heading");
    const panelReader = document.querySelector(".workspace-pane-scroll .transcript-variant-panel");
    const workspaceContent = document.querySelector(".episode-workspace .workspace-content");
    const mainTranscriptCount = document.querySelectorAll(".episode-workspace .transcript-variant-page").length;
    const sideTranscriptCount = document.querySelectorAll(".workspace-side-panel .transcript-variant-panel").length;
    const panelScrollStyle = panelScroll ? getComputedStyle(panelScroll) : null;
    const firstTranscriptCopy = document.querySelector(".workspace-side-panel .transcript-turn-copy");
    const transcriptToolRail = document.querySelector(".workspace-side-panel .transcript-tool-rail");
    const toolButtons = [...document.querySelectorAll(".workspace-side-panel .transcript-tool-button")].filter(visible);
    const toolDefaultStyles = toolButtons.map((button) => {
      const style = getComputedStyle(button);
      return { background: style.backgroundColor, border: style.borderColor, backdropFilter: style.backdropFilter, transition: style.transitionDuration };
    });
    const layoutStyle = layout ? getComputedStyle(layout) : null;
    const panelStyle = panel ? getComputedStyle(panel) : null;
    const cardStyle = card ? getComputedStyle(card) : null;
    const tabsStyle = tabs ? getComputedStyle(tabs) : null;
    const compactAction = (button) => {
      if (!button) return null;
      const label = button.querySelector("span");
      const icon = button.querySelector("svg");
      const style = getComputedStyle(button);
      const labelStyle = label ? getComputedStyle(label) : null;
      return {
        rect: rect(button),
        icon: rect(icon),
        minWidth: style.minWidth,
        flexShrink: style.flexShrink,
        labelRect: rect(label),
        labelPosition: labelStyle?.position || "",
        labelOverflow: labelStyle?.overflow || "",
      };
    };
    return {
      viewport: { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight },
      appShell: rect(appShell),
      sidebar: rect(sidebar),
      sidebarNav: rect(sidebarNav),
      mainStage: rect(mainStage),
      layout: rect(layout),
      layoutDisplay: layoutStyle?.display || "",
      gridTemplateColumns: layoutStyle?.gridTemplateColumns || "",
      workspace: rect(workspace),
      panel: rect(panel),
      panelPosition: panelStyle?.position || "",
      panelOverflow: panelStyle?.overflow || "",
      panelSurface: panelStyle ? {
        background: panelStyle.backgroundColor,
        border: panelStyle.border,
        borderRadius: panelStyle.borderRadius,
        boxShadow: panelStyle.boxShadow,
        backdropFilter: panelStyle.backdropFilter,
      } : null,
      card: rect(card),
      cardSurface: cardStyle ? {
        background: cardStyle.backgroundColor,
        border: cardStyle.border,
        borderRadius: cardStyle.borderRadius,
        boxShadow: cardStyle.boxShadow,
        backdropFilter: cardStyle.backdropFilter,
      } : null,
      panelScroll: rect(panelScroll),
      topbar: rect(topbar),
      scrim: rect(scrim),
      back: rect(back),
      swap: rect(swap),
      exportButton: compactAction(exportButton),
      translateButton: compactAction(translateButton),
      tabs: rect(tabs),
      tabsClientWidth: tabs?.clientWidth || 0,
      tabsScrollWidth: tabs?.scrollWidth || 0,
      tabsClientHeight: tabs?.clientHeight || 0,
      tabsScrollHeight: tabs?.scrollHeight || 0,
      tabsOverflowX: tabsStyle?.overflowX || "",
      tabsScrollbarWidth: tabsStyle?.scrollbarWidth || "",
      tabsWebkitScrollbarDisplay: tabs ? getComputedStyle(tabs, "::-webkit-scrollbar").display : "",
      tabVisibleSvgCount: tabButtons.reduce((count, button) => count + [...button.querySelectorAll("svg")].filter(visible).length, 0),
      viewControls: rect(viewControls),
      transcriptViewIcon: transcriptViewIcon ? {
        rect: rect(transcriptViewIcon),
        className: transcriptViewIcon.getAttribute("class") || "",
        rectCount: transcriptViewIcon.querySelectorAll("rect").length,
        pathData: [...transcriptViewIcon.querySelectorAll("path")].map((path) => path.getAttribute("d") || ""),
      } : null,
      swapIcon: swapIcon ? {
        rect: rect(swapIcon),
        className: swapIcon.getAttribute("class") || "",
        pathCount: swapIcon.querySelectorAll("path").length,
      } : null,
      panelHeading: rect(panelHeading),
      panelReader: rect(panelReader),
      workspaceContentClass: workspaceContent?.className || "",
      mainTranscriptCount,
      sideTranscriptCount,
      firstTranscriptCopy: rect(firstTranscriptCopy),
      panelScrollPadding: panelScrollStyle ? {
        top: panelScrollStyle.paddingTop,
        right: panelScrollStyle.paddingRight,
        bottom: panelScrollStyle.paddingBottom,
        left: panelScrollStyle.paddingLeft,
      } : null,
      transcriptToolRail: rect(transcriptToolRail),
      transcriptTools: toolButtons.map(rect),
      transcriptToolSurface: toolButtons.map((item) => ({
        glassClass: item.classList.contains("ui-glass-control"),
        surfaceAttribute: item.getAttribute("data-ui-surface") || "",
      })),
      transcriptToolDefaultStyles: toolDefaultStyles,
      transcriptToolCount: toolButtons.length,
      transcriptToolNames: toolButtons.map((item) => item.getAttribute("aria-label") || ""),
      actionCount: directButtons.length,
      directButtons,
      actionMenuMounted: Boolean(actionMenu),
      actionMenuCompactCount: actionMenu ? actionMenu.querySelectorAll(".action-menu-compact-only").length : 0,
      horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

async function readTranscriptToolStyle(locator) {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    const bounds = element.getBoundingClientRect();
    return {
      background: style.backgroundColor,
      border: style.borderColor,
      color: style.color,
      opacity: style.opacity,
      transform: style.transform,
      boxShadow: style.boxShadow,
      backdropFilter: style.backdropFilter,
      width: +bounds.width.toFixed(2),
      height: +bounds.height.toFixed(2),
    };
  });
}

async function readSwapBorderPaint(page, swap) {
  if (!swap) return null;
  const screenshot = PNG.sync.read(await page.screenshot({ type: "png" }));
  const sample = (x, y) => {
    const px = Math.max(0, Math.min(screenshot.width - 1, Math.round(x)));
    const py = Math.max(0, Math.min(screenshot.height - 1, Math.round(y)));
    const index = (py * screenshot.width + px) * 4;
    return [...screenshot.data.slice(index, index + 4)];
  };
  const contrast = (left, right) => left.slice(0, 3).reduce((total, value, index) => total + Math.abs(value - right[index]), 0);
  const y = swap.y + swap.height / 2;
  const left = sample(swap.x, y);
  const leftInside = sample(swap.x + 2, y);
  const right = sample(swap.right - 1, y);
  const rightInside = sample(swap.right - 3, y);
  return {
    left,
    right,
    leftContrast: contrast(left, leftInside),
    rightContrast: contrast(right, rightInside),
    leftContinuous: contrast(left, leftInside) > 8,
    rightContinuous: contrast(right, rightInside) > 8,
  };
}

async function runViewport(browser, episode, viewport) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    hasTouch: viewport.width <= 768,
    isMobile: viewport.width <= 768,
    reducedMotion: "reduce",
    colorScheme: "light",
  });
  await context.addInitScript(() => {
    localStorage.setItem("shengzhi-locale", "zh");
    localStorage.setItem("shengzhi-theme", "light");
    localStorage.setItem("shengzhi-content-size", "m");
  });
  const page = await context.newPage();
  const forbiddenRequests = await installMindmapFixtureRoutes(page);
  const failures = [];
  const runtimeErrors = [];
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  try {
    await page.goto(`${baseUrl}/dashboard/episodes/${episode.id}`, { waitUntil: "networkidle", timeout: 45_000 });
    await page.waitForTimeout(180);
    const splitButton = page.locator(".workspace-view-controls button").nth(1);
    await splitButton.evaluate((element) => (element instanceof HTMLElement ? element.click() : undefined));
    await page.locator(".workspace-side-panel").waitFor({ state: "visible", timeout: 15_000 });
    await page.waitForTimeout(180);
    const state = await readSplit(page);
    const wide = viewport.width > 1180;
    if (wide) state.swapBorderPaint = await readSwapBorderPaint(page, state.swap);
    if (state.horizontalOverflow > 0.5) failures.push(`horizontal overflow is ${state.horizontalOverflow}px`);
    if (state.mainTranscriptCount !== 0 || state.sideTranscriptCount !== 1) failures.push(`split transcript ownership is duplicated or missing: ${JSON.stringify({ main: state.mainTranscriptCount, side: state.sideTranscriptCount, content: state.workspaceContentClass })}`);
    if (state.transcriptToolCount !== 2) failures.push(`transcript tool rail is not Search + More: ${JSON.stringify(state.transcriptToolNames)}`);
   if (!state.transcriptViewIcon?.className.includes("lucide-columns2") || state.transcriptViewIcon.rectCount !== 1 || !state.transcriptViewIcon.pathData.some((value) => value === "M12 3v18")) failures.push(`Transcript split icon does not expose the complete two-column SVG structure: ${JSON.stringify(state.transcriptViewIcon)}`);
   if (!state.swapIcon?.className.includes("lucide-arrow-left-right") || state.swapIcon.pathCount !== 4) failures.push(`Pane swap icon is incomplete or still a text fallback: ${JSON.stringify(state.swapIcon)}`);
    if (!state.swapIcon?.rect || Math.abs(state.swapIcon.rect.width - 18) > 0.5 || Math.abs(state.swapIcon.rect.height - 18) > 0.5) failures.push(`Pane swap icon is not the intended 18px visible glyph: ${JSON.stringify(state.swapIcon)}`);
    if (state.transcriptToolSurface.some((surface) => !surface.glassClass || surface.surfaceAttribute !== "glass")) failures.push(`Transcript panel tools did not opt into the shared glass surface: ${JSON.stringify(state.transcriptToolSurface)}`);
    if (state.actionCount !== 2 || !state.directButtons.some((name) => name.includes("play-button")) || !state.directButtons.some((name) => name.includes("more-button"))) failures.push(`desktop action rail is not Play + More: ${JSON.stringify(state.directButtons)}`);
    if (state.tabsScrollHeight !== state.tabsClientHeight) failures.push(`split tabs expose a vertical native track: ${JSON.stringify({ clientHeight: state.tabsClientHeight, scrollHeight: state.tabsScrollHeight })}`);
    if (state.tabsScrollbarWidth !== "none" || state.tabsWebkitScrollbarDisplay !== "none") failures.push(`split tabs do not hide the native scrollbar: ${JSON.stringify({ scrollbarWidth: state.tabsScrollbarWidth, webkitDisplay: state.tabsWebkitScrollbarDisplay, overflowX: state.tabsOverflowX })}`);
    if (wide && state.tabsScrollWidth !== state.tabsClientWidth) failures.push(`wide split tabs overflow their visual rail: ${JSON.stringify({ clientWidth: state.tabsClientWidth, scrollWidth: state.tabsScrollWidth })}`);
    if (wide && state.tabVisibleSvgCount !== 0) failures.push(`wide split tabs still show ${state.tabVisibleSvgCount} SVG icons`);
    for (const [label, action] of [["Export", state.exportButton], ["Translate", state.translateButton]]) {
      if (!action?.rect || Math.abs(action.rect.width - 42) > 0.5 || Math.abs(action.rect.height - 36) > 0.5) failures.push(`${label} is not a 42x36 compact split action: ${JSON.stringify(action)}`);
      if (!action?.icon || Math.abs(action.icon.width - 16) > 0.5 || Math.abs(action.icon.height - 16) > 0.5) failures.push(`${label} icon is not 16x16: ${JSON.stringify(action)}`);
      if (!action?.labelRect || action.labelRect.width > 1.5 || action.labelRect.height > 1.5 || action.labelPosition !== "absolute" || action.labelOverflow !== "hidden") failures.push(`${label} label is still visually present in split mode: ${JSON.stringify(action)}`);
    }
    if (wide) {
      if (state.layoutDisplay !== "grid") failures.push(`wide split layout display is ${state.layoutDisplay}`);
      if (!state.sidebar || Math.abs(state.sidebar.width - 176) > 1 || !state.sidebarNav || Math.abs(state.sidebarNav.width - 151) > 1) failures.push(`wide desktop shell does not match the observed Podwise 176/151px geometry: ${JSON.stringify({ sidebar: state.sidebar, sidebarNav: state.sidebarNav })}`);
      if (!state.mainStage || Math.abs(state.mainStage.x - 176) > 1) failures.push(`wide main stage does not begin after the observed 176px sidebar: ${JSON.stringify(state.mainStage)}`);
      if (!state.workspace || !state.panel || Math.abs(state.workspace.width - state.panel.width) > 2) failures.push(`wide split panes are not balanced: ${JSON.stringify({ workspace: state.workspace, panel: state.panel })}`);
      if (!state.workspace || !state.panel || Math.abs((state.panel.x - state.workspace.right) - 8) > 1 || Math.abs((state.viewport.width - state.panel.right) - 8) > 1) failures.push(`wide split seam/right safe edge do not match the observed 8px Podwise geometry: ${JSON.stringify({ workspace: state.workspace, panel: state.panel, viewport: state.viewport })}`);
      if (!state.card || state.card.right > viewport.width + 0.5 || state.card.x < state.panel.x - 0.5) failures.push(`wide transcript card escapes its pane: ${JSON.stringify({ card: state.card, panel: state.panel })}`);
      if (!state.panelSurface || !state.cardSurface || state.panelSurface.background === state.cardSurface.background) failures.push(`wide Transcript pane and card do not expose a distinct boundary surface: ${JSON.stringify({ panelSurface: state.panelSurface, cardSurface: state.cardSurface })}`);
      if (!state.cardSurface || !state.cardSurface.background.includes("/ 0.7") || state.cardSurface.backdropFilter !== "blur(24px) saturate(1.5)" || !state.cardSurface.boxShadow.includes("0.05")) failures.push(`wide Transcript card does not use the reference glass boundary treatment: ${JSON.stringify(state.cardSurface)}`);
      if (!state.cardSurface || state.cardSurface.borderRadius !== "12px" || !state.cardSurface.border.includes("1px")) failures.push(`wide Transcript card boundary geometry is not visibly bounded: ${JSON.stringify(state.cardSurface)}`);
      if (!state.workspace || state.workspace.height < viewport.height - 1) failures.push(`wide workspace does not fill viewport: ${JSON.stringify(state.workspace)}`);
      if (!state.topbar || !state.scrim || Math.abs(state.topbar.x - state.workspace.x) > 1 || Math.abs(state.topbar.right - state.workspace.right) > 1) failures.push(`normal split chrome is not clipped to the main pane: ${JSON.stringify({ topbar: state.topbar, scrim: state.scrim, workspace: state.workspace })}`);
      if (!state.swap || state.swap.x > state.panel.x + 60) failures.push(`normal split swap control is not at the transcript boundary: ${JSON.stringify({ swap: state.swap, panel: state.panel })}`);
      if (state.panelOverflow !== "visible") failures.push(`normal split pane clips the seam-facing swap border: ${JSON.stringify({ panelOverflow: state.panelOverflow, swap: state.swap })}`);
      if (!state.swapBorderPaint?.leftContinuous || !state.swapBorderPaint?.rightContinuous) failures.push(`normal split swap border is visually discontinuous: ${JSON.stringify(state.swapBorderPaint)}`);
      if (!state.back || state.back.x < state.workspace.x || state.back.x > state.workspace.x + 70) failures.push(`normal split Back control is not in the main pane: ${JSON.stringify({ back: state.back, workspace: state.workspace })}`);
      for (const [label, element] of [["Export", state.exportButton?.rect], ["Translate", state.translateButton?.rect], ["tabs", state.tabs], ["view controls", state.viewControls]]) {
        if (!element || element.x < state.workspace.x - 1 || element.right > state.workspace.right + 1) failures.push(`${label} escapes the main pane: ${JSON.stringify({ element, workspace: state.workspace })}`);
      }
      if (!state.transcriptToolRail || !state.panelHeading || !state.panelReader || state.transcriptToolRail.right < state.panelReader.right - 0.5 || state.transcriptToolRail.right > state.panelReader.right + 0.5) failures.push(`Transcript tool rail is not aligned to the reader right edge: ${JSON.stringify({ rail: state.transcriptToolRail, panel: state.panel, reader: state.panelReader })}`);
      if (!state.transcriptToolRail || !state.panelHeading || state.transcriptToolRail.y < state.panelHeading.bottom + 8 || state.transcriptToolRail.y > state.panelHeading.bottom + 48) failures.push(`Transcript tool rail is not just below the pane heading: ${JSON.stringify({ rail: state.transcriptToolRail, heading: state.panelHeading })}`);
      if (state.transcriptTools.some((tool) => !tool || Math.abs(tool.width - 32) > 0.5 || Math.abs(tool.height - 32) > 0.5)) failures.push(`Transcript tools are not 32x32: ${JSON.stringify(state.transcriptTools)}`);
      if (!state.panelScrollPadding || state.panelScrollPadding.left !== "20px" || state.panelScrollPadding.right !== "14px") failures.push(`Wide split Transcript scroll padding is not 20px/14px: ${JSON.stringify(state.panelScrollPadding)}`);
      if (!state.card || !state.panelReader || !state.transcriptToolRail || Math.abs((state.card.right - state.transcriptToolRail.right) - 15) > 1.5) failures.push(`Wide split Transcript rail is not aligned below the card close control: ${JSON.stringify({ card: state.card, reader: state.panelReader, rail: state.transcriptToolRail })}`);
      if (!state.card || !state.panelReader || Math.abs((state.panelReader.x - state.card.x) - 21) > 1.5 || Math.abs((state.card.right - state.panelReader.right) - 15) > 1.5) failures.push(`Wide split Transcript reader gutters are not measured/balanced: ${JSON.stringify({ card: state.card, reader: state.panelReader })}`);
      if (state.firstTranscriptCopy && (!state.panelReader || state.firstTranscriptCopy.x < state.panelReader.x - 0.5 || state.firstTranscriptCopy.right > state.panelReader.right + 0.5)) failures.push(`Transcript text escapes the reader column: ${JSON.stringify({ copy: state.firstTranscriptCopy, reader: state.panelReader })}`);
      if (state.transcriptToolDefaultStyles.some((style) => !style.background.includes("/ 0.5") || style.backdropFilter !== "none")) failures.push(`Wide split Transcript tools are not readable transparent glass in their default state: ${JSON.stringify(state.transcriptToolDefaultStyles)}`);

      const searchTool = page.locator(".workspace-side-panel .transcript-tool-button").first();
      const hoverPoint = await searchTool.boundingBox();
      if (!hoverPoint) failures.push("Transcript Search tool has no hover box.");
      else {
        await page.mouse.move(hoverPoint.x + hoverPoint.width / 2, hoverPoint.y + hoverPoint.height / 2);
        await page.waitForTimeout(180);
        const hoverStyle = await readTranscriptToolStyle(searchTool);
        const interactionStyles = { hover: hoverStyle };
        if (!hoverStyle.background.includes("/ 0.8")) failures.push(`Transcript Search hover surface is not 80% paper: ${JSON.stringify(hoverStyle)}`);
        if (Math.abs(hoverStyle.width - 32) > 0.5 || Math.abs(hoverStyle.height - 32) > 0.5) failures.push(`Transcript Search hover geometry changed: ${JSON.stringify(hoverStyle)}`);

        await searchTool.focus();
        await page.waitForTimeout(80);
        const focusStyle = await readTranscriptToolStyle(searchTool);
        interactionStyles.focus = focusStyle;
        if (!focusStyle.background.includes("/ 0.8")) failures.push(`Transcript Search focus surface is not 80% paper: ${JSON.stringify(focusStyle)}`);

        await page.mouse.down();
        const pressStyle = await readTranscriptToolStyle(searchTool);
        interactionStyles.pointerDown = pressStyle;
        await page.mouse.up();
        if (pressStyle.opacity !== "1" || pressStyle.transform !== "none") failures.push(`Transcript Search pointer-down changed opacity/geometry: ${JSON.stringify(pressStyle)}`);
        await page.waitForTimeout(180);
        const activeStyle = await readTranscriptToolStyle(searchTool);
        interactionStyles.active = activeStyle;
        const activeExpanded = await searchTool.getAttribute("aria-expanded");
        const purpleSoftSurface = activeStyle.background.includes("0.933333")
          || activeStyle.background.includes("/ 0.93")
          || activeStyle.background.includes("rgb(238, 231, 255)")
          || (activeStyle.background.startsWith("oklab(") && activeStyle.color === "rgb(83, 54, 164)");
        if (activeExpanded !== "true" || !purpleSoftSurface) failures.push(`Transcript Search active surface is not purple-soft: ${JSON.stringify({ ...activeStyle, activeExpanded })}`);
        state.transcriptToolInteraction = interactionStyles;
        await page.keyboard.press("Escape");
      }
    } else {
      if (state.panelPosition !== "fixed") failures.push(`compact split panel is not fixed overlay: ${state.panelPosition}`);
      if (state.transcriptToolDefaultStyles.some((style) => !style.background.includes("/ 0.5") || style.backdropFilter !== "none")) failures.push(`Compact split Transcript tools do not match the wide split glass surface: ${JSON.stringify(state.transcriptToolDefaultStyles)}`);
    }

    if (wide) {
      await page.locator(".episode-workspace").evaluate((element) => { element.scrollTop = 520; });
      await page.waitForTimeout(180);
      const scrolled = await readSplit(page);
      if (!scrolled.scrim || Math.abs(scrolled.scrim.x - scrolled.workspace.x) > 1 || Math.abs(scrolled.scrim.right - scrolled.workspace.right) > 1) failures.push(`scrolled scrim escapes the main pane: ${JSON.stringify({ scrim: scrolled.scrim, workspace: scrolled.workspace })}`);
      await page.locator(".workspace-pane-swap").click();
      await page.waitForTimeout(180);
      const reversed = await readSplit(page);
      reversed.swapBorderPaint = await readSwapBorderPaint(page, reversed.swap);
      if (!reversed.topbar || !reversed.scrim || Math.abs(reversed.topbar.x - reversed.workspace.x) > 1 || Math.abs(reversed.topbar.right - reversed.workspace.right) > 1) failures.push(`reversed split chrome does not follow the main pane: ${JSON.stringify({ topbar: reversed.topbar, scrim: reversed.scrim, workspace: reversed.workspace })}`);
      if (!reversed.swap || reversed.swap.right < reversed.panel.right - 60) failures.push(`reversed split swap control remains on the outer edge: ${JSON.stringify({ swap: reversed.swap, panel: reversed.panel })}`);
      if (reversed.panelOverflow !== "visible") failures.push(`reversed split pane clips the seam-facing swap border: ${JSON.stringify({ panelOverflow: reversed.panelOverflow, swap: reversed.swap })}`);
      if (!reversed.swapBorderPaint?.leftContinuous || !reversed.swapBorderPaint?.rightContinuous) failures.push(`reversed split swap border is visually discontinuous: ${JSON.stringify(reversed.swapBorderPaint)}`);
      if (!reversed.back || reversed.back.x < reversed.workspace.x || reversed.back.x > reversed.workspace.x + 70) failures.push(`reversed split Back control did not move with the main pane: ${JSON.stringify({ back: reversed.back, workspace: reversed.workspace })}`);
      if (!reversed.card || !reversed.transcriptToolRail || Math.abs((reversed.card.right - reversed.transcriptToolRail.right) - 15) > 1.5) failures.push(`reversed Transcript tool rail left the card close-control gutter: ${JSON.stringify({ card: reversed.card, rail: reversed.transcriptToolRail, panel: reversed.panel })}`);
    }
    const moreTool = page.locator(".workspace-side-panel .transcript-tool-button").nth(1);
    await moreTool.click();
    const moreMenu = page.locator(".workspace-side-panel .transcript-more-menu");
    await moreMenu.waitFor({ state: "visible", timeout: 5_000 });
    const moreRect = await moreMenu.boundingBox();
    if (!moreRect || moreRect.right > viewport.width + 0.5 || moreRect.left < -0.5) failures.push(`Transcript More menu escapes viewport: ${JSON.stringify(moreRect)}`);
    await page.keyboard.press("Escape");
    await page.screenshot({ path: join(outputDir, `${viewport.name}.png`), fullPage: false });

    const invalidSplitUrl = `${baseUrl}/dashboard/episodes/${episode.id}?layout=transcript&tab=transcript`;
    await page.goto(invalidSplitUrl, { waitUntil: "networkidle", timeout: 45_000 });
    await page.waitForTimeout(220);
    const normalized = await readSplit(page);
    const normalizedUrl = new URL(page.url());
    if (normalized.mainTranscriptCount !== 0 || normalized.sideTranscriptCount !== 1) failures.push(`invalid split URL mounted duplicate Transcript readers: ${JSON.stringify({ main: normalized.mainTranscriptCount, side: normalized.sideTranscriptCount, content: normalized.workspaceContentClass })}`);
    if (normalizedUrl.searchParams.get("tab") === "transcript") failures.push(`invalid split URL retained tab=transcript: ${normalizedUrl.toString()}`);
    if (runtimeErrors.length) failures.push(`runtime errors: ${runtimeErrors.join(" | ")}`);
    if (forbiddenRequests.length) failures.push(`unexpected API mutations: ${forbiddenRequests.join(" | ")}`);
    return { viewport, state, failures, runtimeErrors, forbiddenRequests };
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
    return { viewport, failures, runtimeErrors };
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

const report = { baseUrl, episode, viewports, results };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
const failures = results.flatMap((result) => result.failures.map((failure) => `${result.viewport.name}: ${failure}`));
console.log(JSON.stringify({ outputDir, episode, viewports: results.length, failures }, null, 2));
if (failures.length) process.exitCode = 1;
