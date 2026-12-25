#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const labRoot = resolve(scriptDir, "..");
const artifactRoot = join(labRoot, "artifacts");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://localhost:3000";
const outputDir = join(artifactRoot, `${new Date().toISOString().replace(/[:.]/g, "-")}-home-add-content-matrix`);

const viewports = [
  { name: "phone-320", width: 320, height: 720 },
  { name: "phone-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 900 },
  { name: "desktop-1024", width: 1024, height: 900 },
  { name: "desktop-1440", width: 1440, height: 900 },
];

function addFailure(failures, message) {
  failures.push(message);
}

function closeEnough(actual, expected, tolerance = 0.75) {
  return Math.abs(actual - expected) <= tolerance;
}

function checkRect(failures, viewport, label, actual, expected) {
  if (!actual) {
    addFailure(failures, `${viewport}/${label}: element is missing`);
    return;
  }
  const fields = ["x", "y", "width", "height"];
  fields.forEach((field, index) => {
    if (!closeEnough(actual[field], expected[index])) {
      addFailure(failures, `${viewport}/${label}.${field}: ${actual[field]}px, expected ${expected[index]}px`);
    }
  });
}

async function settle(page) {
  await page.waitForLoadState("domcontentloaded", { timeout: 45_000 });
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await page.waitForTimeout(120);
}

async function readWorkbench(page) {
  return page.evaluate(() => {
    const shell = document.querySelector(".podwise-home-page .add-content-form");
    const row = shell?.querySelector(".add-content-input-row");
    const input = row?.querySelector("input");
    const divider = shell?.querySelector(".add-content-divider");
    const toolbar = shell?.querySelector(".add-content-toolbar");
    const method = shell?.querySelector(".home-search-import");
    const upload = shell?.querySelector(".home-search-upload");
    const submit = shell?.querySelector(".add-submit-button");
    const rect = (element) => {
      if (!element) return null;
      const value = element.getBoundingClientRect();
      return {
        x: Number(value.x.toFixed(2)),
        y: Number(value.y.toFixed(2)),
        width: Number(value.width.toFixed(2)),
        height: Number(value.height.toFixed(2)),
      };
    };
    const style = (element) => {
      if (!element) return null;
      const value = getComputedStyle(element);
      return {
        background: value.backgroundColor,
        borderColor: value.borderColor,
        color: value.color,
        display: value.display,
        flexDirection: value.flexDirection,
        flexWrap: value.flexWrap,
        opacity: value.opacity,
        transform: value.transform,
      };
    };
    return {
      viewport: {
        innerWidth,
        innerHeight,
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
      },
      shell: { rect: rect(shell), style: style(shell) },
      row: { rect: rect(row), style: style(row) },
      input: {
        rect: rect(input),
        placeholder: input?.getAttribute("placeholder") || "",
        focused: document.activeElement === input,
      },
      divider: rect(divider),
      toolbar: { rect: rect(toolbar), style: style(toolbar) },
      method: { rect: rect(method), style: style(method), text: method?.textContent?.trim() || "" },
      upload: { rect: rect(upload), style: style(upload), href: upload?.getAttribute("href") || "" },
      submit: { rect: rect(submit), style: style(submit), disabled: Boolean(submit?.disabled) },
      inputIcon: style(row?.querySelector(":scope > svg")),
      legacyControls: shell?.querySelectorAll(".add-mode-tabs,.supported-trigger,.upload-entry").length || 0,
      importLimitVisible: [...document.querySelectorAll(".podwise-home-page .import-limit-field")]
        .some((element) => getComputedStyle(element).display !== "none"),
      activeElement: document.activeElement?.tagName || "",
    };
  });
}

async function readImportDialog(page) {
  return page.evaluate(() => {
    const backdrop = document.querySelector(".import-flow-backdrop");
    const dialog = backdrop?.querySelector(".import-flow-dialog");
    const value = dialog?.getBoundingClientRect();
    const rect = (element) => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return {
        x: Number(box.x.toFixed(2)),
        y: Number(box.y.toFixed(2)),
        width: Number(box.width.toFixed(2)),
        height: Number(box.height.toFixed(2)),
      };
    };
    const dialogStyle = dialog ? getComputedStyle(dialog) : null;
    const backdropStyle = backdrop ? getComputedStyle(backdrop) : null;
    return {
      step: dialog?.className || "",
      rect: value ? {
        x: Number(value.x.toFixed(2)),
        y: Number(value.y.toFixed(2)),
        width: Number(value.width.toFixed(2)),
        height: Number(value.height.toFixed(2)),
      } : null,
      backdrop: {
        rect: rect(backdrop),
        background: backdropStyle?.backgroundColor || "",
        backdropFilter: backdropStyle?.backdropFilter || backdropStyle?.webkitBackdropFilter || "",
      },
      style: {
        borderRadius: dialogStyle?.borderRadius || "",
      },
      viewport: { width: innerWidth, height: innerHeight },
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      bodyOverflow: getComputedStyle(document.body).overflow,
      radioCount: dialog?.querySelectorAll("[role='radio']").length || 0,
      radios: Array.from(dialog?.querySelectorAll("[role='radio']") || []).map((element) => ({
        rect: rect(element),
        checked: element.getAttribute("aria-checked") || "",
      })),
      sourceMarkCount: dialog?.querySelectorAll(".content-source-mark.is-youtube").length || 0,
      primaryDisabled: Boolean(dialog?.querySelector(".import-flow-primary")?.disabled),
      title: dialog?.querySelector("h2")?.textContent?.trim() || "",
      ariaBusy: dialog?.getAttribute("aria-busy") || "",
      progress: dialog?.querySelector("[role='progressbar']")?.getAttribute("aria-valuenow") || "",
      actions: Array.from(dialog?.querySelectorAll("a, button") || []).map((element) => ({
        text: element.textContent?.trim() || "",
        href: element.getAttribute("href") || "",
        rect: rect(element),
      })),
      activeClass: document.activeElement?.className || document.activeElement?.tagName || "",
    };
  });
}

