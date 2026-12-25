#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import {
  createDiscoveryCardAudit,
  createDiscoveryCardFixture,
  installDiscoveryCardFixtureRoutes,
} from "./discovery-card-fixture.mjs";

const scriptDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const labRoot = resolve(scriptDir, "..");
const artifactRoot = join(labRoot, "artifacts");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const outputDir = join(artifactRoot, `${new Date().toISOString().replace(/[:.]/g, "-")}-discovery-card-continuity-matrix`);

const viewports = [
  { name: "phone-320", width: 320, height: 720, contentX: 16, contentWidth: 288, titleY: 56, columns: 1 },
  { name: "phone-390", width: 390, height: 844, contentX: 16, contentWidth: 358, titleY: 56, columns: 1 },
  { name: "tablet-768", width: 768, height: 900, contentX: 24, contentWidth: 720, titleY: 72, columns: 1 },
  { name: "desktop-1024", width: 1024, height: 900, contentX: 200, contentWidth: 800, titleY: 64, columns: 2 },
  { name: "desktop-1440", width: 1440, height: 900, contentX: 200, contentWidth: 1216, titleY: 64, columns: 3 },
];

const routes = [
  { name: "episodes", path: "/dashboard/trending/episodes", family: "episode", selector: ".discovery-episode-card", detailSelector: ".episode-layout" },
  { name: "podcasts", path: "/dashboard/trending/podcasts", family: "podcast", selector: ".discovery-podcast-card", detailSelector: ".podcast-detail-page" },
  { name: "latest", path: "/dashboard/trending/latest", family: "episode", selector: ".discovery-episode-card", detailSelector: ".episode-layout" },
];
const returnRoutes = routes;

function closeEnough(actual, expected, tolerance = 0.75) {
  return Math.abs(actual - expected) <= tolerance;
}

function addFailure(failures, message) {
  failures.push(message);
}

function colorAlpha(color) {
  const slashMatch = color.match(/\/\s*([\d.eE+-]+)\s*\)/);
  if (slashMatch) return Number(slashMatch[1]);
  const rgbaMatch = color.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.eE+-]+)\)$/);
  if (rgbaMatch) return Number(rgbaMatch[1]);
  return color === "transparent" ? 0 : 1;
}

function sameRect(a, b) {
  return ["documentX", "documentY", "width", "height"].every((field) => closeEnough(a[field], b[field]));
}

function sameVisual(a, b) {
  return a.background === b.background
    && a.opacity === b.opacity
    && a.transform === b.transform
    && a.scale === b.scale
    && a.boxShadow === b.boxShadow;
}

async function settle(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await page.waitForTimeout(180);
}

async function loadYouTubeImages(page, selector) {
  const marks = page.locator(`${selector} .content-source-mark.is-youtube`);
  for (let index = 0; index < await marks.count(); index += 1) {
    const image = marks.nth(index).locator("xpath=ancestor::a[1]//img").first();
    if (!await image.count()) continue;
    await image.scrollIntoViewIfNeeded();
    await image.evaluate((element) => element.complete || new Promise((resolve) => {
      element.addEventListener("load", resolve, { once: true });
      element.addEventListener("error", resolve, { once: true });
      window.setTimeout(resolve, 5_000);
    }));
  }
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(80);
}

