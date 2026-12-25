#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const labRoot = resolve(scriptDir, "..");
const artifactRoot = join(labRoot, "artifacts");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://localhost:3000";
const outputDir = join(artifactRoot, `${new Date().toISOString().replace(/[:.]/g, "-")}-player-overlay-matrix`);
const viewports = [
  { name: "phone-320", width: 320, height: 700, hasTouch: true, isMobile: true },
  { name: "phone-390", width: 390, height: 844, hasTouch: true, isMobile: true },
  { name: "tablet-768", width: 768, height: 1024, hasTouch: true, isMobile: false },
  { name: "desktop-1024", width: 1024, height: 768, hasTouch: false, isMobile: false },
  { name: "desktop-1440", width: 1440, height: 900, hasTouch: false, isMobile: false },
];

async function fetchJson(path, options) {
  const response = await fetch(new URL(path, baseUrl), options);
  if (!response.ok) throw new Error(`${options?.method || "GET"} ${path} returned HTTP ${response.status}.`);
  return response.json();
}

async function resolveEpisode() {
  const episodes = await fetchJson("/api/episodes?sort=newest&limit=50");
  const episode = episodes.find((item) => item?.id && item?.title && item?.audio_status === "succeeded");
  if (!episode) throw new Error("Player overlay matrix needs one downloaded episode fixture.");
  return episode;
}

async function readQueue() {
  return fetchJson("/api/episodes?state=queued&sort=newest&limit=100");
}

async function restoreQueue(ids) {
  for (const id of ids) {
    await fetchJson(`/api/episodes/${id}/state`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ queued: true, queue_action: "end" }),
    });
  }
}

async function settle(page) {
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await page.waitForTimeout(80);
}

async function scrollTo(page, top) {
  await page.evaluate((nextTop) => window.scrollTo(0, nextTop), top);
  await page.waitForTimeout(100);
}

async function readSurfaces(page) {
  return page.evaluate(({ width, height }) => {
    const isVisible = (element) => {
      if (!element) return false;
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && Number(style.opacity) > 0
        && rect.width > 0
        && rect.height > 0;
    };
    const rectOf = (element) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return {
        x: Number(rect.x.toFixed(2)),
        y: Number(rect.y.toFixed(2)),
        right: Number(rect.right.toFixed(2)),
        bottom: Number(rect.bottom.toFixed(2)),
        width: Number(rect.width.toFixed(2)),
        height: Number(rect.height.toFixed(2)),
      };
    };
    const surface = (selector) => {
      const element = document.querySelector(selector);
      if (!element || !isVisible(element)) return null;
      const style = getComputedStyle(element);
      return {
        rect: rectOf(element),
        zIndex: Number.parseInt(style.zIndex || "0", 10) || 0,
        position: style.position,
        backdropFilter: style.backdropFilter,
        borderRadius: style.borderRadius,
        opacity: style.opacity,
        transform: style.transform,
        animationName: style.animationName,
        animationDuration: style.animationDuration,
        animationPlayState: style.animationPlayState,
        transition: style.transition,
        display: style.display,
        alignItems: style.alignItems,
        gap: style.gap,
        padding: style.padding,
        whiteSpace: style.whiteSpace,
        gridTemplateColumns: style.gridTemplateColumns,
        gridTemplateRows: style.gridTemplateRows,
      };
    };
    const lastContentElement = [...document.querySelectorAll(".library-episode-row, .library-load-more, .library-inline-state")]
      .filter(isVisible)
      .at(-1);
    const topAt = (point) => point
      ? document.elementsFromPoint(point.x, point.y).slice(0, 8).map((element) => ({
        tag: element.tagName,
        className: typeof element.className === "string" ? element.className : "",
        zIndex: Number.parseInt(getComputedStyle(element).zIndex || "0", 10) || 0,
      }))
      : [];
    const player = surface(".global-player");
    const expanded = surface(".expanded-player");
    const queueLayer = surface(".queue-drawer-layer");
    const queueDrawer = surface(".queue-drawer");
    const settingsLayer = surface(".player-settings-layer");
    const settingsDialog = surface(".player-settings-dialog");
    const dialogPanel = surface(".library-episode-control-panel");
    const audio = document.querySelector("audio");
    const compactPreviewElement = document.querySelector(".compact-player-progress .player-progress-preview");
    const compactPreviewStyle = compactPreviewElement ? getComputedStyle(compactPreviewElement) : null;
    const expandedPreviewElement = document.querySelector(".expanded-player-progress .player-progress-preview");
    const expandedPreviewStyle = expandedPreviewElement ? getComputedStyle(expandedPreviewElement) : null;
    const jumpIcons = [...document.querySelectorAll(".player-jump-icon")].map((element) => {
      const icon = rectOf(element);
      const seconds = rectOf(element.querySelector("small"));
      const secondsElement = element.querySelector("small");
      const secondsStyle = secondsElement ? getComputedStyle(secondsElement) : null;
      return {
        icon,
        seconds,
        secondsTransform: secondsStyle?.transform || "",
        secondsFontSize: secondsStyle?.fontSize || "",
        secondsLineHeight: secondsStyle?.lineHeight || "",
      };
    });
    const activeElement = document.activeElement;
    return {
      viewport: { width, height },
      reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
      visualViewport: window.visualViewport ? {
        width: Number(window.visualViewport.width.toFixed(2)),
        height: Number(window.visualViewport.height.toFixed(2)),
        offsetLeft: Number(window.visualViewport.offsetLeft.toFixed(2)),
        offsetTop: Number(window.visualViewport.offsetTop.toFixed(2)),
      } : null,
      innerWidth: window.innerWidth,
      scrollTop: Number(window.scrollY.toFixed(2)),
      maxScrollTop: Math.max(0, document.documentElement.scrollHeight - height),
      scrollHeight: document.documentElement.scrollHeight,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      bodyOverflowInline: document.body.style.overflow,
      nav: surface(".mobile-nav"),
      player,
      expanded,
      compactProgress: surface(".compact-player-progress"),
      compactProgressTrack: surface(".compact-player-progress .player-progress-track"),
      compactPreview: compactPreviewElement ? {
        rect: rectOf(compactPreviewElement),
        left: compactPreviewStyle?.left || "",
        opacity: compactPreviewStyle?.opacity || "",
        className: compactPreviewElement.className,
      } : null,
      expandedPreview: expandedPreviewElement ? {
        rect: rectOf(expandedPreviewElement),
        left: expandedPreviewStyle?.left || "",
        opacity: expandedPreviewStyle?.opacity || "",
        className: expandedPreviewElement.className,
      } : null,
      jumpIcons,
      compactControls: surface(".compact-player-controls"),
      compactCover: surface(".compact-player-cover"),
      compactCoverImage: surface(".compact-player-cover > img"),
      compactTitle: surface(".compact-player-title"),
      compactLocate: surface(".compact-player-locate"),
      compactClip: surface(".compact-player-clip"),
      compactQueue: surface(".compact-player-queue"),
      expandedProgress: surface(".expanded-player-progress"),
      expandedCoverImage: surface(".expanded-player-cover > img"),
      settingsLayer,
      settingsDialog,
      settingsExpanded: document.querySelector(".expanded-player [aria-haspopup='dialog']")?.getAttribute("aria-expanded") || null,
      queueLayer,
      queueDrawer,
      queueFooter: surface(".queue-drawer-footer"),
      queueCount: document.querySelector(".queue-count")?.textContent || "",
      queueIds: [...document.querySelectorAll("[data-queue-episode]")].map((element) => Number(element.getAttribute("data-queue-episode"))),
      queueRow: surface("[data-queue-episode]"),
      queueEpisodeButton: surface("[data-queue-episode] .queue-episode-button"),
      queueEpisodeCover: surface("[data-queue-episode] .queue-episode-cover"),
      queueEpisodeBadge: surface("[data-queue-episode] .queue-row-play"),
      queueEpisodeCopy: surface("[data-queue-episode] .queue-episode-copy"),
      queueEpisodeTitle: surface("[data-queue-episode] .queue-episode-copy strong"),
      queueEpisodeTime: surface("[data-queue-episode] .queue-episode-copy small"),
      queueDragHandle: surface("[data-queue-episode] .queue-drag-handle"),
      queueDragIcon: surface("[data-queue-episode] .queue-drag-handle svg"),
      queueFocusInside: Boolean(document.querySelector(".queue-drawer")?.contains(activeElement)),
      activeClass: typeof activeElement?.className === "string" ? activeElement.className : activeElement?.tagName || "",
      dialogLayer: surface(".library-episode-control-layer"),
      dialogPanel,
      lastContent: rectOf(lastContentElement),
      playerBoundaryStack: topAt(player ? { x: player.rect.x + player.rect.width / 2, y: player.rect.y + 1 } : null),
      queueCenterStack: topAt(queueDrawer ? { x: queueDrawer.rect.x + queueDrawer.rect.width / 2, y: queueDrawer.rect.y + 16 } : null),
      dialogCenterStack: topAt(dialogPanel ? { x: dialogPanel.rect.x + dialogPanel.rect.width / 2, y: dialogPanel.rect.y + dialogPanel.rect.height / 2 } : null),
      audio: audio ? {
        currentTime: Number(audio.currentTime.toFixed(3)),
        duration: Number.isFinite(audio.duration) ? Number(audio.duration.toFixed(3)) : 0,
        paused: audio.paused,
        readyState: audio.readyState,
      } : null,
    };
  }, { width: page.viewportSize().width, height: page.viewportSize().height });
}

