#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import {
  createPersonalListDetailAudit,
  createPersonalListDetailFixture,
  installPersonalListDetailFixtureRoutes,
} from "./personal-list-detail-fixture.mjs";

const scriptDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const labRoot = resolve(scriptDir, "..");
const artifactRoot = join(labRoot, "artifacts");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const outputDir = join(artifactRoot, `${new Date().toISOString().replace(/[:.]/g, "-")}-personal-list-detail-matrix`);

const viewports = [
  { name: "phone-320", width: 320, height: 720, touch: true },
  { name: "phone-390", width: 390, height: 844, touch: true },
  { name: "tablet-768", width: 768, height: 900, touch: true },
  { name: "desktop-1024", width: 1024, height: 900, touch: false },
  { name: "desktop-1440", width: 1440, height: 900, touch: false },
  { name: "desktop-1440-reduced", width: 1440, height: 900, touch: false, reducedMotion: true },
];

function fail(failures, condition, message) {
  if (!condition) failures.push(message);
}

function closeEnough(actual, expected, tolerance = 1) {
  return Math.abs(actual - expected) <= tolerance;
}

async function settle(page) {
  await page.locator(".collection-detail-page").waitFor({ state: "visible" });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(Array.from(document.images, (image) => image.complete
      ? Promise.resolve()
      : new Promise((resolveImage) => {
        image.addEventListener("load", resolveImage, { once: true });
        image.addEventListener("error", resolveImage, { once: true });
      })));
    await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
  });
}

async function pageState(page) {
  return page.evaluate(() => {
    const roundedRect = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return Object.fromEntries(["x", "y", "width", "height", "top", "right", "bottom", "left"]
        .map((key) => [key, Math.round(rect[key] * 1000) / 1000]));
    };
    const style = (selector, properties) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const computed = getComputedStyle(element);
      return Object.fromEntries(properties.map((property) => [property, computed.getPropertyValue(property)]));
    };
    return {
      frame: {
        innerWidth,
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        visualWidth: visualViewport?.width ?? innerWidth,
        visualOffsetLeft: visualViewport?.offsetLeft ?? 0,
      },
      title: document.querySelector(".collection-detail-title h1")?.textContent?.trim() ?? "",
      episodeTitles: Array.from(document.querySelectorAll(".collection-episode-list .library-episode-row h3"), (element) => element.textContent?.trim() ?? ""),
      podcastTitles: Array.from(document.querySelectorAll(".collection-podcast-list h3"), (element) => element.textContent?.trim() ?? ""),
      topbarBackCount: document.querySelectorAll(".topbar-back").length,
      legacyBackCount: document.querySelectorAll(".collection-detail-back").length,
      rects: {
        page: roundedRect(".collection-detail-page"),
        header: roundedRect(".collection-detail-header"),
        title: roundedRect(".collection-detail-title"),
        actions: roundedRect(".collection-detail-actions"),
        search: roundedRect(".collection-detail-search"),
        podcastRow: roundedRect(".collection-podcast-list .library-podcast-row"),
        episodeRow: roundedRect(".collection-episode-list .library-episode-row"),
        cover: roundedRect(".collection-episode-list .library-episode-row img"),
        episodeMore: roundedRect(".collection-episode-list .library-row-more"),
      },
      styles: {
        page: style(".collection-detail-page", ["width", "padding-top"]),
        search: style(".collection-detail-search", ["width", "height", "grid-template-columns", "gap"]),
        episodeRow: style(".collection-episode-list .library-episode-row", ["min-height", "grid-template-columns", "border-radius", "padding"]),
        cover: style(".collection-episode-list .library-episode-row img", ["width", "height", "border-radius"]),
        episodeMore: style(".collection-episode-list .library-row-more", ["width", "height", "position"]),
      },
      images: Array.from(document.images, (image) => ({
        src: image.currentSrc || image.src,
        complete: image.complete,
        naturalWidth: image.naturalWidth,
        naturalHeight: image.naturalHeight,
      })),
    };
  });
}