async function readPageState(page, route) {
  return page.evaluate(({ family, selector }) => {
    const title = document.querySelector(".discovery-page > h1");
    const card = document.querySelector(selector);
    const grid = document.querySelector(".discovery-grid");
    const chevron = card?.querySelector(".discovery-card-chevron");
    const titleRect = title?.getBoundingClientRect();
    const cardRect = card?.getBoundingClientRect();
    const gridStyle = grid ? getComputedStyle(grid) : null;
    const cardStyle = card ? getComputedStyle(card) : null;
    const chevronRect = chevron?.getBoundingClientRect();
    const chevronStyle = chevron ? getComputedStyle(chevron) : null;
    return {
      family,
      viewport: {
        innerWidth,
        innerHeight,
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        visualWidth: visualViewport?.width ?? null,
        visualOffsetLeft: visualViewport?.offsetLeft ?? null,
      },
      title: titleRect ? {
        documentX: Number((titleRect.x + scrollX).toFixed(2)),
        documentY: Number((titleRect.y + scrollY).toFixed(2)),
        width: Number(titleRect.width.toFixed(2)),
        height: Number(titleRect.height.toFixed(2)),
      } : null,
      columns: gridStyle?.gridTemplateColumns.split(" ").filter(Boolean).length ?? 0,
      card: cardRect && cardStyle ? {
        documentX: Number((cardRect.x + scrollX).toFixed(2)),
        documentY: Number((cardRect.y + scrollY).toFixed(2)),
        width: Number(cardRect.width.toFixed(2)),
        height: Number(cardRect.height.toFixed(2)),
        background: cardStyle.backgroundColor,
        opacity: cardStyle.opacity,
        transform: cardStyle.transform,
        scale: cardStyle.scale,
        boxShadow: cardStyle.boxShadow,
        outlineStyle: cardStyle.outlineStyle,
        transitionProperty: cardStyle.transitionProperty,
        transitionDuration: cardStyle.transitionDuration,
        transitionEasing: cardStyle.transitionTimingFunction,
      } : null,
      chevron: chevronRect && chevronStyle ? {
        documentX: Number((chevronRect.x + scrollX).toFixed(2)),
        documentY: Number((chevronRect.y + scrollY).toFixed(2)),
        width: Number(chevronRect.width.toFixed(2)),
        height: Number(chevronRect.height.toFixed(2)),
        opacity: chevronStyle.opacity,
        transform: chevronStyle.transform,
        transitionDuration: chevronStyle.transitionDuration,
        transitionEasing: chevronStyle.transitionTimingFunction,
      } : null,
      chevronCount: card?.querySelectorAll(".discovery-card-chevron").length ?? 0,
      activeIsCard: document.activeElement === card,
      youtubeCards: Array.from(document.querySelectorAll(`${selector} .content-source-mark.is-youtube`)).map((mark) => {
        const sourceCard = mark.closest("a");
        const markRect = mark.getBoundingClientRect();
        return {
          width: Number(markRect.width.toFixed(2)),
          height: Number(markRect.height.toFixed(2)),
          fill: getComputedStyle(mark.querySelector("svg path")).fill,
          image: sourceCard?.querySelector(".discovery-episode-cover > img")?.getAttribute("src") || "",
          currentSrc: sourceCard?.querySelector(".discovery-episode-cover > img")?.currentSrc || "",
          complete: sourceCard?.querySelector(".discovery-episode-cover > img")?.complete ?? false,
          naturalWidth: sourceCard?.querySelector(".discovery-episode-cover > img")?.naturalWidth ?? 0,
          naturalHeight: sourceCard?.querySelector(".discovery-episode-cover > img")?.naturalHeight ?? 0,
        };
      }),
      scrollY,
    };
  }, { family: route.family, selector: route.selector });
}

function expectedCardWidth(viewport) {
  return (viewport.contentWidth - 16 * (viewport.columns - 1)) / viewport.columns;
}