function fail(failures, message) {
  failures.push(message);
}

function near(actual, expected, tolerance = 1) {
  return Math.abs(actual - expected) <= tolerance;
}

function assertNoOverflow(state, name, phase, failures) {
  if (state.overflow > 0.5) fail(failures, `${name}/${phase}: horizontal overflow ${state.overflow}px`);
  if (state.visualViewport && !near(state.visualViewport.width, state.clientWidth, 0.5)) {
    fail(failures, `${name}/${phase}: visual viewport ${state.visualViewport.width}px disagrees with client width ${state.clientWidth}px`);
  }
}

function assertInsideViewport(surface, state, name, phase, failures) {
  if (!surface) return;
  const rect = surface.rect;
  if (rect.x < -0.5 || rect.y < -0.5 || rect.right > state.clientWidth + 0.5 || rect.bottom > state.viewport.height + 0.5) {
    fail(failures, `${name}/${phase}: surface escaped viewport (${JSON.stringify(rect)})`);
  }
}

function assertPlayer(state, name, phase, failures) {
  if (!state.player) {
    fail(failures, `${name}/${phase}: compact player is missing`);
    return;
  }
  const expectedWidth = state.viewport.width <= 1023
    ? state.clientWidth - 8
    : Math.min(768, state.viewport.width - 224);
  if (!near(state.player.rect.width, expectedWidth, 1)) fail(failures, `${name}/${phase}: compact player width ${state.player.rect.width}px, expected ${expectedWidth}px`);
  if (!near(state.player.rect.height, 56, 0.5)) fail(failures, `${name}/${phase}: compact player height ${state.player.rect.height}px, expected 56px`);
  if (!near(state.compactProgress?.rect.width || 0, state.player.rect.width - 2, 0.5)) fail(failures, `${name}/${phase}: compact progress does not span the player content box`);
  if (!near(state.compactProgressTrack?.rect.width || 0, state.player.rect.width - 18, 1)) fail(failures, `${name}/${phase}: compact progress track has the wrong inset`);
  if (!near(state.compactCover?.rect.width || 0, 32, 0.5) || !near(state.compactCover?.rect.height || 0, 32, 0.5)) fail(failures, `${name}/${phase}: compact cover is not 32px square`);
  if ((state.compactTitle?.rect.width || 0) < 24) fail(failures, `${name}/${phase}: compact title collapsed to ${state.compactTitle?.rect.width || 0}px`);
  assertInsideViewport(state.player, state, name, phase, failures);
  if (state.nav) {
    if (state.player.rect.bottom > state.nav.rect.y + 0.5) fail(failures, `${name}/${phase}: player crosses the mobile navigation`);
    if (state.player.zIndex <= state.nav.zIndex) fail(failures, `${name}/${phase}: player is not above the mobile navigation`);
  }
}