async function verifyDetailGeometry(page, viewport, failures) {
  const geometry = await page.evaluate(() => {
    const frame = document.querySelector(".page-frame").getBoundingClientRect();
    const header = document.querySelector(".collection-detail-header").getBoundingClientRect();
    const title = document.querySelector(".collection-detail-title").getBoundingClientRect();
    const row = document.querySelector(".library-episode-row, .library-podcast-row");
    const rect = row?.getBoundingClientRect();
    return { frame: { x: frame.x, right: frame.right }, header: { x: header.x, right: header.right }, title: { x: title.x, y: title.y }, row: rect ? { x: rect.x, right: rect.right, border: getComputedStyle(row).borderTopWidth } : null };
  });
  fail(failures, closeEnough(geometry.header.x, geometry.frame.x) && closeEnough(geometry.header.right, geometry.frame.right), "Header divider does not span the content column");
  fail(failures, closeEnough(geometry.title.x - geometry.frame.x, viewport.width < 640 ? 16 : 24), "Header horizontal inset differs from reference");
  fail(failures, closeEnough(geometry.title.y, viewport.width < 640 ? 50 : 66), "Header vertical rhythm differs from reference");
  if (geometry.row) {
    fail(failures, geometry.row.border === (viewport.width < 640 ? "0px" : "1px"), "Row border breakpoint differs from reference");
    fail(failures, closeEnough(geometry.row.x - geometry.frame.x, viewport.width < 640 ? 0 : 24), "Row does not use the correct full-bleed boundary");
  }
}

async function verifyMemberFeedback(page, viewport, failures) {
  if (viewport.touch) return;
  const row = page.locator(".library-episode-row, .library-podcast-row, .episode-clip-card").first();
  const read = () => row.evaluate(element => {
    const r = element.getBoundingClientRect(), s = getComputedStyle(element);
    return { x: r.x, y: r.y, width: r.width, height: r.height, background: s.backgroundColor, duration: s.transitionDuration };
  });
  await page.mouse.move(0, 0);
  await page.waitForTimeout(180);
  const before = await read();
  await row.hover();
  await page.waitForTimeout(180);
  const hover = await read();
  for (const key of ["x", "y", "width", "height"]) fail(failures, closeEnough(before[key], hover[key]), "Hover moved a member row");
  fail(failures, before.background !== hover.background, "Member hover has no surface feedback");
  if (!viewport.reducedMotion) fail(failures, hover.duration.split(", ").every(value => value === "0.15s"), "Member hover timing differs from reference");
  await page.mouse.move(0, 0);
  await page.waitForTimeout(180);
  fail(failures, (await read()).background === before.background, "Member hover did not clear on pointer leave");
}

async function overlayState(page, selector) {
  return page.locator(selector).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const computed = getComputedStyle(element);
    return {
      rect: Object.fromEntries(["x", "y", "width", "height"].map((key) => [key, Math.round(rect[key] * 1000) / 1000])),
      position: computed.position,
      display: computed.display,
      borderRadius: computed.borderRadius,
      zIndex: computed.zIndex,
    };
  });
}