async function runViewport(browser, viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    hasTouch: viewport.width < 640,
    isMobile: viewport.width < 640,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const failures = [];
  const phases = {};
  const importRequests = [];
  await page.route("**/api/podcasts/import", async (route) => {
    importRequests.push(route.request().postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ job_id: `import-flow-matrix-${viewport.name}`, status: "PENDING" }),
    });
  });
  await page.route(`**/api/jobs/import-flow-matrix-${viewport.name}`, (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      job_id: `import-flow-matrix-${viewport.name}`,
      status: "SUCCEEDED",
      stage: "complete",
      progress: 100,
      error_message: null,
      result_episode_id: 639,
      result_podcast_id: 78,
    }),
  }));
  try {
    await page.addInitScript(() => {
      localStorage.setItem("shengzhi-theme", "light");
      localStorage.setItem("shengzhi-youtube-video-visible", "false");
    });
    await page.goto(new URL("/dashboard/home", baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);

    phases.initial = await readWorkbench(page);
    if (phases.initial.viewport.innerWidth !== viewport.width || phases.initial.viewport.innerHeight !== viewport.height) {
      addFailure(failures, `${viewport.name}/viewport: got ${phases.initial.viewport.innerWidth}×${phases.initial.viewport.innerHeight}`);
    }
    if (phases.initial.viewport.scrollWidth !== phases.initial.viewport.clientWidth) {
      addFailure(failures, `${viewport.name}/initial: horizontal overflow ${phases.initial.viewport.scrollWidth - phases.initial.viewport.clientWidth}px`);
    }
    if (!phases.initial.shell.rect || !phases.initial.row.rect || !phases.initial.method.rect || !phases.initial.upload.rect) {
      addFailure(failures, `${viewport.name}/initial: two-row workbench controls are incomplete`);
    }
    if (phases.initial.legacyControls !== 0) addFailure(failures, `${viewport.name}/initial: ${phases.initial.legacyControls} legacy controls remain`);
    if (!/输入以搜索|Type to search/.test(phases.initial.input.placeholder)) addFailure(failures, `${viewport.name}/search: unexpected placeholder ${phases.initial.input.placeholder}`);
    if (!phases.initial.submit.disabled) addFailure(failures, `${viewport.name}/submit: empty Search is enabled`);
    if (!/导入|Import/.test(phases.initial.method.text)) addFailure(failures, `${viewport.name}/method: initial action is ${phases.initial.method.text}`);
    if (phases.initial.upload.href !== "/dashboard/episodes/upload") addFailure(failures, `${viewport.name}/upload: href is ${phases.initial.upload.href}`);

    await page.locator(".home-search-import").click();
    phases.import = await readWorkbench(page);
    if (!/通过 URL 导入|Import via URL/.test(phases.import.input.placeholder)) addFailure(failures, `${viewport.name}/import: unexpected placeholder ${phases.import.input.placeholder}`);
    if (phases.import.input.focused) addFailure(failures, `${viewport.name}/import: selecting Import focused the input`);
    if (phases.import.importLimitVisible) addFailure(failures, `${viewport.name}/import: compact workbench exposed the initial sync field`);
    if (!/搜索|Search/.test(phases.import.method.text)) addFailure(failures, `${viewport.name}/import: return action is ${phases.import.method.text}`);
    if (phases.import.row.style.borderColor !== phases.initial.row.style.borderColor) addFailure(failures, `${viewport.name}/import: mode switch changed the input border`);

    await page.locator(".home-search-import").click();
    await page.locator(".add-content-input-row input").fill("AI");
    phases.valid = await readWorkbench(page);
    if (phases.valid.submit.disabled) addFailure(failures, `${viewport.name}/valid: submit did not enable`);
    if (!closeEnough(phases.valid.shell.rect?.width || 0, phases.initial.shell.rect?.width || 0) || !closeEnough(phases.valid.shell.rect?.height || 0, phases.initial.shell.rect?.height || 0)) {
      addFailure(failures, `${viewport.name}/valid: workbench resized`);
    }

    await page.locator(".add-content-input-row input").focus();
    await page.waitForTimeout(180);
    phases.focused = await readWorkbench(page);
    if (phases.focused.row.style.borderColor !== "rgb(114, 87, 232)") addFailure(failures, `${viewport.name}/focus: input border is ${phases.focused.row.style.borderColor}`);

    if (viewport.width >= 640) {
      await page.locator(".home-search-upload").hover();
      await page.waitForTimeout(180);
      phases.uploadHover = await readWorkbench(page);
      if (phases.uploadHover.upload.style.transform !== "none") addFailure(failures, `${viewport.name}/upload-hover: transform is ${phases.uploadHover.upload.style.transform}`);
    }

    await page.locator(".home-search-import").click();
    await page.locator(".add-content-input-row input").fill("https://www.youtube.com/watch?v=tnvyMcmtAiw");
    await page.locator(".add-submit-button").click();
    await page.waitForTimeout(220);
    phases.importVisibility = await readImportDialog(page);
    const importRect = phases.importVisibility.rect;
    if (!importRect) addFailure(failures, `${viewport.name}/import-dialog: visibility step is missing`);
    if (importRect && viewport.width < 480) {
      if (!closeEnough(importRect.x, 0) || !closeEnough(importRect.width, viewport.width)) addFailure(failures, `${viewport.name}/import-dialog: mobile sheet is not viewport-wide`);
      if (!closeEnough(importRect.y + importRect.height, viewport.height)) addFailure(failures, `${viewport.name}/import-dialog: mobile sheet is not bottom-aligned`);
    } else if (importRect) {
      if (!closeEnough(importRect.width, 512)) addFailure(failures, `${viewport.name}/import-dialog: desktop width is ${importRect.width}px`);
      if (!closeEnough(importRect.height, 356.5, 1)) addFailure(failures, `${viewport.name}/import-dialog: desktop height is ${importRect.height}px`);
      if (!closeEnough(importRect.x, (viewport.width - importRect.width) / 2)) addFailure(failures, `${viewport.name}/import-dialog: desktop dialog is not centered`);
    }
    checkRect(failures, viewport.name, "import-backdrop", phases.importVisibility.backdrop.rect, [0, 0, viewport.width, viewport.height]);
    if (!phases.importVisibility.backdrop.background.includes("0.8")) addFailure(failures, `${viewport.name}/import-dialog: backdrop is ${phases.importVisibility.backdrop.background}`);
    if (!phases.importVisibility.backdrop.backdropFilter.includes("blur(4px)")) addFailure(failures, `${viewport.name}/import-dialog: backdrop filter is ${phases.importVisibility.backdrop.backdropFilter}`);
    if (phases.importVisibility.bodyOverflow !== "hidden") addFailure(failures, `${viewport.name}/import-dialog: body overflow is ${phases.importVisibility.bodyOverflow}`);
    if (phases.importVisibility.style.borderRadius !== (viewport.width < 480 ? "18px 18px 0px 0px" : "8px")) addFailure(failures, `${viewport.name}/import-dialog: border radius is ${phases.importVisibility.style.borderRadius}`);
    if (phases.importVisibility.radioCount !== 2) addFailure(failures, `${viewport.name}/import-dialog: expected two visibility choices`);
    phases.importVisibility.radios.forEach((radio, index) => {
      if (!closeEnough(radio.rect?.height || 0, 41)) addFailure(failures, `${viewport.name}/import-dialog: radio ${index} height is ${radio.rect?.height}px`);
      if (importRect && !closeEnough(radio.rect?.width || 0, importRect.width - (viewport.width < 480 ? 38 : 50))) addFailure(failures, `${viewport.name}/import-dialog: radio ${index} does not fill the content width`);
    });
    if (phases.importVisibility.sourceMarkCount !== 1) addFailure(failures, `${viewport.name}/import-dialog: YouTube source mark count is ${phases.importVisibility.sourceMarkCount}`);
    if (!String(phases.importVisibility.activeClass).includes("import-flow-dialog")) addFailure(failures, `${viewport.name}/import-dialog: dialog did not receive focus`);
    if (phases.importVisibility.primaryDisabled) addFailure(failures, `${viewport.name}/import-dialog: default Public selection did not enable Import`);
    if (await page.getByRole("radio", { name: /Public|公开/ }).getAttribute("aria-checked") !== "true") {
      addFailure(failures, `${viewport.name}/import-dialog: Public was not selected by default`);
    }
    if (phases.importVisibility.overflow > 0.5) addFailure(failures, `${viewport.name}/import-dialog: horizontal overflow ${phases.importVisibility.overflow}px`);
    const visibilityActions = phases.importVisibility.actions.filter((action) => /^(Import|导入|Cancel|取消)$/.test(action.text));
    visibilityActions.forEach((action) => {
      if (importRect && !closeEnough(action.rect?.width || 0, importRect.width - (viewport.width < 480 ? 38 : 50))) addFailure(failures, `${viewport.name}/import-dialog: ${action.text} is not full width`);
    });

    await page.locator(".import-flow-primary").click();
    phases.importConfirm = await readImportDialog(page);
    if (!phases.importConfirm.step.includes("is-confirm-public")) addFailure(failures, `${viewport.name}/import-dialog: public confirmation step is missing`);
    if (await page.getByRole("button", { name: /Import as Public|公开导入/ }).count() !== 1) addFailure(failures, `${viewport.name}/import-dialog: public confirmation action is missing`);
    await page.getByRole("button", { name: /Cancel|取消/ }).click();
    await page.keyboard.press("Escape");
    if (await page.locator(".import-flow-dialog").count()) addFailure(failures, `${viewport.name}/import-dialog: Escape did not close the visibility step`);
    if (importRequests.length) addFailure(failures, `${viewport.name}/import-dialog: cancel paths emitted ${importRequests.length} import request(s)`);

    await page.locator(".add-submit-button").click();
    await page.locator(".import-flow-primary").click();
    await page.getByRole("button", { name: /Import as Public|公开导入/ }).click();
    await page.locator(".import-flow-dialog.is-progress").waitFor({ state: "visible" });
    phases.importProgress = await readImportDialog(page);
    if (!/Importing|正在导入/.test(phases.importProgress.title)) addFailure(failures, `${viewport.name}/import-progress: title is ${phases.importProgress.title}`);
    if (phases.importProgress.ariaBusy !== "true" || !phases.importProgress.progress) addFailure(failures, `${viewport.name}/import-progress: busy/progress semantics are missing`);
    if (importRequests.length !== 1 || importRequests[0]?.visibility !== "public") {
      addFailure(failures, `${viewport.name}/import-progress: request is ${JSON.stringify(importRequests)}`);
    }
    await page.keyboard.press("Escape");
    await page.mouse.click(2, 2);
    if (!await page.locator(".import-flow-dialog.is-progress").count()) addFailure(failures, `${viewport.name}/import-progress: Escape/backdrop closed an active import`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-import-progress.png`), fullPage: false });

    await page.locator(".import-flow-dialog.is-success").waitFor({ state: "visible", timeout: 3_000 });
    phases.importSuccess = await readImportDialog(page);
    if (!/Import Successful|导入成功/.test(phases.importSuccess.title)) addFailure(failures, `${viewport.name}/import-success: title is ${phases.importSuccess.title}`);
    const viewAction = phases.importSuccess.actions.find((action) => /View Episode|查看节目/.test(action.text));
    if (viewAction?.href !== "/dashboard/episodes/639") addFailure(failures, `${viewport.name}/import-success: View Episode href is ${viewAction?.href}`);
    if (!phases.importSuccess.actions.some((action) => /Go to Library|前往资料库/.test(action.text))) addFailure(failures, `${viewport.name}/import-success: Go to Library is missing`);
    if (!phases.importSuccess.actions.some((action) => /Close|关闭/.test(action.text))) addFailure(failures, `${viewport.name}/import-success: Close is missing`);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-import-success.png`), fullPage: false });
    await page.getByRole("button", { name: /Go to Library|前往资料库/ }).click();
    await page.waitForURL((value) => value.pathname === "/dashboard/episodes" && value.searchParams.get("view") === "imports", { timeout: 5_000 });
    phases.libraryHref = new URL(page.url()).pathname + new URL(page.url()).search;
  } catch (error) {
    addFailure(failures, `${viewport.name}/runtime: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await context.close();
  }
  return { viewport: viewport.name, failures, phases, importRequests };
}

async function runPrivateFailureScenario(browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    hasTouch: true,
    isMobile: true,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const failures = [];
  const requests = [];
  await page.route("**/api/podcasts/import", async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ job_id: "import-flow-private-failure", status: "PENDING" }),
    });
  });
  await page.route("**/api/jobs/import-flow-private-failure", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      job_id: "import-flow-private-failure",
      status: "FAILED",
      stage: "metadata",
      progress: 18,
      error_message: "The public source could not be resolved.",
    }),
  }));
  let failed = null;
  try {
    await page.addInitScript(() => {
      localStorage.setItem("shengzhi-theme", "light");
      localStorage.setItem("shengzhi-youtube-video-visible", "false");
    });
    await page.goto(new URL("/dashboard/home", baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    await page.locator(".home-search-import").click();
    await page.locator(".add-content-input-row input").fill("https://example.com/private-feed.xml");
    await page.locator(".add-submit-button").click();
    await page.getByRole("radio", { name: /Private|私有/ }).click();
    await page.locator(".import-flow-dialog").getByRole("button", { name: /^Import$|^导入$/ }).click();
    await page.locator(".import-flow-dialog.is-progress").waitFor({ state: "visible" });
    if (await page.locator(".import-flow-dialog.is-confirm-public").count()) addFailure(failures, "private-failure: Private import incorrectly opened public confirmation");
    await page.locator(".import-flow-dialog.is-failed").waitFor({ state: "visible", timeout: 3_000 });
    failed = await readImportDialog(page);
    if (requests.length !== 1 || requests[0]?.visibility !== "private") addFailure(failures, `private-failure: request is ${JSON.stringify(requests)}`);
    if (!/Import Failed|导入失败/.test(failed.title)) addFailure(failures, `private-failure: title is ${failed.title}`);
    if (!await page.getByText("The public source could not be resolved.").count()) addFailure(failures, "private-failure: real error message is missing");
    if (!failed.actions.some((action) => /Try Again|重试/.test(action.text)) || !failed.actions.some((action) => /Close|关闭/.test(action.text))) {
      addFailure(failures, "private-failure: recovery actions are incomplete");
    }
    await page.screenshot({ path: join(outputDir, "phone-390-import-failed.png"), fullPage: false });
    await page.getByRole("button", { name: /Try Again|重试/ }).click();
    if (!await page.locator(".import-flow-dialog.is-visibility").count()) addFailure(failures, "private-failure: Try Again did not return to visibility");
    if (requests.length !== 1) addFailure(failures, "private-failure: Try Again emitted a second request before confirmation");
    await page.getByRole("button", { name: /Cancel|取消/ }).click();
  } catch (error) {
    addFailure(failures, `private-failure/runtime: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await context.close();
  }
  return { viewport: "phone-390-private-failure", failures, requests, failed };
}

mkdirSync(outputDir, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  channel: process.env.UI_LAB_BROWSER_CHANNEL || "chrome",
});
const results = [];
let privateFailure;
try {
  for (const viewport of viewports) results.push(await runViewport(browser, viewport));
  privateFailure = await runPrivateFailureScenario(browser);
} finally {
  await browser.close();
}

const failures = [...results.flatMap((result) => result.failures), ...(privateFailure?.failures || [])];
const report = {
  generatedAt: new Date().toISOString(),
  baseUrl,
  passed: failures.length === 0,
  scenarios: results.length,
  failures,
  results,
  privateFailure,
};
writeFileSync(join(outputDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);

if (failures.length) {
  console.error(`Home add-content matrix failed with ${failures.length} issue(s).`);
  failures.forEach((failure) => console.error(`- ${failure}`));
  console.error(`Report: ${join(outputDir, "report.json")}`);
  process.exitCode = 1;
} else {
  console.log(`Home add-content matrix passed ${results.length}/${results.length} scenarios.`);
  console.log(`Report: ${join(outputDir, "report.json")}`);
}