function assertContentClearance(state, name, phase, overlay, failures) {
  if (!state.lastContent || !overlay) return;
  if (state.lastContent.bottom > overlay.rect.y - 8) {
    fail(failures, `${name}/${phase}: last content bottom ${state.lastContent.bottom}px is less than 8px above overlay top ${overlay.rect.y}px`);
  }
}

function assertFullViewport(layer, state, name, phase, failures) {
  if (!layer) {
    fail(failures, `${name}/${phase}: full-viewport layer is missing`);
    return;
  }
  if (!near(layer.rect.x, 0, 0.5) || !near(layer.rect.y, 0, 0.5)
    || !near(layer.rect.width, state.clientWidth, 0.5) || !near(layer.rect.height, state.viewport.height, 0.5)) {
    fail(failures, `${name}/${phase}: layer does not cover the viewport (${JSON.stringify(layer.rect)})`);
  }
}

function assertStaticCover(image, name, phase, failures) {
  if (!image) return;
  if (image.animationName !== "none" || image.transform !== "none") {
    fail(failures, `${name}/${phase}: player cover is animated (${image.animationName}/${image.transform})`);
  }
}

function assertCompactRotating(image, name, phase, failures, reducedMotion = false) {
  if (!image) {
    fail(failures, `${name}/${phase}: compact cover image is missing`);
    return;
  }
  if (reducedMotion) {
    assertStaticCover(image, name, `${phase}-reduced-motion`, failures);
    return;
  }
  if (image.animationName !== "compact-player-cover-spin" || image.animationDuration !== "4s"
    || image.animationPlayState !== "running" || image.transform === "none") {
    fail(failures, `${name}/${phase}: compact cover rotation drifted (${image.animationName}/${image.animationDuration}/${image.animationPlayState}/${image.transform})`);
  }
}

function assertQueueRow(state, name, failures) {
  const phase = "queue-open";
  if (!state.queueRow || !state.queueEpisodeButton || !state.queueEpisodeCover || !state.queueEpisodeBadge
    || !state.queueEpisodeCopy || !state.queueEpisodeTitle || !state.queueEpisodeTime || !state.queueDragHandle || !state.queueDragIcon) {
    fail(failures, `${name}/${phase}: Queue row leaf geometry is incomplete`);
    return;
  }
  if (!near(state.queueRow.rect.height, 64, 0.5) || state.queueRow.padding !== "4px") fail(failures, `${name}/${phase}: Next row is not a 64px box with 4px padding`);
  if (state.queueEpisodeButton.display !== "flex" || state.queueEpisodeButton.alignItems !== "center"
    || state.queueEpisodeButton.gap !== "8px" || state.queueEpisodeButton.padding !== "0px"
    || !near(state.queueEpisodeButton.rect.height, 56, 0.5)) {
    fail(failures, `${name}/${phase}: episode action was overridden (${JSON.stringify(state.queueEpisodeButton)})`);
  }
  if (!near(state.queueEpisodeCover.rect.width, 48, 0.5) || !near(state.queueEpisodeCover.rect.height, 48, 0.5)) fail(failures, `${name}/${phase}: cover is not 48px square`);
  if (!near(state.queueEpisodeBadge.rect.width, 20, 0.5) || !near(state.queueEpisodeBadge.rect.height, 20, 0.5)
    || state.queueEpisodeBadge.rect.right > state.queueEpisodeCover.rect.right + 0.5
    || state.queueEpisodeBadge.rect.bottom > state.queueEpisodeCover.rect.bottom + 0.5) {
    fail(failures, `${name}/${phase}: play badge is not contained at the cover bottom-right`);
  }
  if (!near(state.queueEpisodeCopy.rect.x - state.queueEpisodeCover.rect.right, 8, 0.5)
    || state.queueEpisodeCopy.rect.x < state.queueEpisodeCover.rect.right - 0.5
    || state.queueEpisodeTitle.whiteSpace !== "normal") {
    fail(failures, `${name}/${phase}: copy/title intrudes into the cover or cannot wrap`);
  }
  const handleCenter = state.queueDragHandle.rect.y + state.queueDragHandle.rect.height / 2;
  const iconCenter = state.queueDragIcon.rect.y + state.queueDragIcon.rect.height / 2;
  if (!near(state.queueDragIcon.rect.width, 16, 0.5) || !near(state.queueDragIcon.rect.height, 16, 0.5)
    || !near(handleCenter, iconCenter, 0.5)) fail(failures, `${name}/${phase}: drag icon is not centered in its handle`);
  if (!near(state.queueRow.rect.right - state.queueDragHandle.rect.right, 4, 0.5)) fail(failures, `${name}/${phase}: drag handle lost the row's 4px right inset`);
}

async function screenshot(page, name, phase) {
  await page.screenshot({ path: join(outputDir, `${name}-${phase}.png`), fullPage: false });
}