function checkBaseGeometry(failures, label, viewport, route, state) {
  if (!state.title || !state.card) {
    addFailure(failures, `${label}: title or card is missing`);
    return;
  }
  const expectedHeight = route.family === "episode" ? 88 : 96;
  if (state.viewport.clientWidth !== viewport.width) addFailure(failures, `${label}: clientWidth is ${state.viewport.clientWidth}`);
  if (!closeEnough(state.viewport.visualWidth ?? viewport.width, viewport.width)) addFailure(failures, `${label}: visual viewport width is ${state.viewport.visualWidth}`);
  if (state.viewport.scrollWidth !== state.viewport.clientWidth) addFailure(failures, `${label}: horizontal overflow ${state.viewport.scrollWidth - state.viewport.clientWidth}px`);
  if (!closeEnough(state.title.documentX, viewport.contentX) || !closeEnough(state.title.documentY, viewport.titleY)) {
    addFailure(failures, `${label}: H1 starts at ${state.title.documentX},${state.title.documentY}`);
  }
  if (!closeEnough(state.title.width, viewport.contentWidth) || !closeEnough(state.title.height, 28)) {
    addFailure(failures, `${label}: H1 is ${state.title.width}×${state.title.height}`);
  }
  if (state.columns !== viewport.columns) addFailure(failures, `${label}: grid has ${state.columns} columns`);
  if (!closeEnough(state.card.documentX, viewport.contentX) || !closeEnough(state.card.documentY, viewport.titleY + 44)) {
    addFailure(failures, `${label}: first card starts at ${state.card.documentX},${state.card.documentY}`);
  }
  if (!closeEnough(state.card.width, expectedCardWidth(viewport)) || !closeEnough(state.card.height, expectedHeight)) {
    addFailure(failures, `${label}: card is ${state.card.width}×${state.card.height}`);
  }
  if (state.card.background !== "rgba(0, 0, 0, 0)") addFailure(failures, `${label}: default background is ${state.card.background}`);
  if (state.card.opacity !== "1" || state.card.transform !== "none" || state.card.scale !== "none" || state.card.boxShadow !== "none") {
    addFailure(failures, `${label}: default card visual changed (${state.card.opacity}/${state.card.transform}/${state.card.scale}/${state.card.boxShadow})`);
  }
  if (route.family === "episode") {
    if (!state.youtubeCards.length) addFailure(failures, `${label}: no YouTube source card is rendered`);
    if (state.youtubeCards.some((card) => card.width !== 15 || card.height !== 15 || card.fill !== "rgb(255, 0, 51)"
      || !card.image.includes("/hqdefault.jpg") || !card.currentSrc.includes("ytimg.com")
      || !card.complete || card.naturalWidth <= 0 || card.naturalHeight <= 0)) {
      addFailure(failures, `${label}: YouTube thumbnail/source mark drifted ${JSON.stringify(state.youtubeCards)}`);
    }
    if (state.chevronCount !== 1 || !state.chevron) addFailure(failures, `${label}: Episode Chevron is missing`);
    else {
      if (!closeEnough(state.chevron.width, 16) || !closeEnough(state.chevron.height, 16)) addFailure(failures, `${label}: Chevron is ${state.chevron.width}×${state.chevron.height}`);
      if (!closeEnough(state.chevron.documentY, state.card.documentY + 64)) addFailure(failures, `${label}: Chevron y is ${state.chevron.documentY}`);
      if (state.chevron.opacity !== "0") addFailure(failures, `${label}: default Chevron opacity is ${state.chevron.opacity}`);
    }
    if (state.card.transitionProperty !== "background-color" || state.card.transitionDuration !== "0.15s" || state.card.transitionEasing !== "cubic-bezier(0.4, 0, 0.2, 1)") {
      addFailure(failures, `${label}: card transition is ${state.card.transitionProperty} ${state.card.transitionDuration} ${state.card.transitionEasing}`);
    }
  } else if (state.chevronCount !== 0) {
    addFailure(failures, `${label}: Podcast rendered a Chevron`);
  }
}

function checkEpisodeReveal(failures, label, initial, state) {
  if (!sameRect(initial.card, state.card)) addFailure(failures, `${label}: card border-box moved`);
  if (!closeEnough(colorAlpha(state.card.background), 0.8, 0.01)) addFailure(failures, `${label}: reveal background is ${state.card.background}`);
  if (state.card.opacity !== "1" || state.card.transform !== "none" || state.card.scale !== "none" || state.card.boxShadow !== "none") {
    addFailure(failures, `${label}: reveal changed card opacity/transform/scale/shadow`);
  }
  if (!initial.chevron || !state.chevron) {
    addFailure(failures, `${label}: Chevron state is missing`);
    return;
  }
  const movement = Number((state.chevron.documentX - initial.chevron.documentX).toFixed(2));
  if (!closeEnough(movement, 8)) addFailure(failures, `${label}: Chevron moved ${movement}px`);
  if (state.chevron.opacity !== "1") addFailure(failures, `${label}: Chevron opacity is ${state.chevron.opacity}`);
}

