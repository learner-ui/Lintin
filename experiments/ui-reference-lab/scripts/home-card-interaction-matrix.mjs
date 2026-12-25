#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import {
  createHomeRouteCssAudit,
  createHomeRouteCssFixture,
  installHomeRouteCssFixtureRoutes,
} from "./home-route-css-fixture.mjs";

const scriptDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const labRoot = resolve(scriptDir, "..");
const artifactRoot = join(labRoot, "artifacts");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const scenarioFilter = process.env.UI_LAB_SCENARIO || "all";
const viewportFilter = process.env.UI_LAB_VIEWPORT || "all";
const returnTargetFilter = process.env.UI_LAB_RETURN_TARGET || "all";
const outputDir = join(artifactRoot, `${new Date().toISOString().replace(/[:.]/g, "-")}-home-card-interaction-matrix`);

const viewports = [
  { name: "phone-320", width: 320, height: 720, headingWidth: 288, collection: [232, 152], podcast: [120, 172], popularPodcast: [120, 172], episode: [256, 88] },
  { name: "phone-390", width: 390, height: 844, headingWidth: 358, collection: [232, 152], podcast: [120, 172], popularPodcast: [120, 172], episode: [312, 88] },
  { name: "tablet-768", width: 768, height: 900, headingWidth: 720, collection: [264, 168], podcast: [136, 188], popularPodcast: [120, 172], episode: [576, 88] },
  { name: "desktop-1024", width: 1024, height: 900, headingWidth: 800, collection: [264, 168], podcast: [136, 188], popularPodcast: [136, 188], episode: [576, 88] },
  { name: "desktop-1440", width: 1440, height: 900, headingWidth: 1216, collection: [264, 168], podcast: [136, 188], popularPodcast: [136, 188], episode: [576, 88] },
];

const families = [
  { name: "collection", selector: ".podwise-home-collection-card", expected: (viewport) => viewport.collection, movement: -16, part: ".podwise-home-collection-count", partOpacity: ".podwise-home-collection-count svg" },
  { name: "my-podcast", selector: ".podwise-home-podcast-rail > a", expected: (viewport) => viewport.podcast, movement: 8, part: ".podwise-home-card-chevron" },
  { name: "updates", selector: ".podwise-home-update-rail > a", expected: (viewport) => viewport.episode, movement: 8, part: ".podwise-home-card-chevron" },
  { name: "for-you", selector: ".podwise-home-recommendation-rail > a", expected: (viewport) => viewport.episode, movement: 8, part: ".podwise-home-card-chevron" },
  { name: "popular-episode", selector: ".podwise-home-popular-episodes .podwise-home-popular-card", expected: (viewport) => viewport.episode, movement: 8, part: ".podwise-home-card-chevron" },
  { name: "popular-podcast", selector: ".podwise-home-popular-podcast-list > a", expected: (viewport) => viewport.popularPodcast, movement: 8, part: ".podwise-home-card-chevron" },
  { name: "latest", selector: ".podwise-home-latest .podwise-home-popular-card", expected: (viewport) => viewport.episode, movement: 8, part: ".podwise-home-card-chevron" },
];

function closeEnough(actual, expected, tolerance = 0.75) {
  return Math.abs(actual - expected) <= tolerance;
}

function addFailure(failures, message) {
  failures.push(message);
}