async function runScenario(browser, viewport, episode) {
  const name = viewport.name;
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
    hasTouch: viewport.hasTouch,
    isMobile: viewport.isMobile,
  });
  const page = await context.newPage();
  const failures = [];
  const phases = {};
  try {
    await page.goto(new URL("/dashboard/episodes", baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    const targetRow = page.locator(`.library-episode-row:has(a[href='/dashboard/episodes/${episode.id}'])`);
    const rowMore = targetRow.locator(".library-row-more");
    await rowMore.waitFor({ state: "visible", timeout: 15_000 });

    await rowMore.click();
    await page.locator(".library-episode-control-layer").waitFor({ state: "visible", timeout: 5_000 });
    phases.dialogBeforePlayer = await readSurfaces(page);
    assertNoOverflow(phases.dialogBeforePlayer, name, "dialog-before-player", failures);
    if (!phases.dialogBeforePlayer.dialogPanel) fail(failures, `${name}/dialog-before-player: episode control panel did not open`);
    if (!String(phases.dialogBeforePlayer.dialogCenterStack[0]?.className).includes("library-episode-control")) fail(failures, `${name}/dialog-before-player: dialog is not topmost at its center`);

    await page.locator(".library-episode-control-dialog [data-control-action]").first().click();
    await page.locator(".global-player").waitFor({ state: "visible", timeout: 8_000 });
    await page.waitForTimeout(160);
    const compactPlay = page.locator(".compact-player-cover");
    if ((await compactPlay.getAttribute("aria-label"))?.match(/Pause|暂停/i)) await compactPlay.click();

    await scrollTo(page, 0);
    // Establish an explicit non-hover baseline before measuring the compact
    // player. The previous dialog/preview pointer location can land on the
    // fixed player after it mounts, which would otherwise make the default
    // sample indistinguishable from the fine-pointer hover state.
    await page.mouse.move(1, 1);
    await page.waitForTimeout(80);
    phases.compactTop = await readSurfaces(page);
    assertNoOverflow(phases.compactTop, name, "compact-top", failures);
    assertPlayer(phases.compactTop, name, "compact-top", failures);
    assertStaticCover(phases.compactTop.compactCoverImage, name, "compact-paused", failures);
    if (phases.compactTop.compactProgress?.transition !== "none") {
      fail(failures, `${name}/compact-top: progress control inherited ${phases.compactTop.compactProgress?.transition} instead of an explicit no-op transition`);
    }
    if (phases.compactTop.compactTitle?.transition !== "none") {
      fail(failures, `${name}/compact-top: title control inherited ${phases.compactTop.compactTitle?.transition} instead of an explicit no-op transition`);
    }
    await compactPlay.click();
    await page.waitForFunction(() => document.querySelector("audio")?.paused === false, null, { timeout: 5_000 });
    phases.compactPlaying = await readSurfaces(page);
    assertCompactRotating(phases.compactPlaying.compactCoverImage, name, "compact-playing", failures, phases.compactPlaying.reducedMotion);
    await compactPlay.click();
    await page.waitForFunction(() => document.querySelector("audio")?.paused === true, null, { timeout: 5_000 });
    const compactProgressBox = await page.locator(".compact-player-progress").boundingBox();
    if (compactProgressBox) {
      await page.mouse.move(compactProgressBox.x + compactProgressBox.width * 0.72, compactProgressBox.y + compactProgressBox.height / 2);
      await page.waitForTimeout(140);
      const compactPreviewHover = await readSurfaces(page);
      if (compactPreviewHover.compactPreview) {
        fail(failures, `${name}/compact-preview-hover: compact progress mounted a time preview: ${JSON.stringify(compactPreviewHover.compactPreview)}`);
      }
      phases.compactPreviewAbsent = compactPreviewHover.compactPreview === null;
      await page.mouse.move(1, 1);
    }

    if (!viewport.hasTouch && phases.compactTop.player && phases.compactTop.compactControls && phases.compactTop.compactProgressTrack) {
      await page.locator(".global-player").hover({ position: { x: 16, y: 7 } });
      await page.waitForTimeout(180);
      const playerHover = await readSurfaces(page);
      const defaultPlayer = phases.compactTop.player.rect;
      const hoverPlayer = playerHover.player?.rect;
      const defaultControls = phases.compactTop.compactControls.rect;
      const hoverControls = playerHover.compactControls?.rect;
      const defaultTrack = phases.compactTop.compactProgressTrack.rect;
      const hoverTrack = playerHover.compactProgressTrack?.rect;
      if (!hoverPlayer || hoverPlayer.height < 57 || hoverPlayer.height > 59) {
        fail(failures, `${name}/player-hover: compact surface did not rise to 58px: ${JSON.stringify(playerHover.player)}`);
      }
      if (hoverPlayer && Math.abs((defaultPlayer.y - hoverPlayer.y) - 2) > 1 || hoverPlayer && Math.abs(hoverPlayer.bottom - defaultPlayer.bottom) > 1) {
        fail(failures, `${name}/player-hover: top/bottom anchors drifted unexpectedly: ${JSON.stringify({ default: defaultPlayer, hover: hoverPlayer })}`);
      }
      if (hoverControls && Math.abs(hoverControls.y - defaultControls.y) > 1) {
        fail(failures, `${name}/player-hover: control row moved with the top edge: ${JSON.stringify({ default: defaultControls, hover: hoverControls })}`);
      }
      if (hoverTrack && Math.abs(hoverTrack.y - defaultTrack.y) > 1) {
        fail(failures, `${name}/player-hover: progress rail moved with the upper edge instead of staying anchored: ${JSON.stringify({ default: defaultTrack, hover: hoverTrack })}`);
      }
      await page.mouse.move(1, 1);
      await page.waitForTimeout(180);
      const playerLeave = await readSurfaces(page);
      if (!playerLeave.player || Math.abs(playerLeave.player.rect.height - 56) > 1 || Math.abs(playerLeave.player.rect.y - defaultPlayer.y) > 1) {
        fail(failures, `${name}/player-hover-leave: compact surface did not restore its default rect: ${JSON.stringify(playerLeave.player)}`);
      }
      phases.playerHover = { default: phases.compactTop.player, hover: playerHover.player, controls: { default: defaultControls, hover: hoverControls }, track: { default: defaultTrack, hover: hoverTrack }, leave: playerLeave.player };
    }
    await page.locator(".compact-player-title").hover();
    const compactHover = await readSurfaces(page);
    if (compactHover.compactTitle?.opacity !== "1" || compactHover.compactTitle?.transform !== "none") {
      fail(failures, `${name}/compact-hover: title changed opacity/transform (${compactHover.compactTitle?.opacity}/${compactHover.compactTitle?.transform})`);
    }
    if (compactHover.compactTitle?.rect.width !== phases.compactTop.compactTitle?.rect.width
      || compactHover.compactTitle?.rect.height !== phases.compactTop.compactTitle?.rect.height) {
      fail(failures, `${name}/compact-hover: title geometry changed from ${JSON.stringify(phases.compactTop.compactTitle?.rect)} to ${JSON.stringify(compactHover.compactTitle?.rect)}`);
    }
    await page.mouse.move(1, 1);
    const compactTitleBox = await page.locator(".compact-player-title").boundingBox();
    if (compactTitleBox) {
      await page.mouse.move(compactTitleBox.x + compactTitleBox.width / 2, compactTitleBox.y + compactTitleBox.height / 2);
      await page.locator(".compact-player-title").evaluate((element) => {
        element.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopImmediatePropagation();
        }, { capture: true, once: true });
      });
      await page.mouse.down();
      const compactPressed = await readSurfaces(page);
      if (compactPressed.compactTitle?.opacity !== "1" || compactPressed.compactTitle?.transform !== "none") {
        fail(failures, `${name}/compact-press: title changed opacity/transform (${compactPressed.compactTitle?.opacity}/${compactPressed.compactTitle?.transform})`);
      }
      await page.mouse.up();
    }
    await screenshot(page, name, "compact");

    await scrollTo(page, phases.compactTop.maxScrollTop);
    // The preceding pointer-down check ends over the title. Clear that
    // hover state before the end-of-page baseline so scrolling does not turn
    // a default player assertion into an accidental hover assertion.
    await page.mouse.move(1, 1);
    await page.waitForTimeout(80);
    phases.compactEnd = await readSurfaces(page);
    assertNoOverflow(phases.compactEnd, name, "compact-end", failures);
    assertPlayer(phases.compactEnd, name, "compact-end", failures);
    assertContentClearance(phases.compactEnd, name, "compact-end", phases.compactEnd.player, failures);

    await scrollTo(page, 0);
    const compactTimeBeforeExpand = await page.locator("audio").first().evaluate((audio) => audio.currentTime);
    await page.locator(".compact-player-progress").click({ position: { x: 12, y: 7 } });
    await page.locator(".expanded-player").waitFor({ state: "visible", timeout: 5_000 });
    const compactTimeAfterExpand = await page.locator("audio").first().evaluate((audio) => audio.currentTime);
    phases.expandedTop = await readSurfaces(page);
    phases.compactExpandDelta = Number(Math.abs(compactTimeAfterExpand - compactTimeBeforeExpand).toFixed(3));
    if (phases.compactExpandDelta > 0.35) fail(failures, `${name}/compact-expand: compact progress click sought by ${phases.compactExpandDelta}s instead of only expanding`);
    if (!phases.expandedTop.expanded) fail(failures, `${name}/expanded-top: expanded player is missing`);
    if (phases.expandedTop.expanded && (phases.expandedTop.expanded.rect.height < 308 || phases.expandedTop.expanded.rect.height > 340)) fail(failures, `${name}/expanded-top: expanded player height ${phases.expandedTop.expanded.rect.height}px is outside the measured range`);
    assertInsideViewport(phases.expandedTop.expanded, phases.expandedTop, name, "expanded-top", failures);
    if (phases.expandedTop.nav && phases.expandedTop.expanded?.rect.bottom > phases.expandedTop.nav.rect.y + 0.5) fail(failures, `${name}/expanded-top: expanded player crosses the mobile navigation`);
    assertStaticCover(phases.expandedTop.expandedCoverImage, name, "expanded-paused", failures);
    const expandedProgressBox = await page.locator(".expanded-player-progress").boundingBox();
    if (expandedProgressBox) {
      await page.mouse.move(expandedProgressBox.x + expandedProgressBox.width * 0.72, expandedProgressBox.y + expandedProgressBox.height / 2);
      await page.waitForTimeout(140);
      const expandedPreviewHover = await readSurfaces(page);
      const hoverLeft = Number.parseFloat(expandedPreviewHover.expandedPreview?.left || "NaN");
      if (!expandedPreviewHover.expandedPreview?.className.includes("is-visible") || Number.parseFloat(expandedPreviewHover.expandedPreview?.opacity || "0") < 0.9) {
        fail(failures, `${name}/expanded-preview-hover: progress preview did not become visible: ${JSON.stringify(expandedPreviewHover.expandedPreview)}`);
      }
      await page.mouse.move(1, 1);
      await page.waitForTimeout(20);
      const expandedPreviewLeave = await readSurfaces(page);
      const leaveLeft = Number.parseFloat(expandedPreviewLeave.expandedPreview?.left || "NaN");
      if (!Number.isFinite(hoverLeft) || !Number.isFinite(leaveLeft) || Math.abs(leaveLeft - hoverLeft) > 0.5) {
        fail(failures, `${name}/expanded-preview-leave: preview jumped from hover left ${hoverLeft}px to ${leaveLeft}px before hiding`);
      }
      await page.waitForTimeout(140);
      const expandedPreviewHidden = await readSurfaces(page);
      if (expandedPreviewHidden.expandedPreview?.className.includes("is-visible") || Number.parseFloat(expandedPreviewHidden.expandedPreview?.opacity || "1") > 0.05) {
        fail(failures, `${name}/expanded-preview-leave: preview did not hide after leaving: ${JSON.stringify(expandedPreviewHidden.expandedPreview)}`);
      }
      phases.expandedPreviewExit = {
        hover: expandedPreviewHover.expandedPreview,
        leave: expandedPreviewLeave.expandedPreview,
        hidden: expandedPreviewHidden.expandedPreview,
      };
    }
    for (const [index, jump] of (phases.expandedTop.jumpIcons || []).entries()) {
      if (!jump.icon || !jump.seconds) {
        fail(failures, `${name}/expanded-top: jump icon ${index} is missing its seconds label`);
      } else {
        const iconCenter = jump.icon.y + jump.icon.height / 2;
        const secondsCenter = jump.seconds.y + jump.seconds.height / 2;
        if (secondsCenter <= iconCenter + 1) fail(failures, `${name}/expanded-top: jump icon ${index} seconds are not optically below the glyph center (${JSON.stringify(jump)})`);
        if (jump.secondsFontSize !== "12px" || jump.secondsLineHeight !== "14px" || !/matrix\([^,]+, [^,]+, [^,]+, [^,]+, [^,]+, [1-9]/.test(jump.secondsTransform)) {
          fail(failures, `${name}/expanded-top: jump icon ${index} seconds style is not optically lowered: ${JSON.stringify(jump)}`);
        }
      }
    }
    await screenshot(page, name, "expanded");

    const expandedPlay = page.locator(".expanded-player-play");
    await expandedPlay.click();
    await page.waitForFunction(() => document.querySelector("audio")?.paused === false, null, { timeout: 5_000 });
    phases.expandedPlaying = await readSurfaces(page);
    assertStaticCover(phases.expandedPlaying.expandedCoverImage, name, "expanded-playing", failures);
    await expandedPlay.click();
    await page.waitForFunction(() => document.querySelector("audio")?.paused === true, null, { timeout: 5_000 });

    const audioAt = Math.min(120, Math.max(45, (phases.expandedTop.audio?.duration || 180) - 60));
    await page.locator("audio").first().evaluate((audio, seconds) => {
      audio.pause();
      audio.currentTime = seconds;
      audio.dispatchEvent(new Event("timeupdate"));
    }, audioAt);
    await page.getByRole("button", { name: /后退 15 秒|Back 15 seconds/i }).click();
    const afterBack = await page.locator("audio").first().evaluate((audio) => audio.currentTime);
    await page.getByRole("button", { name: /前进 30 秒|Forward 30 seconds/i }).click();
    const afterForward = await page.locator("audio").first().evaluate((audio) => audio.currentTime);
    phases.jumpControls = { start: audioAt, afterBack, afterForward };
    if (!near(afterBack, Math.max(0, audioAt - 15), 0.75)) fail(failures, `${name}/jump-controls: back 15 landed at ${afterBack}s`);
    if (!near(afterForward, Math.max(0, audioAt - 15) + 30, 0.75)) fail(failures, `${name}/jump-controls: forward 30 landed at ${afterForward}s`);

    const progressInput = page.locator(".expanded-player-progress input");
    const progressRect = await progressInput.boundingBox();
    if (progressRect && (phases.expandedTop.audio?.duration || 0) > 0) {
      await page.mouse.click(progressRect.x + progressRect.width * 0.25, progressRect.y + progressRect.height / 2);
      await page.waitForTimeout(80);
      const seekTime = await page.locator("audio").first().evaluate((audio) => audio.currentTime);
      const expectedSeek = phases.expandedTop.audio.duration * 0.25;
      phases.expandedSeek = { seekTime, expectedSeek };
      if (!near(seekTime, expectedSeek, Math.max(1.5, phases.expandedTop.audio.duration * 0.015))) fail(failures, `${name}/expanded-seek: progress click landed at ${seekTime}s instead of ${expectedSeek}s`);
    }

    const settingsTrigger = page.locator(".expanded-player-primary-controls > [aria-haspopup='dialog']");
    await settingsTrigger.click();
    await page.locator(".player-settings-dialog").waitFor({ state: "visible", timeout: 5_000 });
    phases.settingsOpen = await readSurfaces(page);
    assertNoOverflow(phases.settingsOpen, name, "settings-open", failures);
    assertFullViewport(phases.settingsOpen.settingsLayer, phases.settingsOpen, name, "settings-open", failures);
    assertInsideViewport(phases.settingsOpen.settingsDialog, phases.settingsOpen, name, "settings-open", failures);
    const expectedSettingsWidth = Math.min(384, phases.settingsOpen.clientWidth - 6);
    if (!near(phases.settingsOpen.settingsDialog?.rect.width || 0, expectedSettingsWidth, 1)) fail(failures, `${name}/settings-open: settings width is not ${expectedSettingsWidth}px`);
    if (!near(phases.settingsOpen.settingsDialog?.rect.height || 0, 322, 1)) fail(failures, `${name}/settings-open: settings height is not 322px`);
    if (!String(phases.settingsOpen.settingsLayer?.backdropFilter).includes("blur(4px)")) fail(failures, `${name}/settings-open: settings backdrop blur is missing`);
    if (phases.settingsOpen.settingsExpanded !== "true") fail(failures, `${name}/settings-open: trigger aria-expanded is not true`);
    if (phases.settingsOpen.bodyOverflowInline !== "hidden") fail(failures, `${name}/settings-open: body scrolling is not locked`);
    await screenshot(page, name, "settings");
    await page.keyboard.press("Escape");
    await page.locator(".player-settings-layer").waitFor({ state: "detached", timeout: 2_000 });
    phases.settingsClosed = await readSurfaces(page);
    if (!String(phases.settingsClosed.activeClass).includes("player-button")) fail(failures, `${name}/settings-close: focus did not return to the settings trigger`);
    if (phases.settingsClosed.bodyOverflowInline === "hidden") fail(failures, `${name}/settings-close: body scroll lock was not restored`);

    await scrollTo(page, phases.expandedTop.maxScrollTop);
    phases.expandedEnd = await readSurfaces(page);
    assertNoOverflow(phases.expandedEnd, name, "expanded-end", failures);
    assertContentClearance(phases.expandedEnd, name, "expanded-end", phases.expandedEnd.expanded, failures);
    assertInsideViewport(phases.expandedEnd.expanded, phases.expandedEnd, name, "expanded-end", failures);
    await page.locator(".collapse-player").click();
    await page.locator(".global-player").waitFor({ state: "visible", timeout: 5_000 });

    const queueTrigger = page.locator(".compact-player-queue");
    await queueTrigger.click();
    await page.locator(".queue-drawer").waitFor({ state: "visible", timeout: 5_000 });
    await page.waitForTimeout(40);
    phases.queueOpen = await readSurfaces(page);
    assertNoOverflow(phases.queueOpen, name, "queue-open", failures);
    assertFullViewport(phases.queueOpen.queueLayer, phases.queueOpen, name, "queue-open", failures);
    assertInsideViewport(phases.queueOpen.queueDrawer, phases.queueOpen, name, "queue-open", failures);
    const expectedQueueWidth = phases.queueOpen.clientWidth <= 600 ? phases.queueOpen.clientWidth : 576;
    if (!near(phases.queueOpen.queueDrawer?.rect.width || 0, expectedQueueWidth, 1)) fail(failures, `${name}/queue-open: queue sheet width is not ${expectedQueueWidth}px`);
    if (!near(phases.queueOpen.queueDrawer?.rect.bottom || 0, phases.queueOpen.viewport.height, 1)) fail(failures, `${name}/queue-open: queue sheet is not attached to the viewport bottom`);
    if (phases.queueOpen.queueIds.length === 2 && !near(phases.queueOpen.queueDrawer?.rect.height || 0, 364, 1)) fail(failures, `${name}/queue-open: two-row queue sheet height is not 364px`);
    if ((phases.queueOpen.queueLayer?.zIndex || 0) <= (phases.queueOpen.player?.zIndex || 0)) fail(failures, `${name}/queue-open: queue layer is not above the player`);
    if (phases.queueOpen.nav && (phases.queueOpen.queueLayer?.zIndex || 0) <= phases.queueOpen.nav.zIndex) fail(failures, `${name}/queue-open: queue layer is not above mobile navigation`);
    if (!String(phases.queueOpen.queueLayer?.backdropFilter).includes("blur(4px)")) fail(failures, `${name}/queue-open: queue backdrop blur is missing`);
    if (phases.queueOpen.bodyOverflowInline !== "hidden") fail(failures, `${name}/queue-open: body scrolling is not locked`);
    const countMatch = phases.queueOpen.queueCount.match(/(\d+)\/100/);
    if (Number(countMatch?.[1]) !== phases.queueOpen.queueIds.length + 1) fail(failures, `${name}/queue-open: queue count does not include Current plus Next`);
    if (!String(phases.queueOpen.queueCenterStack[0]?.className).includes("queue-drawer")) fail(failures, `${name}/queue-open: queue sheet is not topmost`);
    assertQueueRow(phases.queueOpen, name, failures);
    await screenshot(page, name, "queue");

    await page.keyboard.press("Shift+Tab");
    phases.queueReverseTab = await readSurfaces(page);
    if (!phases.queueReverseTab.queueFocusInside) fail(failures, `${name}/queue-focus: Shift+Tab escaped the modal`);
    await page.locator(".queue-drawer").focus();
    await page.keyboard.press("Tab");
    phases.queueForwardTab = await readSurfaces(page);
    if (!phases.queueForwardTab.queueFocusInside) fail(failures, `${name}/queue-focus: Tab escaped the modal`);

    const refreshed = page.waitForResponse((response) => response.request().method() === "GET" && response.url().includes("/api/episodes?state=queued"), { timeout: 8_000 });
    await page.locator(".queue-footer-icon").first().click();
    await refreshed;
    phases.queueRefresh = { requested: true };

    if (name === "desktop-1440" && phases.queueOpen.queueIds.length >= 2) {
      const handles = page.locator(".queue-drag-handle");
      const first = await handles.first().boundingBox();
      const second = await handles.nth(1).boundingBox();
      if (first && second) {
        const reordered = page.waitForResponse((response) => response.request().method() === "GET" && response.url().includes("/api/episodes?state=queued"), { timeout: 10_000 });
        await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
        await page.mouse.down();
        await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2 + 8, { steps: 3 });
        await page.mouse.move(second.x + second.width / 2, second.y + second.height / 2, { steps: 12 });
        await page.mouse.up();
        await reordered;
        await page.waitForTimeout(100);
        const queueAfter = await readSurfaces(page);
        const persistedIds = (await readQueue()).map((item) => item.id).filter((id) => phases.queueOpen.queueIds.includes(id));
        phases.queueReorder = { before: phases.queueOpen.queueIds, after: queueAfter.queueIds, persistedIds };
        if (queueAfter.queueIds.join(",") === phases.queueOpen.queueIds.join(",")) fail(failures, `${name}/queue-reorder: pointer drag did not change visual order`);
        if (persistedIds.join(",") !== queueAfter.queueIds.join(",")) fail(failures, `${name}/queue-reorder: persisted order does not match visual order`);
      }
    }

    await page.keyboard.press("Escape");
    await page.locator(".queue-drawer").waitFor({ state: "detached", timeout: 2_000 });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    phases.queueEscapeClosed = await readSurfaces(page);
    if (!String(phases.queueEscapeClosed.activeClass).includes("compact-player-queue")) fail(failures, `${name}/queue-close: Escape did not restore queue-trigger focus`);
    if (phases.queueEscapeClosed.bodyOverflowInline === "hidden") fail(failures, `${name}/queue-close: Escape did not restore body scrolling`);

    await queueTrigger.click();
    await page.locator(".queue-drawer").waitFor({ state: "visible", timeout: 5_000 });
    await page.locator(".queue-drawer-layer").click({ position: { x: 4, y: 4 } });
    await page.locator(".queue-drawer").waitFor({ state: "detached", timeout: 2_000 });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    phases.queueOutsideClosed = await readSurfaces(page);
    if (!String(phases.queueOutsideClosed.activeClass).includes("compact-player-queue")) fail(failures, `${name}/queue-close: outside click did not restore queue-trigger focus`);

    await scrollTo(page, 0);
    await rowMore.click();
    await page.locator(".library-episode-control-layer").waitFor({ state: "visible", timeout: 5_000 });
    phases.dialogWithPlayer = await readSurfaces(page);
    assertNoOverflow(phases.dialogWithPlayer, name, "dialog-with-player", failures);
    if ((phases.dialogWithPlayer.dialogLayer?.zIndex || 0) <= (phases.dialogWithPlayer.player?.zIndex || 0)) fail(failures, `${name}/dialog-with-player: dialog layer is not above player`);
    if (phases.dialogWithPlayer.nav && (phases.dialogWithPlayer.dialogLayer?.zIndex || 0) <= phases.dialogWithPlayer.nav.zIndex) fail(failures, `${name}/dialog-with-player: dialog layer is not above navigation`);
    await page.locator(".library-episode-control-dialog [data-control-close]").click();
    await page.locator(".library-episode-control-layer").waitFor({ state: "detached", timeout: 2_000 });

    await scrollTo(page, 0);
    await page.locator(".compact-player-progress").click({ position: { x: 12, y: 7 } });
    await page.locator(".expanded-player").waitFor({ state: "visible", timeout: 5_000 });
    const routeProbeStart = await page.locator("audio").first().evaluate((audio) => {
      const target = Number.isFinite(audio.duration) && audio.duration > 12
        ? Math.min(60, audio.duration - 6)
        : 0;
      audio.pause();
      audio.currentTime = target;
      audio.dispatchEvent(new Event("timeupdate"));
      return target;
    });
    await page.locator(".expanded-player-play").click();
    await page.waitForFunction(() => document.querySelector("audio")?.paused === false, null, { timeout: 5_000 });
    const routeMediaBefore = await page.locator("audio").first().evaluate((audio, marker) => {
      audio.dataset.routeLifecycleProbe = marker;
      return {
        marker,
        src: audio.currentSrc,
        paused: audio.paused,
        currentTime: audio.currentTime,
      };
    }, name);
    const episodeDestination = new URL(`/dashboard/episodes/${episode.id}`, baseUrl).toString();
    await Promise.all([
      page.waitForURL(episodeDestination, { timeout: 15_000 }),
      page.locator(`.expanded-player-secondary-controls a[href='/dashboard/episodes/${episode.id}']`).click(),
    ]);
    await page.locator(".global-player").waitFor({ state: "visible", timeout: 8_000 });
    await page.locator(".expanded-player").waitFor({ state: "detached", timeout: 5_000 });
    await page.waitForTimeout(900);
    const routeMediaAfter = await page.locator("audio").first().evaluate((audio) => ({
      marker: audio.dataset.routeLifecycleProbe || null,
      src: audio.currentSrc,
      paused: audio.paused,
      currentTime: audio.currentTime,
    }));
    phases.episodeEntry = {
      pathname: new URL(page.url()).pathname,
      routeProbeStart,
      before: routeMediaBefore,
      after: routeMediaAfter,
      surfaces: await readSurfaces(page),
    };
    if (phases.episodeEntry.pathname !== `/dashboard/episodes/${episode.id}`) fail(failures, `${name}/episode-entry: destination is ${phases.episodeEntry.pathname}`);
    if (phases.episodeEntry.surfaces.expanded || !phases.episodeEntry.surfaces.player) fail(failures, `${name}/episode-entry: entering detail did not replace expanded player with compact player`);
    if (routeMediaAfter.marker !== routeMediaBefore.marker || routeMediaAfter.src !== routeMediaBefore.src) fail(failures, `${name}/episode-entry: SPA navigation replaced the persistent media owner or source`);
    if (routeMediaAfter.paused) fail(failures, `${name}/episode-entry: collapsing the player paused active playback`);
    if (routeMediaAfter.currentTime <= routeMediaBefore.currentTime + 0.35) fail(failures, `${name}/episode-entry: playback clock did not continue across navigation`);
    await screenshot(page, name, "episode-entry-compact");

    await page.goBack({ waitUntil: "domcontentloaded", timeout: 15_000 });
    await page.waitForURL(new URL("/dashboard/episodes", baseUrl).toString(), { timeout: 15_000 });
    await page.locator(".global-player").waitFor({ state: "visible", timeout: 8_000 });
    await settle(page);
    phases.episodeEntryReturn = await readSurfaces(page);
    if (phases.episodeEntryReturn.expanded || !phases.episodeEntryReturn.player) fail(failures, `${name}/episode-entry-return: Browser Back replayed the old expanded surface`);
    if (phases.episodeEntryReturn.audio?.paused) fail(failures, `${name}/episode-entry-return: Browser Back paused active playback`);
    await page.locator(".compact-player-cover").click();
    await page.waitForFunction(() => document.querySelector("audio")?.paused === true, null, { timeout: 5_000 });
  } catch (error) {
    fail(failures, `${name}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await context.close();
  }
  return { viewport, episodeId: episode.id, phases, failures };
}

async function main() {
  mkdirSync(outputDir, { recursive: true });
  const episode = await resolveEpisode();
  const queueBefore = await readQueue();
  const queueIdsBefore = queueBefore.map((item) => item.id);
  const browser = await chromium.launch({ channel: process.env.UI_LAB_BROWSER_CHANNEL || "chrome", headless: true });
  const results = [];
  try {
    for (const viewport of viewports) results.push(await runScenario(browser, viewport, episode));
  } finally {
    await browser.close();
    await restoreQueue(queueIdsBefore);
  }
  const failures = results.flatMap((result) => result.failures);
  const report = {
    generatedAt: new Date().toISOString(),
    baseUrl,
    episode: { id: episode.id, title: episode.title },
    queueIdsBefore,
    viewports,
    summary: {
      scenarios: results.length,
      passed: results.length - results.filter((result) => result.failures.length).length,
      failed: results.filter((result) => result.failures.length).length,
      failures: failures.length,
    },
    results,
  };
  const reportPath = join(outputDir, "report.json");
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({ ...report.summary, report: reportPath }, null, 2));
  if (failures.length) {
    console.error(failures.map((failure) => `- ${failure}`).join("\n"));
    process.exitCode = 1;
  }
}

await main();
