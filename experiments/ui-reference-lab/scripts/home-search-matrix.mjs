#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const labRoot = resolve(scriptDir, "..");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
const baseOrigin = new URL(baseUrl).origin;
const outputDir = join(labRoot, "artifacts", `${new Date().toISOString().replace(/[:.]/g, "-")}-home-search-matrix`);
const viewports = [
  { name: "phone-320", width: 320, height: 720, touch: true },
  { name: "phone-390", width: 390, height: 844, touch: true },
  { name: "phone-534", width: 534, height: 750, touch: true },
  { name: "tablet-768", width: 768, height: 900, touch: true },
  { name: "desktop-1024", width: 1024, height: 900, touch: false },
  { name: "desktop-1440", width: 1440, height: 900, touch: false },
];

function fail(failures, condition, message) {
  if (!condition) failures.push(message);
}

function closeEnough(actual, expected, tolerance = 1) {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance;
}

function firstPixel(value) {
  return Number.parseFloat(value?.match(/-?[\d.]+px/)?.[0] || "NaN");
}

function rectOf(element) {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom };
}

async function settle(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
  });
}

async function readWorkbench(page) {
  return page.evaluate(() => {
    const rectOf = (element) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom };
    };
    const form = document.querySelector(".home-search-form");
    const get = (selector) => form?.querySelector(selector) || null;
    const style = (element) => {
      if (!element) return null;
      const computed = getComputedStyle(element);
      return {
        background: computed.backgroundColor,
        borderColor: computed.borderColor,
        borderRadius: computed.borderRadius,
        display: computed.display,
        gridColumn: computed.gridColumn,
        gridTemplateColumns: computed.gridTemplateColumns,
        opacity: computed.opacity,
        transform: computed.transform,
      };
    };
    return {
      viewport: { width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth },
      form: { rect: rectOf(form), style: style(form) },
      row: { rect: rectOf(get(".add-content-input-row")), style: style(get(".add-content-input-row")) },
      input: { rect: rectOf(get("input")), placeholder: get("input")?.getAttribute("placeholder") || "", focused: document.activeElement === get("input") },
      divider: rectOf(get(".add-content-divider")),
      toolbar: { rect: rectOf(get(".home-search-toolbar")), style: style(get(".home-search-toolbar")) },
      importAction: {
        rect: rectOf(get(".home-search-import")),
        style: style(get(".home-search-import")),
        text: get(".home-search-import")?.textContent?.trim() || "",
        icon: {
          rect: rectOf(get(".home-search-import svg")),
          className: get(".home-search-import svg")?.getAttribute("class") || "",
        },
      },
      uploadAction: {
        rect: rectOf(get(".home-search-upload")),
        style: style(get(".home-search-upload")),
        text: get(".home-search-upload")?.textContent?.trim() || "",
        href: get(".home-search-upload")?.getAttribute("href") || "",
        icon: {
          rect: rectOf(get(".home-search-upload svg")),
          className: get(".home-search-upload svg")?.getAttribute("class") || "",
        },
      },
      submit: { rect: rectOf(get(".add-submit-button")), style: style(get(".add-submit-button")), disabled: Boolean(get(".add-submit-button")?.disabled) },
      legacyTabs: form?.querySelectorAll(".add-mode-tabs").length || 0,
      legacySupport: form?.querySelectorAll(".supported-trigger").length || 0,
      activeElement: document.activeElement?.className || document.activeElement?.tagName || "",
    };
  });
}