async function runFinePointer(browser, viewport, route) {
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1, hasTouch: false, isMobile: false });
  const page = await context.newPage();
  const fixture = createDiscoveryCardFixture();
  const audit = createDiscoveryCardAudit();
  await installDiscoveryCardFixtureRoutes(page, fixture, audit, baseUrl);
  const failures = [];
  const phases = {};
  const forbiddenRequests = [];
  const runtimeErrors = [];
  const imageErrors = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    const isNextDiagnostic = url.pathname.startsWith("/__nextjs_");
    if ((!isNextDiagnostic && request.method() !== "GET") || /\/api\/(?:asr|ai|processing|jobs|downloads?|episodes\/[^/]+\/(?:audio|process(?:\/|$)|generate(?:\/|$)))/i.test(url.pathname)) {
      forbiddenRequests.push({ method: request.method(), path: url.pathname });
    }
  });
  page.on("console", (message) => {
    if (message.type() === "error") runtimeErrors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => runtimeErrors.push(`page: ${error.message}`));
  page.on("response", (response) => {
    if (response.request().resourceType() === "image" && response.status() >= 400 && response.url().includes("ytimg.com")) {
      imageErrors.push({ status: response.status(), url: response.url() });
    }
  });
  const label = `${viewport.name}/${route.name}`;
  try {
    await page.goto(new URL(route.path, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await loadYouTubeImages(page, route.selector);
    const locator = page.locator(route.selector).first();
    await locator.waitFor({ state: "visible", timeout: 15_000 });
    const initial = await readPageState(page, route);
    checkBaseGeometry(failures, label, viewport, route, initial);
    phases.initial = initial;

    await locator.hover();
    await page.waitForTimeout(180);
    const hover = await readPageState(page, route);
    if (route.family === "episode") checkEpisodeReveal(failures, `${label}/hover`, initial, hover);
    else if (!sameRect(initial.card, hover.card) || !sameVisual(initial.card, hover.card)) addFailure(failures, `${label}/hover: Podcast visual changed`);
    phases.hover = hover;

    await page.mouse.down();
    const down = await readPageState(page, route);
    if (route.family === "episode") checkEpisodeReveal(failures, `${label}/down`, initial, down);
    else if (!sameRect(initial.card, down.card) || !sameVisual(initial.card, down.card)) addFailure(failures, `${label}/down: Podcast visual changed`);
    phases.down = down;
    await page.mouse.move(1, 1);
    await page.mouse.up();
    await page.waitForTimeout(180);
    const leave = await readPageState(page, route);
    if (!sameRect(initial.card, leave.card) || !sameVisual(initial.card, leave.card)) addFailure(failures, `${label}/leave: card did not restore`);
    if (route.family === "episode" && leave.chevron?.opacity !== "0") addFailure(failures, `${label}/leave: Chevron did not hide`);
    phases.leave = leave;

    await locator.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await page.waitForTimeout(180);
    const focus = await readPageState(page, route);
    if (!focus.activeIsCard || focus.card?.outlineStyle === "none") addFailure(failures, `${label}/focus: visible keyboard focus is missing`);
    if (route.family === "episode") checkEpisodeReveal(failures, `${label}/focus`, initial, focus);
    else if (focus.card?.background !== initial.card?.background) addFailure(failures, `${label}/focus: Podcast gained a surface`);
    phases.focus = focus;
    await page.evaluate(() => document.activeElement?.blur());

    if (viewport.name === "desktop-1440") {
      await locator.hover();
      await page.waitForTimeout(180);
      await page.screenshot({ path: join(outputDir, `${route.name}-desktop-hover.png`), fullPage: false });
      await page.mouse.move(1, 1);
      await page.waitForTimeout(180);
      const href = await locator.getAttribute("href");
      await locator.click();
      await page.waitForURL((url) => url.pathname === href, { timeout: 15_000 });
      await page.locator(route.detailSelector).first().waitFor({ state: "visible", timeout: 15_000 });
      const returnSnapshot = await page.evaluate(
        (key) => sessionStorage.getItem(key),
        `shengzhi-discovery-return-position-v1:${route.name}`,
      );
      if (returnSnapshot === null) {
        addFailure(failures, `${label}/open: return snapshot is missing`);
      }
      phases.open = { href, opened: page.url(), returnSnapshot };
      await page.goBack({ waitUntil: "domcontentloaded" });
      await settle(page);
      if (new URL(page.url()).pathname !== route.path) addFailure(failures, `${label}/open: Back returned to ${page.url()}`);
      if (!await page.locator(route.selector).count()) addFailure(failures, `${label}/open: discovery cards did not restore`);
      const restoredScroll = await page.evaluate(() => scrollY);
      if (!closeEnough(restoredScroll, 0)) addFailure(failures, `${label}/open: restored scrollY is ${restoredScroll}`);
      phases.back = { path: new URL(page.url()).pathname, scrollY: restoredScroll };
    }
    if (forbiddenRequests.length) addFailure(failures, `${label}: forbidden requests ${JSON.stringify(forbiddenRequests)}`);
    if (audit.forbiddenRequests.length) addFailure(failures, `${label}: fixture rejected requests ${JSON.stringify(audit.forbiddenRequests)}`);
    if (audit.mutations.length) addFailure(failures, `${label}: fixture observed mutations ${JSON.stringify(audit.mutations)}`);
    if (audit.externalRequests.length) addFailure(failures, `${label}: fixture observed external requests ${JSON.stringify(audit.externalRequests)}`);
    if (imageErrors.length) addFailure(failures, `${label}: YouTube image responses failed ${JSON.stringify(imageErrors)}`);
    if (runtimeErrors.length) addFailure(failures, `${label}: runtime errors ${runtimeErrors.join(" | ")}`);
  } catch (error) {
    addFailure(failures, `${label}/runtime: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await context.close();
  }
  return { scenario: label, failures, phases, forbiddenRequests, runtimeErrors, imageErrors, requestAudit: audit };
}

async function runTouch(browser, route) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const fixture = createDiscoveryCardFixture();
  const audit = createDiscoveryCardAudit();
  await installDiscoveryCardFixtureRoutes(page, fixture, audit, baseUrl);
  const failures = [];
  const forbiddenRequests = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() !== "GET" || /\/api\/(?:asr|ai|processing|jobs|downloads?|episodes\/[^/]+\/(?:audio|process(?:\/|$)|generate(?:\/|$)))/i.test(url.pathname)) {
      forbiddenRequests.push({ method: request.method(), path: url.pathname });
    }
  });
  try {
    await page.goto(new URL(route.path, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await page.evaluate(() => document.addEventListener("click", (event) => event.preventDefault(), true));
    const locator = page.locator(route.selector).first();
    const initial = await readPageState(page, route);
    await locator.tap();
    await page.evaluate(() => document.activeElement?.blur());
    await page.waitForTimeout(400);
    const afterTap = await readPageState(page, route);
    if (!sameRect(initial.card, afterTap.card) || afterTap.card?.background !== "rgba(0, 0, 0, 0)") addFailure(failures, `touch-390/${route.name}: tap left a sticky card state`);
    if (route.family === "episode" && afterTap.chevron?.opacity !== "0") addFailure(failures, `touch-390/${route.name}: tap left a sticky Chevron`);
    if (afterTap.viewport.scrollWidth !== afterTap.viewport.clientWidth) addFailure(failures, `touch-390/${route.name}: horizontal overflow`);
    if (forbiddenRequests.length) addFailure(failures, `touch-390/${route.name}: forbidden requests ${JSON.stringify(forbiddenRequests)}`);
    if (audit.forbiddenRequests.length) addFailure(failures, `touch-390/${route.name}: fixture rejected requests ${JSON.stringify(audit.forbiddenRequests)}`);
    if (audit.mutations.length) addFailure(failures, `touch-390/${route.name}: fixture observed mutations ${JSON.stringify(audit.mutations)}`);
    if (audit.externalRequests.length) addFailure(failures, `touch-390/${route.name}: fixture observed external requests ${JSON.stringify(audit.externalRequests)}`);
    return { scenario: `touch-390/${route.name}`, failures, phases: { initial, afterTap }, forbiddenRequests, requestAudit: audit };
  } catch (error) {
    addFailure(failures, `touch-390/${route.name}/runtime: ${error instanceof Error ? error.message : String(error)}`);
    return { scenario: `touch-390/${route.name}`, failures, phases: {}, forbiddenRequests };
  } finally {
    await context.close();
  }
}

async function runReducedMotion(browser, route) {
  const context = await browser.newContext({ viewport: { width: 1024, height: 900 }, deviceScaleFactor: 1, reducedMotion: "reduce" });
  const page = await context.newPage();
  const fixture = createDiscoveryCardFixture();
  const audit = createDiscoveryCardAudit();
  await installDiscoveryCardFixtureRoutes(page, fixture, audit, baseUrl);
  const failures = [];
  try {
    await page.goto(new URL(route.path, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    const locator = page.locator(route.selector).first();
    await locator.hover();
    const hover = await readPageState(page, route);
    if (route.family === "episode") {
      if (hover.card?.transitionDuration !== "0s" || hover.chevron?.transitionDuration !== "0s") addFailure(failures, `reduced-motion/${route.name}: transition did not reduce to zero`);
      if (!closeEnough(colorAlpha(hover.card?.background || "transparent"), 0.8, 0.01) || hover.chevron?.opacity !== "1") addFailure(failures, `reduced-motion/${route.name}: final reveal state is missing`);
    } else if (hover.card?.background !== "rgba(0, 0, 0, 0)") {
      addFailure(failures, `reduced-motion/${route.name}: Podcast gained a hover surface`);
    }
    if (audit.forbiddenRequests.length) addFailure(failures, `reduced-motion/${route.name}: fixture rejected requests ${JSON.stringify(audit.forbiddenRequests)}`);
    if (audit.mutations.length) addFailure(failures, `reduced-motion/${route.name}: fixture observed mutations ${JSON.stringify(audit.mutations)}`);
    if (audit.externalRequests.length) addFailure(failures, `reduced-motion/${route.name}: fixture observed external requests ${JSON.stringify(audit.externalRequests)}`);
    return { scenario: `reduced-motion/${route.name}`, failures, phases: { hover }, requestAudit: audit };
  } catch (error) {
    addFailure(failures, `reduced-motion/${route.name}/runtime: ${error instanceof Error ? error.message : String(error)}`);
    return { scenario: `reduced-motion/${route.name}`, failures, phases: {} };
  } finally {
    await context.close();
  }
}

async function runReturnRestoration(browser, viewport, route) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    hasTouch: viewport.width <= 768,
    isMobile: viewport.width <= 390,
  });
  const page = await context.newPage();
  const fixture = createDiscoveryCardFixture();
  const audit = createDiscoveryCardAudit();
  await installDiscoveryCardFixtureRoutes(page, fixture, audit, baseUrl);
  const failures = [];
  const label = `return/${viewport.name}/${route.name}`;
  const returnPositionKey = `shengzhi-discovery-return-position-v1:${route.name}`;
  const forbiddenRequests = [];
  const runtimeErrors = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    const isNextDiagnostic = url.pathname.startsWith("/__nextjs_");
    if ((!isNextDiagnostic && request.method() !== "GET") || /\/api\/(?:asr|ai|processing|jobs|downloads?|episodes\/[^/]+\/(?:audio|process(?:\/|$)|generate(?:\/|$)))/i.test(url.pathname)) {
      forbiddenRequests.push({ method: request.method(), path: url.pathname });
    }
  });
  page.on("console", (message) => {
    if (message.type() === "error") runtimeErrors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => runtimeErrors.push(`page: ${error.message}`));
  try {
    await page.goto(new URL(route.path, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    const cards = page.locator(route.selector);
    const cardCount = await cards.count();
    if (cardCount < 31) addFailure(failures, `${label}: long fixture has only ${cardCount} cards`);
    const target = cards.nth(Math.min(30, Math.max(0, cardCount - 1)));
    await target.scrollIntoViewIfNeeded();
    await page.waitForTimeout(180);
    const before = await page.evaluate(() => ({
      scrollY,
      maxScrollY: document.documentElement.scrollHeight - innerHeight,
    }));
    if (before.scrollY <= 0 || before.maxScrollY < before.scrollY) {
      addFailure(failures, `${label}: target did not establish a valid nonzero position ${JSON.stringify(before)}`);
    }
    const href = await target.getAttribute("href");
    await target.click();
    await page.waitForURL((url) => url.pathname === href, { timeout: 15_000 });
    await page.locator(route.detailSelector).first().waitFor({ state: "visible", timeout: 15_000 });
    const saved = await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) || "null"), returnPositionKey);
    if (!saved || saved.source !== route.path || saved.destination !== href
      || Math.abs(saved.scrollY - before.scrollY) > 2) {
      addFailure(failures, `${label}: click snapshot is ${JSON.stringify(saved)}`);
    }

    await page.mouse.move(1, 1);
    await page.goBack({ waitUntil: "domcontentloaded" });
    await page.waitForURL((url) => url.pathname === route.path, { timeout: 15_000 });
    await cards.nth(Math.min(30, Math.max(0, cardCount - 1))).waitFor({ state: "visible", timeout: 15_000 });
    const timeline = [];
    let elapsed = 0;
    for (const nextElapsed of [100, 400, 800, 1200, 1600, 1900]) {
      await page.waitForTimeout(nextElapsed - elapsed);
      elapsed = nextElapsed;
      timeline.push(await page.evaluate(({ key, elapsed: sampleElapsed }) => ({
        elapsed: sampleElapsed,
        scrollY,
        snapshotPresent: Boolean(sessionStorage.getItem(key)),
      }), { key: returnPositionKey, elapsed: nextElapsed }));
    }
    const restored = timeline.at(-1);
    if (!restored || Math.abs(restored.scrollY - before.scrollY) > 2) {
      addFailure(failures, `${label}: scrollY ${before.scrollY} restored as ${restored?.scrollY}`);
    }
    if (restored?.snapshotPresent) addFailure(failures, `${label}: consumed snapshot is still present`);
    await page.evaluate(() => document.activeElement?.blur());
    const resting = await target.evaluate((element) => ({
      background: getComputedStyle(element).backgroundColor,
      chevronOpacity: element.querySelector(".discovery-card-chevron")
        ? getComputedStyle(element.querySelector(".discovery-card-chevron")).opacity
        : null,
    }));
    if (resting.background !== "rgba(0, 0, 0, 0)"
      || (route.family === "episode" && resting.chevronOpacity !== "0")
      || (route.family === "podcast" && resting.chevronOpacity !== null)) {
      addFailure(failures, `${label}: returned card retained an interaction state ${JSON.stringify(resting)}`);
    }
    await page.screenshot({ path: join(outputDir, `${viewport.name}-${route.name}-return-restored.png`), fullPage: false, animations: "disabled" });

    const isolationPath = route.name === "latest"
      ? "/dashboard/trending/episodes"
      : "/dashboard/trending/latest";
    await page.goto(new URL(isolationPath, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await page.goto(new URL(route.path, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    const directVisit = await page.evaluate((key) => ({
      scrollY,
      snapshotPresent: Boolean(sessionStorage.getItem(key)),
    }), returnPositionKey);
    if (directVisit.scrollY !== 0 || directVisit.snapshotPresent) {
      addFailure(failures, `${label}: direct revisit replayed stale state ${JSON.stringify(directVisit)}`);
    }
    if (forbiddenRequests.length) addFailure(failures, `${label}: forbidden requests ${JSON.stringify(forbiddenRequests)}`);
    if (audit.forbiddenRequests.length) addFailure(failures, `${label}: fixture rejected requests ${JSON.stringify(audit.forbiddenRequests)}`);
    if (audit.mutations.length) addFailure(failures, `${label}: fixture observed mutations ${JSON.stringify(audit.mutations)}`);
    if (audit.externalRequests.length) addFailure(failures, `${label}: fixture observed external requests ${JSON.stringify(audit.externalRequests)}`);
    if (runtimeErrors.length) addFailure(failures, `${label}: runtime errors ${runtimeErrors.join(" | ")}`);
    return { scenario: label, failures, phases: { before, saved, timeline, resting, directVisit }, forbiddenRequests, runtimeErrors, requestAudit: audit };
  } catch (error) {
    addFailure(failures, `${label}/runtime: ${error instanceof Error ? error.message : String(error)}`);
    return { scenario: label, failures, phases: {}, forbiddenRequests, runtimeErrors, requestAudit: audit };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.env.UI_LAB_BROWSER_CHANNEL || "chrome" });
const results = [];
try {
  for (const viewport of viewports) {
    for (const route of routes) results.push(await runFinePointer(browser, viewport, route));
  }
  for (const route of routes) results.push(await runTouch(browser, route));
  for (const route of routes) results.push(await runReducedMotion(browser, route));
  for (const viewport of viewports) {
    for (const route of returnRoutes) results.push(await runReturnRestoration(browser, viewport, route));
  }
} finally {
  await browser.close();
}

const failures = results.flatMap((result) => result.failures);
const report = {
  generatedAt: new Date().toISOString(),
  baseUrl,
  evidenceScope: "Local five-width safety and interaction regression; only the 1470px reference state was directly observed.",
  passed: failures.length === 0,
  scenarios: results.length,
  failures,
  results,
};
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);

if (failures.length) {
  console.error(`Discovery card continuity matrix failed with ${failures.length} issue(s).`);
  failures.forEach((failure) => console.error(`- ${failure}`));
  console.error(`Report: ${join(outputDir, "report.json")}`);
  process.exitCode = 1;
} else {
  console.log(`Discovery card continuity matrix passed ${results.length}/${results.length} scenarios.`);
  console.log(`Report: ${join(outputDir, "report.json")}`);
}