async function runScenario(browser, viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    hasTouch: viewport.touch,
    isMobile: viewport.touch,
    reducedMotion: viewport.reducedMotion ? "reduce" : "no-preference",
  });
  const page = await context.newPage();
  const fixture = createPersonalListDetailFixture();
  const audit = createPersonalListDetailAudit();
  const failures = [];
  await installPersonalListDetailFixtureRoutes(page, fixture, audit, baseUrl);

  try {
    await page.goto(`${baseUrl}/dashboard/lists/${fixture.collection.id}`);
    await settle(page);
    const initial = await pageState(page);
    await verifyDetailGeometry(page, viewport, failures);
    await verifyMemberFeedback(page, viewport, failures);

    fail(failures, initial.title === fixture.collection.name, `${viewport.name}: List title is missing`);
    fail(failures, initial.episodeTitles.length === 2, `${viewport.name}: episode membership is incomplete`);
    fail(failures, initial.podcastTitles.length === 0, `${viewport.name}: podcast leaked into episode view`);
    fail(failures, initial.topbarBackCount === 1 && initial.legacyBackCount === 0, `${viewport.name}: Back ownership regressed`);
    fail(failures, initial.frame.scrollWidth === initial.frame.clientWidth, `${viewport.name}: document overflows horizontally`);
    fail(failures, closeEnough(initial.frame.visualWidth, initial.frame.clientWidth), `${viewport.name}: visual viewport diverges from the layout viewport`);
    fail(failures, initial.rects.search?.height === 40, `${viewport.name}: search row is not 40px high`);
    fail(failures, initial.rects.search && initial.rects.page && initial.rects.search.width <= initial.rects.page.width + 1, `${viewport.name}: search row exceeds its page owner`);
    fail(failures, initial.rects.episodeRow?.height >= (viewport.width < 640 ? 132 : 150), `${viewport.name}: episode row is too short`);
    fail(failures, closeEnough(initial.rects.cover?.width ?? 0, viewport.width < 640 ? 48 : 64), `${viewport.name}: episode cover size is wrong`);
    fail(failures, closeEnough(initial.rects.episodeMore?.width ?? 0, viewport.width < 640 ? 44 : 56), `${viewport.name}: episode More target width is wrong`);
    fail(failures, initial.images.length >= 3 && initial.images.every((image) => image.complete && image.naturalWidth > 0), `${viewport.name}: fixture images did not decode`);

    await page.screenshot({ path: join(outputDir, `${viewport.name}-page.png`), fullPage: false });

    const search = page.locator(".collection-detail-search input");
    await search.fill("Second episode");
    fail(failures, await page.locator(".collection-episode-list .library-episode-row").count() === 2, `${viewport.name}: draft search filtered before submit`);
    await search.press("Enter");
    fail(failures, await page.locator(".collection-episode-list .library-episode-row").count() === 1, `${viewport.name}: submitted search did not filter`);
    await search.fill("");
    await search.press("Enter");
    fail(failures, await page.locator(".collection-episode-list .library-episode-row").count() === 2, `${viewport.name}: clearing submitted search did not restore rows`);

    fail(failures, await page.locator(".episode-clip-card").count() === 0, "Clip leaked into episode view");

    const listMore = page.getByRole("button", { name: /更多列表操作|More list actions/ });
    await listMore.click();
    const menu = page.locator("[role=menu]");
    await menu.waitFor({ state: "visible" });
    const menuState = await overlayState(page, "[role=menu]");
    fail(failures, await menu.getByRole("menuitem").count() === 4, `${viewport.name}: List menu actions changed`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-menu.png`), fullPage: false });
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    fail(failures, await listMore.evaluate((element) => document.activeElement === element), `${viewport.name}: List menu close lost trigger focus`);

    const episodeMore = page.locator(".collection-episode-list .library-row-more").first();
    await episodeMore.click();
    const dialog = page.getByRole("dialog", { name: /节目控制|Episode Control Dialog/ });
    await dialog.waitFor({ state: "visible" });
    await page.waitForFunction(() => document.activeElement?.hasAttribute("data-control-action"));
    fail(failures, await dialog.getByRole("button", { name: /移出列表|Remove from List/, exact: true }).count() === 1, "List removal scope missing");
    fail(failures, await dialog.getByRole("button", { name: /移出资料库|Remove from Library/ }).count() === 0, "Library deletion leaked into list");
    await dialog.evaluate(async element => { await Promise.all(element.getAnimations({subtree:true}).map(animation => animation.finished.catch(() => {}))); });
    const dialogState = await overlayState(page, ".library-episode-control-dialog");
    const backdrop = await page.locator(".library-episode-control-layer").evaluate(element => { const s=getComputedStyle(element); return {background:s.backgroundColor,filter:s.backdropFilter}; });
    fail(failures, backdrop.filter === "blur(4px)", "List modal backdrop blur differs from reference");
    fail(failures, /(?:0[.]8|80%)/.test(backdrop.background), "List modal backdrop opacity differs from reference");
    fail(failures, closeEnough(dialogState.rect.width, viewport.width < 1024 ? Math.min(576, viewport.width) : 512), "List control width differs from reference");
    fail(failures, closeEnough(dialogState.rect.height, viewport.width < 1024 ? 498 : 482), "List control height differs from reference");
    fail(failures, await dialog.locator(".library-episode-control-actions button, .library-episode-control-actions a").count() === 7, `${viewport.name}: Episode Control actions changed`);
    fail(failures, await dialog.locator("[data-control-action]").evaluate((element) => document.activeElement === element), `${viewport.name}: dialog did not receive focus`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-dialog.png`), fullPage: false });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await page.waitForTimeout(40);
    fail(failures, await episodeMore.evaluate((element) => document.activeElement === element), `${viewport.name}: dialog close did not restore trigger focus`);

    await page.goto(baseUrl + "/dashboard/lists/" + fixture.collection.id + "?kind=podcasts");
    await settle(page);
    await verifyDetailGeometry(page, viewport, failures);
    await verifyMemberFeedback(page, viewport, failures);
    fail(failures, await page.locator(".collection-podcast-list .library-podcast-row").count() === 1, "Podcast membership missing");
    fail(failures, await page.locator(".collection-episode-list, .episode-clip-card").count() === 0, "Wrong kind leaked into podcast list");
    await page.locator(".collection-podcast-list .library-row-more").click();
    const podcastDialog = page.getByRole("dialog");
    await podcastDialog.waitFor({state:"visible"});
    fail(failures, await podcastDialog.getByRole("button", {name:/加入列表|Add to List/}).count() === 1, "Podcast list action missing");
    await page.keyboard.press("Escape");
    await podcastDialog.waitFor({state:"detached"});
    await page.goto(baseUrl + "/dashboard/lists/" + fixture.collection.id + "?kind=clips");
    await settle(page);
    await verifyDetailGeometry(page, viewport, failures);
    await verifyMemberFeedback(page, viewport, failures);
    fail(failures, await page.locator(".episode-clip-card").count() === 1, "Clip membership missing");
    fail(failures, await page.locator(".collection-episode-list, .collection-podcast-list").count() === 0, "Wrong kind leaked into clip list");
    fail(failures, (await page.locator(".episode-clip-card-link").getAttribute("href"))?.endsWith("/fixture-clip"), "Clip detail link is wrong");
    await page.locator(".episode-clip-more").click();
    const clipDialog = page.getByRole("dialog");
    await clipDialog.waitFor({state:"visible"});
    fail(failures, await clipDialog.getByRole("button", {name:fixture.collection.name, exact:true}).count() === 1, "Clip list action missing");
    await page.keyboard.press("Escape");
    await clipDialog.waitFor({state:"detached"});
    fail(failures, audit.mutations.length === 0, `${viewport.name}: mutation escaped the fixture: ${JSON.stringify(audit.mutations)}`);
    fail(failures, audit.externalRequests.length === 0, `${viewport.name}: external request escaped the fixture: ${JSON.stringify(audit.externalRequests)}`);
    fail(failures, audit.forbiddenRequests.length === 0, `${viewport.name}: forbidden request: ${JSON.stringify(audit.forbiddenRequests)}`);

    return {
      viewport,
      passed: failures.length === 0,
      failures,
      initial,
      menu: menuState,
      dialog: dialogState,
      audit,
    };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.env.UI_LAB_BROWSER_CHANNEL || "chrome" });
const results = [];
try {
  for (const viewport of viewports) results.push(await runScenario(browser, viewport));
} finally {
  await browser.close();
}

const report = {
  generatedAt: new Date().toISOString(),
  baseUrl,
  passed: results.every((result) => result.passed),
  results,
};
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(`Personal List Detail matrix ${report.passed ? "passed" : "failed"} ${results.filter((result) => result.passed).length}/${results.length} scenarios.`);
console.log(`Report: ${join(outputDir, "report.json")}`);
if (!report.passed) {
  for (const failure of results.flatMap((result) => result.failures)) console.error(`- ${failure}`);
  process.exitCode = 1;
}