function checkFixtureAudit(failures, label, audit) {
  if (audit.mutations.length) addFailure(failures, `${label}: fixture observed mutations ${JSON.stringify(audit.mutations)}`);
  if (audit.externalRequests.length) addFailure(failures, `${label}: fixture observed external requests ${JSON.stringify(audit.externalRequests)}`);
  if (audit.forbiddenRequests.length) addFailure(failures, `${label}: fixture rejected requests ${JSON.stringify(audit.forbiddenRequests)}`);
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

async function readYouTubeCards(page, scope) {
  const marks = page.locator(`${scope} .content-source-mark.is-youtube`);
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
  await page.evaluate((selector) => {
    document.querySelectorAll(`${selector} *`).forEach((element) => {
      if (element.scrollWidth > element.clientWidth) element.scrollLeft = 0;
    });
  }, scope);
  return page.evaluate((selector) => Array.from(document.querySelectorAll(`${selector} .content-source-mark.is-youtube`)).map((mark) => {
    const card = mark.closest("a");
    const rect = mark.getBoundingClientRect();
    return {
      width: Number(rect.width.toFixed(2)),
      height: Number(rect.height.toFixed(2)),
      fill: getComputedStyle(mark.querySelector("svg path")).fill,
      image: card?.querySelector("img")?.getAttribute("src") || "",
      currentSrc: card?.querySelector("img")?.currentSrc || "",
      complete: card?.querySelector("img")?.complete ?? false,
      naturalWidth: card?.querySelector("img")?.naturalWidth ?? 0,
      naturalHeight: card?.querySelector("img")?.naturalHeight ?? 0,
    };
  }), scope);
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

async function readState(locator, partSelector, partOpacitySelector = partSelector) {
  return locator.evaluate((element, selectors) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const part = selectors.part ? element.querySelector(selectors.part) : null;
    const partRect = part?.getBoundingClientRect();
    const partStyle = part ? getComputedStyle(part) : null;
    const opacityPart = selectors.opacity ? element.querySelector(selectors.opacity) : part;
    return {
      rect: {
        documentX: Number((rect.x + scrollX).toFixed(2)),
        documentY: Number((rect.y + scrollY).toFixed(2)),
        width: Number(rect.width.toFixed(2)),
        height: Number(rect.height.toFixed(2)),
      },
      background: style.backgroundColor,
      opacity: style.opacity,
      outlineStyle: style.outlineStyle,
      transition: {
        property: style.transitionProperty,
        duration: style.transitionDuration,
        easing: style.transitionTimingFunction,
      },
      part: partRect && partStyle ? {
        documentX: Number((partRect.x + scrollX).toFixed(2)),
        documentY: Number((partRect.y + scrollY).toFixed(2)),
        opacity: getComputedStyle(opacityPart || part).opacity,
        transform: partStyle.transform,
        transitionDuration: partStyle.transitionDuration,
      } : null,
    };
  }, { part: partSelector, opacity: partOpacitySelector });
}

function checkSettledState(failures, label, initial, state, expectedMovement) {
  if (!sameRect(initial.rect, state.rect)) addFailure(failures, `${label}: border-box moved between states`);
  if (!closeEnough(colorAlpha(state.background), 0.8, 0.01)) addFailure(failures, `${label}: settled surface is ${state.background}`);
  if (state.opacity !== "1") addFailure(failures, `${label}: card opacity changed to ${state.opacity}`);
  if (initial.part && state.part) {
    const movement = Number((state.part.documentX - initial.part.documentX).toFixed(2));
    if (!closeEnough(movement, expectedMovement)) addFailure(failures, `${label}: affordance moved ${movement}px, expected ${expectedMovement}px`);
    if (Number(state.part.opacity) < 0.99) addFailure(failures, `${label}: affordance opacity is ${state.part.opacity}`);
  }
}

function isSettledState(initial, state, expectedMovement) {
  if (!sameRect(initial.rect, state.rect) || !closeEnough(colorAlpha(state.background), 0.8, 0.01)) return false;
  if (state.opacity !== "1") return false;
  if (!initial.part || !state.part) return true;
  const movement = Number((state.part.documentX - initial.part.documentX).toFixed(2));
  return closeEnough(movement, expectedMovement) && Number(state.part.opacity) >= 0.99;
}

async function waitForSettledState(locator, initial, partSelector, partOpacitySelector, expectedMovement) {
  const deadline = Date.now() + 600;
  let state = await readState(locator, partSelector, partOpacitySelector);
  while (!isSettledState(initial, state, expectedMovement) && Date.now() < deadline) {
    await locator.page().waitForTimeout(40);
    state = await readState(locator, partSelector, partOpacitySelector);
  }
  return state;
}

async function hoverAndWaitForSettledState(locator, initial, partSelector, partOpacitySelector, expectedMovement) {
  let state;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await locator.hover();
    state = await waitForSettledState(locator, initial, partSelector, partOpacitySelector, expectedMovement);
    if (isSettledState(initial, state, expectedMovement)) return state;
    await locator.page().mouse.move(1, 1);
  }
  return state;
}

