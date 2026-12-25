#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const labRoot = resolve(scriptDir, "..");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const browserPath = process.env.UI_LAB_BROWSER_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const outputDir = join(labRoot, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-player-transcript-split-matrix`);
const viewports = [
  { name: "phone-320", width: 320, height: 700 },
  { name: "phone-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "desktop-1024", width: 1024, height: 768 },
  { name: "desktop-1440", width: 1440, height: 900 },
];

async function fetchJson(path) {
  const response = await fetch(new URL(path, baseUrl));
  if (!response.ok) throw new Error(`Preflight ${path} returned HTTP ${response.status}.`);
  return response.json();
}

async function resolveEpisode() {
  const episodes = await fetchJson("/api/episodes?sort=newest&limit=100");
  for (const episode of episodes) {
    const detail = await fetchJson(`/api/episodes/${encodeURIComponent(episode.id)}`);
    if (detail.quality?.workspace_ready && detail.quality?.can_stream) return episode;
  }
  throw new Error("Player transcript split matrix needs one playable, processed episode.");
}

async function readState(page) {
  return page.evaluate(() => {
    const layout = document.querySelector(".episode-layout");
    const side = document.querySelector(".workspace-side-panel");
    const workspace = document.querySelector(".episode-workspace");
    const panel = document.querySelector(".workspace-pane-card");
    const player = document.querySelector(".global-player");
    const expandedPlayer = document.querySelector(".expanded-player");
    const askTrigger = document.querySelector(".episode-ask-fab");
    const rect = (element) => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return { x: +value.x.toFixed(2), y: +value.y.toFixed(2), right: +value.right.toFixed(2), bottom: +value.bottom.toFixed(2), width: +value.width.toFixed(2), height: +value.height.toFixed(2) };
    };
    const hitStack = (x, y) => document.elementsFromPoint(x, y).slice(0, 5).map((element) => {
      if (!(element instanceof HTMLElement)) return element.tagName.toLowerCase();
      const classes = element.className && typeof element.className === "string" ? `.${element.className.trim().split(/\s+/).filter(Boolean).join(".")}` : "";
      return `${element.tagName.toLowerCase()}${classes}`;
    });
    const panelRect = panel ? panel.getBoundingClientRect() : null;
    const playerRect = player ? player.getBoundingClientRect() : null;
    const askTriggerRect = askTrigger ? askTrigger.getBoundingClientRect() : null;
    const askTriggerCenterHit = askTriggerRect
      ? document.elementFromPoint(askTriggerRect.x + askTriggerRect.width / 2, askTriggerRect.y + askTriggerRect.height / 2)
      : null;
    const desktopBoundary = document.documentElement.clientWidth >= 1024;
    const viewControlGroup = document.querySelector(".workspace-view-controls");
    const viewControls = [...document.querySelectorAll(".workspace-view-controls button")].map((button) => ({
      label: button.getAttribute("aria-label") || "",
      pressed: button.getAttribute("aria-pressed") || "",
      className: button.className || "",
      rect: rect(button),
      display: getComputedStyle(button).display,
      visibility: getComputedStyle(button).visibility,
      opacity: getComputedStyle(button).opacity,
    }));
    const contentTabs = [...document.querySelectorAll(".workspace-tabs > button")].map((button) => ({
      label: button.textContent?.trim() || "",
      selected: button.getAttribute("aria-selected") || "",
      rect: rect(button),
    }));
    const primaryActionGroup = document.querySelector(".episode-actions > .episode-action-group:first-child");
    const primaryActions = primaryActionGroup ? [...primaryActionGroup.querySelectorAll(":scope > button, :scope > .episode-queue-actions > button, :scope > .action-popover-wrap > .more-button")].map((button) => {
      const bounds = button.getBoundingClientRect();
      const style = getComputedStyle(button);
      const centerHit = bounds.width > 0 && bounds.height > 0
        ? document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)?.closest("button") === button
        : false;
      return {
        label: button.getAttribute("aria-label") || button.textContent?.trim() || "",
        className: button.className || "",
        rect: rect(button),
        display: style.display,
        visibility: style.visibility,
        opacity: style.opacity,
        centerHit,
      };
    }) : [];
    return {
      url: location.href,
      layoutClass: layout?.className || "",
      layoutDisplay: layout ? getComputedStyle(layout).display : "",
      side: rect(side),
      workspace: rect(workspace),
      panel: rect(panel),
      player: rect(player),
      expandedPlayer: expandedPlayer ? {
        rect: rect(expandedPlayer),
        zIndex: Number.parseInt(getComputedStyle(expandedPlayer).zIndex || "0", 10) || 0,
      } : null,
      askTrigger: askTrigger ? {
        rect: rect(askTrigger),
        zIndex: Number.parseInt(getComputedStyle(askTrigger).zIndex || "0", 10) || 0,
        ownsCenterHit: askTriggerCenterHit === askTrigger || Boolean(askTriggerCenterHit && askTrigger.contains(askTriggerCenterHit)),
        centerHitInExpandedPlayer: Boolean(askTriggerCenterHit?.closest(".expanded-player")),
      } : null,
      layerHits: desktopBoundary && panelRect && playerRect ? {
        cardBottom: hitStack(panelRect.right - 6, panelRect.bottom - 2),
        playerSurface: hitStack(playerRect.left + playerRect.width / 2, playerRect.top + playerRect.height / 2),
      } : null,
      drawerCount: document.querySelectorAll(".transcript-drawer").length,
      pageTranscriptCount: document.querySelectorAll(".workspace-content-transcript .transcript-variant-page").length,
      sideTranscriptCount: document.querySelectorAll(".workspace-side-panel .transcript-variant-panel").length,
      pageLocatedCount: document.querySelectorAll(".workspace-content-transcript .transcript-visual-block.located").length,
      sideLocatedCount: document.querySelectorAll(".workspace-side-panel .transcript-visual-block.located").length,
      viewControlGroup: viewControlGroup ? {
        rect: rect(viewControlGroup),
        display: getComputedStyle(viewControlGroup).display,
        visibility: getComputedStyle(viewControlGroup).visibility,
        overflow: getComputedStyle(viewControlGroup).overflow,
      } : null,
      viewControls,
      contentTabs,
      primaryActions,
      horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

function primaryActionKey(action) {
  return ["play-button", "episode-action-next", "episode-action-end", "episode-action-complete", "episode-action-star", "episode-action-list", "more-button"]
    .find((name) => action.className.split(/\s+/).includes(name)) || action.className;
}

function assertPrimaryActionRail(state, failures, viewport, phase, split) {
  const expected = split || viewport.width < 1024
    ? ["play-button", "more-button"]
    : ["play-button", "episode-action-next", "episode-action-end", "episode-action-complete", "episode-action-star", "episode-action-list", "more-button"];
  const visible = state.primaryActions.filter((action) => action.rect?.width > 0 && action.rect?.height > 0 && action.display !== "none" && action.visibility === "visible" && action.opacity !== "0");
  const actual = visible.map(primaryActionKey);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    failures.push(`${phase}: primary action rail is ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  }
  const invalid = visible.filter((action) => Math.abs(action.rect.height - 36) > 0.5 || (!split && !action.centerHit));
  if (invalid.length) failures.push(`${phase}: primary actions lost 36px geometry${split ? "" : " or center hit targets"}: ${JSON.stringify(invalid)}`);
}

function assertExpandedDesktopNavigation(state, failures, viewport, phase) {
  if (viewport.width < 1024) return;
  const group = state.viewControlGroup;
  if (!group || group.display === "none" || group.visibility !== "visible" || !group.rect) {
    failures.push(`${phase}: restored layout group is not visible: ${JSON.stringify(group)}`);
    return;
  }
  if (Math.abs(group.rect.width - 104) > 1 || Math.abs(group.rect.height - 36) > 1 || group.overflow === "hidden") {
    failures.push(`${phase}: restored layout group did not expand to 104x36: ${JSON.stringify(group)}`);
  }
  if (state.viewControls.length !== 3) failures.push(`${phase}: restored layout group has ${state.viewControls.length} controls`);
  const hiddenControls = state.viewControls.filter((control) => !control.rect || control.rect.width < 31 || control.rect.height < 27 || control.display === "none" || control.visibility !== "visible" || control.opacity === "0");
  if (hiddenControls.length) failures.push(`${phase}: restored layout group retained hidden or clipped controls: ${JSON.stringify(hiddenControls)}`);
}

function assertRestoredContentTabs(state, failures, phase) {
  const labels = state.contentTabs.map((tab) => tab.label);
  const transcriptIndex = labels.findIndex((label) => /逐字稿|Transcript/i.test(label));
  if (labels.length !== 7 || transcriptIndex !== 2) failures.push(`${phase}: restored content tabs are incomplete or out of order: ${JSON.stringify(labels)}`);
}

mkdirSync(outputDir, { recursive: true });
const episode = await resolveEpisode();
const browser = await chromium.launch({ headless: true, executablePath: browserPath });
const results = [];
try {
  for (const viewport of viewports) {
    const context = await browser.newContext({ viewport, hasTouch: viewport.width <= 768, isMobile: viewport.width <= 768, reducedMotion: "reduce", colorScheme: "light" });
    const page = await context.newPage();
    const failures = [];
    try {
      await page.goto(`${baseUrl}/dashboard/episodes`, { waitUntil: "networkidle", timeout: 45_000 });
      const targetRow = page.locator(`.library-episode-row:has(a[href='/dashboard/episodes/${episode.id}'])`);
      await targetRow.locator(".library-row-more").click();
      await page.locator(".library-episode-control-layer").waitFor({ state: "visible", timeout: 10_000 });
      await page.locator(".library-episode-control-dialog [data-control-action]").first().click();
      await page.locator(".global-player").waitFor({ state: "visible", timeout: 10_000 });
      await page.locator(".compact-player-progress").click({ position: { x: 12, y: 7 } });
      await page.locator(".expanded-player").waitFor({ state: "visible", timeout: 10_000 });
      await Promise.all([
        page.waitForURL(new URL(`/dashboard/episodes/${episode.id}`, baseUrl).toString(), { timeout: 15_000 }),
        page.locator(`.expanded-player-secondary-controls a[href='/dashboard/episodes/${episode.id}']`).click(),
      ]);
      await page.locator(".global-player").waitFor({ state: "visible", timeout: 10_000 });
      await page.locator(".episode-ask-fab").waitFor({ state: "visible", timeout: 15_000 });
      await page.locator(".compact-player-progress").click({ position: { x: 12, y: 7 } });
      await page.locator(".expanded-player").waitFor({ state: "visible", timeout: 10_000 });
      await page.waitForFunction(() => {
        const audio = document.querySelector("audio");
        return Boolean(audio && audio.readyState >= 1 && Number.isFinite(audio.duration) && audio.duration > 1);
      }, null, { timeout: 10_000 });
      const locateProbeSeconds = await page.locator("audio").first().evaluate((audio) => {
        const seconds = Math.min(61, Math.max(1, audio.duration - 1));
        audio.pause();
        audio.currentTime = seconds;
        audio.dispatchEvent(new Event("timeupdate"));
        return seconds;
      });
      await page.waitForTimeout(40);
      const expandedState = await readState(page);
      if (viewport.width < 1024) {
        if (!expandedState.askTrigger) failures.push("Episode Chat trigger is missing behind the expanded player");
        if ((expandedState.askTrigger?.zIndex || 0) >= (expandedState.expandedPlayer?.zIndex || 0)) failures.push(`Episode Chat trigger z-index ${expandedState.askTrigger?.zIndex} is not below expanded player z-index ${expandedState.expandedPlayer?.zIndex}`);
        if (expandedState.askTrigger?.ownsCenterHit || !expandedState.askTrigger?.centerHitInExpandedPlayer) {
          failures.push(`Episode Chat trigger intercepts the expanded player: ${JSON.stringify(expandedState.askTrigger)}`);
        }
      }
      await page.screenshot({ path: join(outputDir, `${viewport.name}-expanded.png`), fullPage: false });
      await page.locator(".expanded-player-secondary-controls button").filter({ hasText: /逐字稿|Transcript/ }).click();
      if (viewport.width < 1024) {
        await page.waitForFunction(() => {
          const url = new URL(window.location.href);
          return url.searchParams.get("tab") === "transcript" && !url.searchParams.has("layout");
        }, null, { timeout: 15_000 });
        await page.locator(".workspace-content-transcript").waitFor({ state: "visible", timeout: 15_000 });
        await page.locator(".workspace-content-transcript .transcript-visual-block.located").waitFor({ state: "visible", timeout: 15_000 });
        await page.locator(".global-player").waitFor({ state: "visible", timeout: 10_000 });
        await page.locator(".expanded-player").waitFor({ state: "detached", timeout: 10_000 });
      } else {
        await page.locator(".workspace-side-panel").waitFor({ state: "visible", timeout: 15_000 });
        await page.locator(".workspace-side-panel .transcript-visual-block.located").waitFor({ state: "visible", timeout: 15_000 });
      }
      // The split action is launched from the expanded player. Move the
      // pointer away before sampling the compact player so the seam is
      // measured in its default, not fine-pointer hover, state.
      await page.mouse.move(1, 1);
      await page.waitForTimeout(180);
      const state = await readState(page);
      const url = new URL(state.url);
      const locatedSeconds = Number(url.searchParams.get("locate"));
      const playerGap = viewport.width >= 1024 && state.player && state.panel ? +(state.player.y - state.panel.bottom).toFixed(2) : null;
      state.playerGap = playerGap;
      if (!Number.isFinite(locatedSeconds) || Math.abs(locatedSeconds - locateProbeSeconds) > 0.75) failures.push(`route locate is ${url.searchParams.get("locate") || "missing"}, expected ${locateProbeSeconds}`);
      if (!state.player || state.expandedPlayer) failures.push("Transcript navigation did not settle to the compact player");
      if (viewport.width < 1024) {
        if (url.searchParams.get("tab") !== "transcript" || url.searchParams.has("layout")) failures.push(`compact Transcript route is ${url.pathname}${url.search}`);
        if (state.layoutClass.includes("is-split") || state.side || state.panel || state.sideTranscriptCount !== 0) failures.push(`compact Transcript incorrectly mounted a side pane: ${JSON.stringify(state)}`);
        if (state.pageTranscriptCount !== 1 || state.pageLocatedCount !== 1) failures.push(`compact Transcript reader/locate state is ${JSON.stringify({ readers: state.pageTranscriptCount, located: state.pageLocatedCount })}`);
        const transcriptTab = state.contentTabs.find((tab) => /逐字稿|Transcript/i.test(tab.label));
        if (!transcriptTab || transcriptTab.selected !== "true") failures.push(`compact Transcript tab is not selected: ${JSON.stringify(state.contentTabs)}`);
        if (state.drawerCount !== 0) failures.push(`global transcript drawer mounted: ${state.drawerCount}`);
        if (state.horizontalOverflow > 0.5) failures.push(`horizontal overflow is ${state.horizontalOverflow}px`);
        await page.screenshot({ path: join(outputDir, `${viewport.name}.png`), fullPage: false });
        results.push({ viewport, expandedState, state, locateProbeSeconds, failures });
        continue;
      }
      if (url.searchParams.get("layout") !== "transcript") failures.push(`route layout is ${url.searchParams.get("layout") || "missing"}`);
      if (!state.layoutClass.includes("is-split")) failures.push(`episode layout is not split: ${state.layoutClass}`);
      if (!state.side || !state.panel || state.sideTranscriptCount !== 1 || state.sideLocatedCount !== 1) failures.push("Transcript pane/card or locate feedback is missing");
      if (viewport.width >= 1024 && state.player && state.panel) {
        if (Math.abs(playerGap - 8) > 1) failures.push(`Transcript card does not stop 8px above compact player: ${JSON.stringify({ panel: state.panel, player: state.player, playerGap })}`);
        if (!state.layerHits?.cardBottom?.some((selector) => selector.includes("workspace-pane-card")) || !state.layerHits?.playerSurface?.some((selector) => selector.includes("global-player"))) {
          failures.push(`Transcript/player layer hit targets are not separated: ${JSON.stringify(state.layerHits)}`);
        }
      }
      if (state.drawerCount !== 0) failures.push(`global transcript drawer mounted: ${state.drawerCount}`);
      if (state.horizontalOverflow > 0.5) failures.push(`horizontal overflow is ${state.horizontalOverflow}px`);
      if (viewport.width >= 1180 && state.layoutDisplay !== "grid") failures.push(`wide split display is ${state.layoutDisplay}`);
      const splitControl = state.viewControls?.find((control) => /逐字稿|Transcript/i.test(control.label));
      if (!splitControl || splitControl.pressed !== "true" || !splitControl.className.includes("active")) failures.push(`Transcript split control is not active before close: ${JSON.stringify(state.viewControls)}`);
      if (state.contentTabs.some((tab) => /逐字稿|Transcript/i.test(tab.label))) failures.push(`Transcript content tab remained in the split navigation: ${JSON.stringify(state.contentTabs)}`);
      assertPrimaryActionRail(state, failures, viewport, "split before close", true);
      await page.screenshot({ path: join(outputDir, `${viewport.name}.png`), fullPage: false });
      await page.getByRole("button", { name: /关闭逐字稿侧栏|Close transcript panel/i }).click();
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));
      const closeImmediateState = await readState(page);
      assertExpandedDesktopNavigation(closeImmediateState, failures, viewport, "immediate close");
      assertRestoredContentTabs(closeImmediateState, failures, "immediate close");
      assertPrimaryActionRail(closeImmediateState, failures, viewport, "immediate close", false);
      const immediateSingleControl = closeImmediateState.viewControls?.find((control) => /普通单栏|Single column/i.test(control.label));
      const immediateSplitControl = closeImmediateState.viewControls?.find((control) => /逐字稿|Transcript/i.test(control.label));
      if (!immediateSingleControl || immediateSingleControl.pressed !== "true" || !immediateSingleControl.className.includes("active")) failures.push(`single-column control did not become active immediately after close: ${JSON.stringify(closeImmediateState.viewControls)}`);
      if (immediateSplitControl?.pressed === "true" || immediateSplitControl?.className.includes("active")) failures.push(`Transcript split control remained active immediately after close: ${JSON.stringify(closeImmediateState.viewControls)}`);
      await page.waitForTimeout(220);
      const closedState = await readState(page);
      const closedUrl = new URL(closedState.url);
      if (closedUrl.searchParams.has("layout")) failures.push(`closing Transcript retained layout=${closedUrl.searchParams.get("layout")}`);
      if (closedState.layoutClass.includes("is-split")) failures.push(`closing Transcript retained split layout: ${closedState.layoutClass}`);
      if (closedState.side || closedState.panel) failures.push("closing Transcript retained the side pane");
      assertExpandedDesktopNavigation(closedState, failures, viewport, "settled close");
      assertRestoredContentTabs(closedState, failures, "settled close");
      assertPrimaryActionRail(closedState, failures, viewport, "settled close", false);
      const closedSingleControl = closedState.viewControls?.find((control) => /普通单栏|Single column/i.test(control.label));
      const closedSplitControl = closedState.viewControls?.find((control) => /逐字稿|Transcript/i.test(control.label));
      if (!closedSingleControl || closedSingleControl.pressed !== "true" || !closedSingleControl.className.includes("active")) failures.push(`single-column control is not active after close: ${JSON.stringify(closedState.viewControls)}`);
      if (closedSplitControl?.pressed === "true" || closedSplitControl?.className.includes("active")) failures.push(`Transcript split control remained active after close: ${JSON.stringify(closedState.viewControls)}`);
      let repeatedClosedState = null;
      if (viewport.width >= 1024) {
        await page.getByRole("button", { name: /逐字稿双栏|Transcript split view/i }).click();
        await page.locator(".workspace-side-panel").waitFor({ state: "visible", timeout: 10_000 });
        await page.getByRole("button", { name: /关闭逐字稿侧栏|Close transcript panel/i }).click();
        await page.waitForTimeout(220);
        repeatedClosedState = await readState(page);
        const repeatedUrl = new URL(repeatedClosedState.url);
        if (repeatedUrl.searchParams.has("layout") || repeatedClosedState.layoutClass.includes("is-split") || repeatedClosedState.side) failures.push(`repeated close retained split state: ${JSON.stringify(repeatedClosedState)}`);
        assertExpandedDesktopNavigation(repeatedClosedState, failures, viewport, "repeated close");
        assertRestoredContentTabs(repeatedClosedState, failures, "repeated close");
        assertPrimaryActionRail(repeatedClosedState, failures, viewport, "repeated close", false);
      }
      results.push({ viewport, expandedState, state, closeImmediateState, closedState, repeatedClosedState, locateProbeSeconds, failures });
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
      results.push({ viewport, failures });
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}

const report = { baseUrl, episode: { id: episode.id, title: episode.title }, viewports, results };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
const failures = results.flatMap((result) => result.failures.map((failure) => `${result.viewport.name}: ${failure}`));
console.log(JSON.stringify({ outputDir, episode: episode.id, viewports: results.length, failures }, null, 2));
if (failures.length) process.exitCode = 1;