async function runViewport(browser, viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    screen: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    hasTouch: viewport.touch,
    isMobile: viewport.touch,
    colorScheme: "light",
    reducedMotion: "no-preference",
  });
  const page = await context.newPage();
  const failures = [];
  const mutations = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && new URL(request.url()).origin === baseOrigin) mutations.push(`${request.method()} ${request.url()}`);
  });
  try {
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() !== "GET" || url.origin !== baseOrigin) {
        await route.abort("blockedbyclient");
        return;
      }
      await route.continue();
    });
    await page.addInitScript(() => {
      localStorage.setItem("shengzhi-theme", "light");
      localStorage.setItem("shengzhi-locale", "en");
      localStorage.setItem("shengzhi-youtube-video-visible", "false");
    });
    await page.goto(new URL("/dashboard/home", baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    let initial = await readWorkbench(page);
    const label = viewport.name;
    fail(failures, initial.form.rect, `${label}: Home search form is missing`);
    fail(failures, initial.form.rect && initial.form.rect.width <= viewport.width + 0.5, `${label}: form exceeds viewport width`);
    fail(failures, initial.viewport.scrollWidth === initial.viewport.clientWidth, `${label}: horizontal overflow ${initial.viewport.scrollWidth - initial.viewport.clientWidth}px`);
    fail(failures, initial.legacyTabs === 0 && initial.legacySupport === 0, `${label}: legacy segmented/help controls remain inside Home search form`);
    fail(failures, initial.submit.disabled, `${label}: empty Search action is enabled`);
    fail(failures, initial.input.placeholder.includes("Search podcasts and episodes"), `${label}: initial placeholder drifted`);
    fail(failures, initial.importAction.text.includes("导入") || initial.importAction.text.includes("Import"), `${label}: Import action is missing`);
    fail(failures, initial.uploadAction.text.includes("上传") || initial.uploadAction.text.includes("Upload"), `${label}: Upload action is missing`);
    fail(failures, initial.uploadAction.href === "/dashboard/episodes/upload", `${label}: Upload target drifted to ${initial.uploadAction.href}`);
    fail(failures, initial.importAction.rect && initial.uploadAction.rect && Math.abs(initial.importAction.rect.width - initial.uploadAction.rect.width) <= 1, `${label}: Import and Upload widths differ`);
    const phone = viewport.width <= 600;
    const homeExpectedWidth = viewport.width >= 1024 ? viewport.width - 224 : viewport.width >= 768 ? viewport.width - 48 : viewport.width - 32;
    fail(failures, closeEnough(initial.form.rect?.width, homeExpectedWidth), `${label}: Home form width expected ${homeExpectedWidth}, got ${initial.form.rect?.width}`);
    fail(failures, closeEnough(initial.form.rect?.y, phone ? 48 : 64), `${label}: Home form y is ${initial.form.rect?.y}`);
    fail(failures, closeEnough(initial.form.rect?.height, phone ? 131 : 155), `${label}: Home form height is ${initial.form.rect?.height}`);
    fail(failures, closeEnough(initial.row.rect?.height, 48), `${label}: Home input row height is ${initial.row.rect?.height}`);
    fail(failures, closeEnough(initial.toolbar.rect?.height, phone ? 48 : 56), `${label}: Home toolbar height is ${initial.toolbar.rect?.height}`);
    fail(failures, closeEnough(initial.submit.rect?.width, phone ? 32 : 95), `${label}: Home Search width is ${initial.submit.rect?.width}`);
    fail(failures, closeEnough(initial.submit.rect?.height, 36), `${label}: Home Search height is ${initial.submit.rect?.height}`);
    fail(failures, closeEnough(initial.importAction.rect?.height, 40) && closeEnough(initial.uploadAction.rect?.height, 40), `${label}: Home source action heights drifted`);
    fail(failures, closeEnough(initial.uploadAction.rect?.x - initial.importAction.rect?.right, 8), `${label}: Home source action gap is ${initial.uploadAction.rect?.x - initial.importAction.rect?.right}`);
    fail(failures, closeEnough(initial.divider?.x, initial.form.rect?.x + 1) && closeEnough(initial.divider?.width, initial.form.rect?.width - 2), `${label}: Home divider does not span the inner border`);
    fail(failures, initial.importAction.icon.className.includes("lucide-link"), `${label}: Import uses ${initial.importAction.icon.className}`);
    fail(failures, closeEnough(initial.importAction.icon.rect?.width, 16) && closeEnough(initial.uploadAction.icon.rect?.width, 16), `${label}: Home action icons are not 16px`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-initial.png`), fullPage: false, animations: "disabled" });

    const entry = page.locator(".home-search-entry");
    fail(failures, await entry.getAttribute("href") === "/dashboard/new", `${label}: Home entry is not a native navigation link`);
    if (viewport.touch) await entry.tap({ position: { x: 5, y: 24 } });
    else await entry.click();
    await page.waitForURL((url) => url.pathname === "/dashboard/new", { timeout: 10_000 });
    await page.waitForTimeout(220);
    const pageVisual = await page.evaluate(() => {
      const rectOf = (element) => {
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom };
      };
      const grid = document.querySelector(".add-page-grid");
      const form = document.querySelector(".add-page .home-search-form");
      const inputRow = document.querySelector(".add-page .home-search-form .add-content-input-row");
      const gridStyle = grid ? getComputedStyle(grid) : null;
      const rowStyle = inputRow ? getComputedStyle(inputRow) : null;
      return {
        title: rectOf(document.querySelector(".add-page-workbench-title")),
        form: rectOf(form),
        row: rectOf(inputRow),
        divider: rectOf(form?.querySelector(".add-content-divider")),
        toolbar: rectOf(form?.querySelector(".home-search-toolbar")),
        importAction: rectOf(form?.querySelector(".home-search-import")),
        uploadAction: rectOf(form?.querySelector(".home-search-upload")),
        submit: rectOf(form?.querySelector(".add-submit-button")),
        submitIcon: rectOf(form?.querySelector(".add-submit-button svg")),
        importIcon: {
          rect: rectOf(form?.querySelector(".home-search-import svg")),
          className: form?.querySelector(".home-search-import svg")?.getAttribute("class") || "",
        },
        uploadIcon: rectOf(form?.querySelector(".home-search-upload svg")),
        gridSize: gridStyle?.backgroundSize || "",
        gridPosition: gridStyle?.backgroundPosition || "",
        gridAnimation: gridStyle?.animationName || "",
        gridDuration: gridStyle?.animationDuration || "",
        gridDirection: gridStyle?.animationDirection || "",
        gridTiming: gridStyle?.animationTimingFunction || "",
        gridPositionMode: gridStyle?.position || "",
        gridMask: gridStyle?.maskImage || "",
        bodyOverflow: getComputedStyle(document.body).overflow,
        htmlOverflow: getComputedStyle(document.documentElement).overflow,
        scrollHeight: document.documentElement.scrollHeight,
        clientHeight: document.documentElement.clientHeight,
        rowBorderRadius: rowStyle?.borderRadius || "",
      };
    });
    fail(failures, pageVisual.gridSize.includes("40px 40px"), `${label}: Search page grid size is ${pageVisual.gridSize}`);
    fail(failures, pageVisual.gridAnimation.includes("add-page-grid-drift"), `${label}: Search page grid animation is ${pageVisual.gridAnimation}`);
    fail(failures, pageVisual.gridDuration === "1.667s", `${label}: Search page grid speed is ${pageVisual.gridDuration}`);
    fail(failures, pageVisual.gridDirection === "normal" && pageVisual.gridTiming === "linear", `${label}: Search page grid timing is ${pageVisual.gridDirection}/${pageVisual.gridTiming}`);
    fail(failures, pageVisual.gridPositionMode === "fixed", `${label}: Search page grid owner is ${pageVisual.gridPositionMode}`);
    fail(failures, pageVisual.gridMask === "none", `${label}: reference grid has no bottom fade mask`);
    const pageHorizontalInset = viewport.width >= 1024 ? 224 : viewport.width >= 768 ? 48 : 32;
    const pageExpectedWidth = Math.min(768, viewport.width - pageHorizontalInset);
    const stageCenter = viewport.width >= 1024 ? 176 + (viewport.width - 176) / 2 : viewport.width / 2;
    fail(failures, closeEnough(pageVisual.form?.width, pageExpectedWidth), `${label}: Search page form width expected ${pageExpectedWidth}, got ${pageVisual.form?.width}`);
    fail(failures, closeEnough(pageVisual.form?.height, phone ? 131 : 155), `${label}: Search page form height is ${pageVisual.form?.height}`);
    // Independent reference measurements: docs/podwise-search-live-audit-2026-09-12.md.
    const baseline = { 320: [246.5, 134.5], 390: [292.5, 212.5], 768: [320.5, 224.5], 1024: [348.5, 252.5], 1440: [348.5, 252.5] }[viewport.width];
    // 534px reproduces the reported narrow-button state, not a new reference baseline.
    if (baseline) {
      fail(failures, closeEnough(pageVisual.form?.y, baseline[0]), `${label}: Search page form y is ${pageVisual.form?.y}`);
      fail(failures, closeEnough(pageVisual.title?.y, baseline[1]), `${label}: Search page title y is ${pageVisual.title?.y}`);
    }
    fail(failures, await page.locator('.add-page input').evaluate(e => e === document.activeElement), `${label}: navigation did not autofocus input`);
    fail(failures, pageVisual.rowBorderRadius === '6px', `${label}: input corner radius differs from reference`);
    fail(failures, closeEnough(pageVisual.form?.x + pageVisual.form?.width / 2, stageCenter), `${label}: Search page is not centered in the main stage`);
    fail(failures, closeEnough(pageVisual.row?.height, 48), `${label}: Search page input row height is ${pageVisual.row?.height}`);
    if (phone) {
      fail(failures, closeEnough(pageVisual.submitIcon?.x + pageVisual.submitIcon?.width / 2, pageVisual.submit?.x + pageVisual.submit?.width / 2, 0.25), `${label}: arrow is not horizontally centered`);
      fail(failures, closeEnough(pageVisual.submitIcon?.y + pageVisual.submitIcon?.height / 2, pageVisual.submit?.y + pageVisual.submit?.height / 2, 0.25), `${label}: arrow is not vertically centered`);
    }
    fail(failures, closeEnough(pageVisual.submit?.width, phone ? 32 : 95) && closeEnough(pageVisual.submit?.height, 36), `${label}: Search page submit rect is ${JSON.stringify(pageVisual.submit)}`);
    fail(failures, closeEnough(pageVisual.importAction?.height, 40) && closeEnough(pageVisual.uploadAction?.height, 40), `${label}: Search page source action heights drifted`);
    fail(failures, closeEnough(pageVisual.uploadAction?.x - pageVisual.importAction?.right, 8), `${label}: Search page source action gap drifted`);
    fail(failures, closeEnough(pageVisual.divider?.x, pageVisual.form?.x + 1) && closeEnough(pageVisual.divider?.width, pageVisual.form?.width - 2), `${label}: Search page divider is incomplete`);
    fail(failures, pageVisual.importIcon.className.includes("lucide-link"), `${label}: Search page Import uses ${pageVisual.importIcon.className}`);
    fail(failures, closeEnough(pageVisual.importIcon.rect?.width, 16) && closeEnough(pageVisual.uploadIcon?.width, 16), `${label}: Search page source icons are not 16px`);
    fail(failures, pageVisual.bodyOverflow === "hidden" && pageVisual.htmlOverflow === "hidden", `${label}: Search page scroll lock is ${pageVisual.htmlOverflow}/${pageVisual.bodyOverflow}`);
    fail(failures, pageVisual.scrollHeight === pageVisual.clientHeight, `${label}: Search page height is ${pageVisual.scrollHeight}/${pageVisual.clientHeight}`);
    await page.waitForTimeout(600);
    const movingGridPosition = await page.locator(".add-page-grid").evaluate((element) => getComputedStyle(element).backgroundPosition);
    const gridDelta = (firstPixel(movingGridPosition) - firstPixel(pageVisual.gridPosition) + 40) % 40;
    fail(failures, gridDelta > 12 && gridDelta < 20, `${label}: Search page grid moved ${gridDelta}px; reference is approximately 24px/s per axis`);
    let reducedMotionAnimation = null;
    if (label === "phone-390") {
      await page.emulateMedia({ reducedMotion: "reduce" });
      reducedMotionAnimation = await page.locator(".add-page-grid").evaluate((element) => getComputedStyle(element).animationName);
      fail(failures, reducedMotionAnimation === "none", `${label}: reduced-motion grid animation is ${reducedMotionAnimation}`);
      await page.emulateMedia({ reducedMotion: "no-preference" });
    }
    await page.evaluate(() => window.scrollTo(0, 120));
    fail(failures, await page.evaluate(() => window.scrollY === 0), `${label}: Search page scrolled vertically`);
    if (viewport.touch) {
      const gestures = await context.newCDPSession(page);
      await gestures.send("Input.synthesizeScrollGesture", {
        x: Math.round(viewport.width / 2), y: Math.round(viewport.height * 0.7),
        yDistance: -160, gestureSourceType: "touch",
      });
      await gestures.detach();
    } else {
      await page.mouse.wheel(0, 320);
    }
    await page.waitForTimeout(180);
    const afterGesture = await page.locator(".add-page .home-search-form").boundingBox();
    fail(failures, closeEnough(afterGesture?.y, pageVisual.form?.y), `${label}: gesture shifted the single-screen search card`);
    await page.locator(".add-page .home-search-form .add-content-input-row input").focus();
    const focusVisual = await page.locator(".add-page .home-search-form .add-content-input-row").evaluate((element) => {
      const style = getComputedStyle(element);
      return { borderColor: style.borderColor, boxShadow: style.boxShadow };
    });
    fail(failures, focusVisual.borderColor.includes("114, 87, 232") || focusVisual.boxShadow.includes("114, 87, 232"), `${label}: Search page focus ring is ${JSON.stringify(focusVisual)}`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-search-page-focused.png`), fullPage: false });
    const inputInitial = await readWorkbench(page);
    const initialFormSize = { width: inputInitial.form.rect.width, height: inputInitial.form.rect.height };
    await page.locator(".add-content-input-row input").focus();
    await page.waitForTimeout(170);
    const focused = await readWorkbench(page);
    fail(failures, focused.input.focused, `${label}: input did not receive focus`);
    fail(failures, focused.form.style.borderColor !== focused.row.style.borderColor, `${label}: purple focus leaked onto outer card`);
    await page.locator(".add-content-input-row input").fill("a");
    const valid = await readWorkbench(page);
    fail(failures, !valid.submit.disabled, `${label}: Search action stayed disabled for a valid query`);
    await page.locator(".add-content-input-row input").fill("   ");
    fail(failures, await page.locator(".add-submit-button").isDisabled(), `${label}: whitespace query enables Search`);
    await page.locator(".add-content-input-row input").fill("a");
    fail(failures, Math.abs(valid.form.rect.width - initialFormSize.width) <= 1 && Math.abs(valid.form.rect.height - initialFormSize.height) <= 1, `${label}: valid query resized the workbench`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-valid.png`), fullPage: false, animations: "disabled" });
    if (!viewport.touch) {
      await page.locator(".add-submit-button").hover();
      await page.waitForTimeout(170);
      const hover = await readWorkbench(page);
      fail(failures, hover.submit.style.transform === "none", `${label}: Search hover moved the button`);
    }

    await page.goBack();
    await settle(page);
    // The icon/padding, text and arrow all belong to the same navigation hitbox.
    await page.locator(".home-search-entry").focus();
    await page.keyboard.press("Enter");
    await page.waitForURL('**/dashboard/new');
    await page.goBack();
    await settle(page);

    const mutationBaseline = mutations.length;
    await page.locator(".home-search-import").click();
    await page.waitForURL('**/dashboard/import');
    const importMode = { url: page.url(), title: await page.locator('h1').innerText() };
    fail(failures, await page.locator('input[type="url"]').count() === 1, `${label}: Import via URL input missing`);
    fail(failures, mutations.length === mutationBaseline, `${label}: mode switch caused ${JSON.stringify(mutations.slice(mutationBaseline))}`);
    await page.goBack();
    await settle(page);
    await page.locator(".home-search-upload").hover();
    await page.waitForTimeout(170);
    const uploadHover = await readWorkbench(page);
    fail(failures, uploadHover.uploadAction.style.transform === "none", `${label}: Upload hover moved the action`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-search.png`), fullPage: false, animations: "disabled" });
    return { viewport, failures, mutations, pageVisual, movingGridPosition, gridDelta, reducedMotionAnimation, initial, focused, valid, importMode, uploadHover };
  } catch (error) {
    failures.push(`${viewport.name}: ${error instanceof Error ? error.message : String(error)}`);
    return { viewport, failures, mutations };
  } finally {
    await context.close();
  }
}

mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: process.env.UI_LAB_BROWSER_CHANNEL || "chrome" });
const results = [];
try {
  for (const viewport of viewports) results.push(await runViewport(browser, viewport));
} finally {
  await browser.close();
}
const failures = results.flatMap((result) => result.failures);
const report = { generatedAt: new Date().toISOString(), baseUrl, passed: failures.length === 0, results };
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(`Home search matrix ${failures.length ? "failed" : "passed"} ${results.filter((result) => result.failures.length === 0).length}/${results.length} scenarios.`);
console.log(`Report: ${join(outputDir, "report.json")}`);
if (failures.length) {
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exitCode = 1;
}