async function waitForRestingState(locator, partSelector, partOpacitySelector) {
  const deadline = Date.now() + 600;
  let state = await readState(locator, partSelector, partOpacitySelector);
  while ((colorAlpha(state.background) > 0.01 || Number(state.part?.opacity || 0) > 0.01) && Date.now() < deadline) {
    await locator.page().waitForTimeout(40);
    state = await readState(locator, partSelector, partOpacitySelector);
  }
  return state;
}

async function runFinePointer(browser, viewport) {
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1, hasTouch: false, isMobile: false });
  const page = await context.newPage();
  const failures = [];
  const phases = {};
  const fixture = createHomeRouteCssFixture();
  const fixtureAudit = createHomeRouteCssAudit();
  const forbiddenRequests = [];
  const runtimeErrors = [];
  const imageErrors = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    const isNextDiagnostic = url.pathname.startsWith("/__nextjs_");
    if ((!isNextDiagnostic && request.method() !== "GET") || /\/api\/(?:asr|ai|jobs|downloads?|episodes\/[^/]+\/(?:audio|process|generate)(?:\/|$))/i.test(url.pathname)) {
      forbiddenRequests.push({ method: request.method(), path: url.pathname });
    }
  });
  page.on("console", (message) => {
    if (message.type() === "error") runtimeErrors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => runtimeErrors.push(`page: ${error.message}`));
  page.on("response", (response) => {
    if (response.request().resourceType() === "image" && response.status() >= 400) {
      imageErrors.push({ status: response.status(), url: response.url() });
    }
  });
  try {
    await installHomeRouteCssFixtureRoutes(page, fixture, fixtureAudit, baseUrl);
    await page.goto(new URL("/dashboard/home", baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-home.png`), fullPage: false, animations: "disabled" });
    const viewportState = await page.evaluate(() => ({ clientWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth }));
    if (viewportState.clientWidth !== viewport.width) addFailure(failures, `${viewport.name}: clientWidth is ${viewportState.clientWidth}`);
    if (viewportState.scrollWidth !== viewportState.clientWidth) addFailure(failures, `${viewport.name}: horizontal overflow ${viewportState.scrollWidth - viewportState.clientWidth}px`);
    const youtubeCards = await readYouTubeCards(page, ".podwise-home-popular-episodes");
    if (!youtubeCards.length) addFailure(failures, `${viewport.name}/youtube: Popular Episodes has no YouTube source`);
    if (youtubeCards.some((card) => card.width !== 15 || card.height !== 15 || card.fill !== "rgb(255, 0, 51)"
      || !card.image.includes("/hqdefault.jpg") || !card.currentSrc.includes("ytimg.com")
      || !card.complete || card.naturalWidth <= 0 || card.naturalHeight <= 0)) {
      addFailure(failures, `${viewport.name}/youtube: thumbnail or red source mark drifted ${JSON.stringify(youtubeCards)}`);
    }
    phases.youtubeCards = youtubeCards;

    const heading = page.locator(".podwise-home-section > header a").first();
    const headingInitial = await readState(heading, ":scope > svg:last-child");
    if (!closeEnough(headingInitial.rect.width, viewport.headingWidth)) addFailure(failures, `${viewport.name}/heading: width ${headingInitial.rect.width}px, expected ${viewport.headingWidth}px`);
    await heading.hover();
    await page.waitForTimeout(240);
    const headingHover = await readState(heading, ":scope > svg:last-child");
    if (!sameRect(headingInitial.rect, headingHover.rect)) addFailure(failures, `${viewport.name}/heading: link rect moved on hover`);
    if (!closeEnough(headingHover.part.documentX - headingInitial.part.documentX, 4)) addFailure(failures, `${viewport.name}/heading: Chevron did not move 4px`);
    phases.heading = { initial: headingInitial, hover: headingHover };

    for (const family of families) {
      const locator = page.locator(family.selector).first();
      if (!await locator.count()) {
        addFailure(failures, `${viewport.name}/${family.name}: card is missing`);
        continue;
      }
      const initial = await readState(locator, family.part, family.partOpacity);
      const [expectedWidth, expectedHeight] = family.expected(viewport);
      if (!closeEnough(initial.rect.width, expectedWidth) || !closeEnough(initial.rect.height, expectedHeight)) {
        addFailure(failures, `${viewport.name}/${family.name}: ${initial.rect.width}×${initial.rect.height}, expected ${expectedWidth}×${expectedHeight}`);
      }
      if (initial.background !== "rgba(0, 0, 0, 0)") addFailure(failures, `${viewport.name}/${family.name}: default surface is ${initial.background}`);
      if (initial.transition.property !== "background-color" || initial.transition.duration !== "0.15s") {
        addFailure(failures, `${viewport.name}/${family.name}: transition is ${initial.transition.property} ${initial.transition.duration}`);
      }
      if (initial.part?.opacity !== "0") addFailure(failures, `${viewport.name}/${family.name}: default affordance opacity is ${initial.part?.opacity}`);

      const hover = await hoverAndWaitForSettledState(locator, initial, family.part, family.partOpacity, family.movement);
      checkSettledState(failures, `${viewport.name}/${family.name}/hover`, initial, hover, family.movement);

      // Re-resolve the hit point immediately before pointer-down because late external
      // image decoding can shift a narrow horizontal rail after the hover sample.
      await locator.hover();
      await page.mouse.down();
      const down = await waitForSettledState(locator, initial, family.part, family.partOpacity, family.movement);
      checkSettledState(failures, `${viewport.name}/${family.name}/down`, initial, down, family.movement);
      await page.mouse.move(1, 1);
      await page.mouse.up();
      const leave = await waitForRestingState(locator, family.part, family.partOpacity);
      if (!sameRect(initial.rect, leave.rect)) addFailure(failures, `${viewport.name}/${family.name}/leave: border-box moved`);
      if (colorAlpha(leave.background) > 0.01 || Number(leave.part?.opacity || 0) > 0.01) addFailure(failures, `${viewport.name}/${family.name}/leave: state did not reverse`);

      await locator.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      const focus = await waitForSettledState(locator, initial, family.part, family.partOpacity, family.movement);
      if (!await locator.evaluate((element) => document.activeElement === element)) addFailure(failures, `${viewport.name}/${family.name}/focus: Tab did not return focus to the card`);
      checkSettledState(failures, `${viewport.name}/${family.name}/focus`, initial, focus, family.movement);
      if (focus.outlineStyle === "none") addFailure(failures, `${viewport.name}/${family.name}/focus: focus ring is missing`);
      await page.evaluate(() => document.activeElement?.blur());
      phases[family.name] = { initial, hover, down, leave, focus };
    }

    const customizeTrigger = page.locator(".podwise-home-customize-trigger");
    await customizeTrigger.scrollIntoViewIfNeeded();
    await customizeTrigger.click();
    const customizeDrawer = page.locator(".podwise-home-customize-drawer");
    await customizeDrawer.waitFor({ state: "visible", timeout: 5_000 });
    await page.waitForFunction(() => {
      const drawer = document.querySelector(".podwise-home-customize-drawer");
      return drawer && getComputedStyle(drawer).transform === "none";
    }, undefined, { timeout: 2_000 });
    const customizeOpen = await page.evaluate(() => {
      const trigger = document.querySelector(".podwise-home-customize-trigger");
      const drawer = document.querySelector(".podwise-home-customize-drawer");
      const rect = drawer?.getBoundingClientRect();
      return {
        expanded: trigger?.getAttribute("aria-expanded"),
        width: Number((rect?.width || 0).toFixed(2)),
        height: Number((rect?.height || 0).toFixed(2)),
        right: Number((rect?.right || 0).toFixed(2)),
        activeClass: document.activeElement?.className || document.activeElement?.tagName || "",
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    if (customizeOpen.expanded !== "true") addFailure(failures, `${viewport.name}/customize: trigger is not expanded`);
    if (!closeEnough(customizeOpen.width, Math.min(384, viewport.width * 0.8))) {
      addFailure(failures, `${viewport.name}/customize: drawer width ${customizeOpen.width}px`);
    }
    if (!closeEnough(customizeOpen.height, viewport.height) || !closeEnough(customizeOpen.right, viewport.width)) {
      addFailure(failures, `${viewport.name}/customize: drawer rect ${JSON.stringify(customizeOpen)}`);
    }
    if (!String(customizeOpen.activeClass).includes("podwise-home-customize-close")) {
      addFailure(failures, `${viewport.name}/customize: close button did not receive focus`);
    }
    if (customizeOpen.overflow) addFailure(failures, `${viewport.name}/customize: horizontal overflow ${customizeOpen.overflow}px`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-customize.png`), fullPage: false, animations: "disabled" });
    await page.keyboard.press("Escape");
    await customizeDrawer.waitFor({ state: "detached", timeout: 5_000 });
    const customizeClosed = await page.evaluate(() => ({
      expanded: document.querySelector(".podwise-home-customize-trigger")?.getAttribute("aria-expanded"),
      focus: document.activeElement?.className || document.activeElement?.tagName || "",
    }));
    if (customizeClosed.expanded !== "false") addFailure(failures, `${viewport.name}/customize: Escape did not close the drawer`);
    phases.customize = { open: customizeOpen, closed: customizeClosed };

    if (viewport.name === "desktop-1440") {
      await page.screenshot({ path: join(outputDir, "desktop-1440-youtube-popular.png"), fullPage: false });
      const collection = page.locator(".podwise-home-collection-card").first();
      const href = await collection.getAttribute("href");
      await collection.click();
      await page.waitForURL((url) => url.pathname === href, { timeout: 15_000 });
      phases.open = { href, opened: page.url() };
      await page.goBack({ waitUntil: "domcontentloaded" });
      await settle(page);
      await page.locator(".podwise-home-collection-card").first().waitFor({ state: "visible", timeout: 15_000 }).catch(() => {});
      if (!page.url().endsWith("/dashboard/home")) addFailure(failures, `${viewport.name}/open: Back did not restore Home`);
      if (!await page.locator(".podwise-home-collection-card").count()) addFailure(failures, `${viewport.name}/open: cards did not restore after Back`);
    }
    checkFixtureAudit(failures, viewport.name, fixtureAudit);
    if (forbiddenRequests.length) addFailure(failures, `${viewport.name}: forbidden requests ${JSON.stringify(forbiddenRequests)}`);
    if (imageErrors.length) addFailure(failures, `${viewport.name}: image responses failed ${JSON.stringify(imageErrors)}`);
    if (runtimeErrors.length) addFailure(failures, `${viewport.name}: runtime errors ${runtimeErrors.join(" | ")}`);
  } catch (error) {
    addFailure(failures, `${viewport.name}/runtime: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await context.close();
  }
  return { scenario: viewport.name, failures, phases, forbiddenRequests, runtimeErrors, imageErrors };
}

async function runTouch(browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const failures = [];
  const fixture = createHomeRouteCssFixture();
  const fixtureAudit = createHomeRouteCssAudit();
  try {
    await installHomeRouteCssFixtureRoutes(page, fixture, fixtureAudit, baseUrl);
    await page.goto(new URL("/dashboard/home", baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await page.evaluate(() => document.addEventListener("click", (event) => event.preventDefault(), true));
    const card = page.locator(".podwise-home-popular-card").first();
    const initial = await readState(card, ".podwise-home-card-chevron");
    await card.tap();
    await page.evaluate(() => document.activeElement?.blur());
    await page.waitForTimeout(400);
    const afterTap = await readState(card, ".podwise-home-card-chevron");
    if (afterTap.background !== "rgba(0, 0, 0, 0)" || afterTap.part?.opacity !== "0") addFailure(failures, "touch-390: tap left a sticky hover state");
    if (!sameRect(initial.rect, afterTap.rect)) addFailure(failures, "touch-390: tap moved the card border-box");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (overflow) addFailure(failures, `touch-390: horizontal overflow ${overflow}px`);
    checkFixtureAudit(failures, "touch-390", fixtureAudit);
    return { scenario: "touch-390", failures, phases: { initial, afterTap } };
  } catch (error) {
    addFailure(failures, `touch-390/runtime: ${error instanceof Error ? error.message : String(error)}`);
    return { scenario: "touch-390", failures, phases: {} };
  } finally {
    await context.close();
  }
}

async function runReducedMotion(browser) {
  const context = await browser.newContext({ viewport: { width: 1024, height: 900 }, deviceScaleFactor: 1, reducedMotion: "reduce" });
  const page = await context.newPage();
  const failures = [];
  const fixture = createHomeRouteCssFixture();
  const fixtureAudit = createHomeRouteCssAudit();
  try {
    await installHomeRouteCssFixtureRoutes(page, fixture, fixtureAudit, baseUrl);
    await page.goto(new URL("/dashboard/home", baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    const card = page.locator(".podwise-home-popular-card").first();
    await card.hover();
    const hover = await readState(card, ".podwise-home-card-chevron");
    if (hover.transition.duration !== "0s" || hover.part?.transitionDuration !== "0s") addFailure(failures, `reduced-motion: durations are ${hover.transition.duration}/${hover.part?.transitionDuration}`);
    if (!closeEnough(colorAlpha(hover.background), 0.8, 0.01) || Number(hover.part?.opacity || 0) < 0.99) addFailure(failures, "reduced-motion: settled hover state is missing");
    checkFixtureAudit(failures, "reduced-motion-1024", fixtureAudit);
    return { scenario: "reduced-motion-1024", failures, phases: { hover } };
  } catch (error) {
    addFailure(failures, `reduced-motion/runtime: ${error instanceof Error ? error.message : String(error)}`);
    return { scenario: "reduced-motion-1024", failures, phases: {} };
  } finally {
    await context.close();
  }
}

async function runReturnRestoration(browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const failures = [];
  const phases = [];
  const fixture = createHomeRouteCssFixture();
  const fixtureAudit = createHomeRouteCssAudit();
  const targets = [
    { name: "podcast-detail", selector: ".podwise-home-podcast-rail > a" },
    { name: "episode-detail", selector: ".podwise-home-popular-episodes .podwise-home-popular-card" },
    { name: "library-index", selector: ".podwise-home-updates > header a" },
    { name: "popular-episodes-index", selector: ".podwise-home-popular-episodes > header a" },
  ];
  const forbiddenRequests = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() !== "GET" || /\/api\/(?:asr|ai|jobs|downloads?|episodes\/[^/]+\/(?:audio|process|generate)(?:\/|$))/i.test(url.pathname)) {
      forbiddenRequests.push({ method: request.method(), path: url.pathname });
    }
  });
  try {
    await installHomeRouteCssFixtureRoutes(page, fixture, fixtureAudit, baseUrl);
    for (const target of targets.filter((item) => returnTargetFilter === "all" || item.name === returnTargetFilter)) {
      await page.goto(new URL("/dashboard/home", baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
      await settle(page);
      const locator = page.locator(target.selector).first();
      if (!await locator.count()) {
        addFailure(failures, `return/${target.name}: target is missing`);
        continue;
      }
      await page.evaluate(() => {
        const rails = Array.from(document.querySelectorAll("[data-home-rail-key]"));
        rails.forEach((rail, index) => {
          rail.scrollLeft = Math.min(rail.scrollWidth - rail.clientWidth, 46 + index * 11);
        });
        window.scrollTo({ top: Math.min(document.documentElement.scrollHeight - innerHeight, 960), behavior: "instant" });
      });
      await locator.scrollIntoViewIfNeeded();
      const before = await page.evaluate(() => {
        const rails = Array.from(document.querySelectorAll("[data-home-rail-key]"));
        return {
          scrollY: window.scrollY,
          rails: Object.fromEntries(rails.map((rail) => [rail.getAttribute("data-home-rail-key"), rail.scrollLeft])),
        };
      });
      const href = await locator.getAttribute("href");
      await locator.click();
      await page.waitForURL((url) => url.pathname !== "/dashboard/home", { timeout: 15_000 });
      const opened = page.url();
      const saved = await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) || "null"), "shengzhi-home-return-position-v2");
      if (!saved || Math.abs(saved.scrollY - before.scrollY) > 2) addFailure(failures, `return/${target.name}: click snapshot is ${JSON.stringify(saved)}`);
      await page.goBack({ waitUntil: "domcontentloaded" });
      await page.waitForURL((url) => url.pathname === "/dashboard/home", { timeout: 15_000 });
      const timeline = [];
      let elapsed = 0;
      for (const nextElapsed of [100, 400, 800, 1200, 1600, 2000, 2400]) {
        await page.waitForTimeout(nextElapsed - elapsed);
        elapsed = nextElapsed;
        timeline.push(await page.evaluate(({ key, elapsed: sampleElapsed }) => ({
          elapsed: sampleElapsed,
          scrollY: window.scrollY,
          snapshotPresent: Boolean(sessionStorage.getItem(key)),
        }), { key: "shengzhi-home-return-position-v2", elapsed: nextElapsed }));
      }
      const after = await page.evaluate(() => ({
        scrollY: window.scrollY,
        rails: Object.fromEntries(Array.from(document.querySelectorAll("[data-home-rail-key]")).map((rail) => [rail.getAttribute("data-home-rail-key"), rail.scrollLeft])),
      }));
      const expected = saved || before;
      if (Math.abs(after.scrollY - expected.scrollY) > 2) addFailure(failures, `return/${target.name}: scrollY ${expected.scrollY} -> ${after.scrollY}`);
      for (const [key, value] of Object.entries(expected.rails)) {
        if (Math.abs((after.rails[key] || 0) - value) > 2) addFailure(failures, `return/${target.name}: ${key} ${value} -> ${after.rails[key] || 0}`);
      }
      const stableSaved = saved ? {
        scrollY: saved.scrollY,
        rails: saved.rails,
        destination: saved.destination,
      } : null;
      phases.push({ name: target.name, href, opened, before, saved: stableSaved, after, timeline });
    }
    await page.screenshot({ path: join(outputDir, "phone-390-return-restored.png"), fullPage: false });
    checkFixtureAudit(failures, "return-restoration-390", fixtureAudit);
    if (forbiddenRequests.length) addFailure(failures, `return: forbidden requests ${JSON.stringify(forbiddenRequests)}`);
  } catch (error) {
    addFailure(failures, `return/runtime: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await context.close();
  }
  return { scenario: "return-restoration-390", failures, phases, forbiddenRequests };
}

mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.env.UI_LAB_BROWSER_CHANNEL || "chrome" });
const results = [];
try {
  if (scenarioFilter === "all" || scenarioFilter === "fine") {
    for (const viewport of viewports.filter((item) => viewportFilter === "all" || item.name === viewportFilter)) {
      results.push(await runFinePointer(browser, viewport));
    }
  }
  if (scenarioFilter === "all") {
    results.push(await runTouch(browser));
    results.push(await runReducedMotion(browser));
  }
  if (scenarioFilter === "all" || scenarioFilter === "return") results.push(await runReturnRestoration(browser));
} finally {
  await browser.close();
}

const failures = results.flatMap((result) => result.failures);
const report = { generatedAt: new Date().toISOString(), baseUrl, passed: failures.length === 0, scenarios: results.length, failures, results };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);

if (failures.length) {
  console.error(`Home card interaction matrix failed with ${failures.length} issue(s).`);
  failures.forEach((failure) => console.error(`- ${failure}`));
  console.error(`Report: ${join(outputDir, "report.json")}`);
  process.exitCode = 1;
} else {
  console.log(`Home card interaction matrix passed ${results.length}/${results.length} scenarios.`);
  console.log(`Report: ${join(outputDir, "report.json")}`);
}
