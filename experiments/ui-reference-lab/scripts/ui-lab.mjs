#!/usr/bin/env node

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pixelmatch from "pixelmatch";
import { chromium } from "playwright";
import { PNG } from "pngjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const labRoot = resolve(scriptDir, "..");
const artifactRoot = join(labRoot, "artifacts");
const viewportOrder = ["phone", "tablet", "desktop"];
const viewportDefinitions = {
  phone: { width: 390, height: 844 },
  tablet: { width: 820, height: 1180 },
  desktop: { width: 1440, height: 1000 },
};
const inspectedStyleProperties = [
  "position",
  "display",
  "visibility",
  "opacity",
  "top",
  "right",
  "bottom",
  "left",
  "z-index",
  "width",
  "height",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "letter-spacing",
  "color",
  "background-color",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "border-radius",
  "box-shadow",
  "transform",
  "transition-duration",
  "transition-timing-function",
];

function parseArgs(tokens) {
  const parsed = { _: [] };
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token.startsWith("--")) {
      parsed._.push(token);
      continue;
    }
    const key = token.slice(2);
    const next = tokens[index + 1];
    if (next === undefined || next.startsWith("--")) {
      parsed[key] = true;
      continue;
    }
    parsed[key] = next;
    index += 1;
  }
  return parsed;
}

function requireArg(args, key) {
  if (!args[key] || args[key] === true) {
    throw new Error(`Missing required argument --${key}`);
  }
  return String(args[key]);
}

function localUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Invalid URL: ${value}`);
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error(`Only http(s) URLs are supported: ${value}`);
  }
  const allowedHosts = new Set(["localhost", "127.0.0.1", "::1"]);
  if (!allowedHosts.has(url.hostname)) {
    throw new Error(
      `External capture is disabled (${url.hostname}). Use the authorized Browser skill for signed-in references.`,
    );
  }
  return url.toString();
}

function slug(value) {
  return String(value || "ui-run")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
    .replace(/^-+|-+$/g, "") || "ui-run";
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function createUniqueDirectory(preferred) {
  const base = resolve(preferred || join(artifactRoot, `${timestamp()}-ui-run`));
  let candidate = base;
  let suffix = 1;
  while (existsSync(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  mkdirSync(candidate, { recursive: true });
  return candidate;
}

function selectedViewports(value) {
  const names = value
    ? String(value)
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
    : viewportOrder;
  for (const name of names) {
    if (!viewportDefinitions[name]) {
      throw new Error(`Unknown viewport '${name}'. Use phone,tablet,desktop.`);
    }
  }
  return names;
}

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function launchBrowser() {
  const channel = process.env.UI_LAB_BROWSER_CHANNEL || "chrome";
  try {
    return await chromium.launch({ channel, headless: true });
  } catch (error) {
    throw new Error(
      `Unable to launch local browser channel '${channel}'. Install Chrome or set UI_LAB_BROWSER_CHANNEL to an existing local channel. The UI lab will not download a browser automatically. ${error.message}`,
    );
  }
}

async function settlePage(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
  await page.waitForLoadState("load", { timeout: 10_000 }).catch(() => {});
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await Promise.all(
      [...document.images]
        .filter((image) => !image.complete)
        .map(
          (image) =>
            new Promise((done) => {
              image.addEventListener("load", done, { once: true });
              image.addEventListener("error", done, { once: true });
            }),
        ),
    );
  });

  let stableSamples = 0;
  let previousHeight = -1;
  for (let attempt = 0; attempt < 12 && stableSamples < 3; attempt += 1) {
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    stableSamples = height === previousHeight ? stableSamples + 1 : 0;
    previousHeight = height;
    await page.waitForTimeout(150);
  }
}

async function freezePage(page) {
  await page.addStyleTag({
    content: `
      *, *::before, *::after {
        animation-delay: 0s !important;
        animation-duration: 0s !important;
        caret-color: transparent !important;
        scroll-behavior: auto !important;
        transition-delay: 0s !important;
        transition-duration: 0s !important;
      }
    `,
  });
  await page.evaluate(() => {
    document.querySelectorAll("video, audio").forEach((media) => media.pause());
  });
  await page.waitForTimeout(100);
}

function imageMetadata(path) {
  const png = PNG.sync.read(readFileSync(path));
  return { width: png.width, height: png.height, sha256: sha256(path) };
}

async function capture(args) {
  const url = localUrl(requireArg(args, "url"));
  const name = slug(args.name || "capture");
  const viewports = selectedViewports(args.viewports);
  const output = createUniqueDirectory(
    args.output || join(artifactRoot, `${timestamp()}-${name}`),
  );
  const browser = await launchBrowser();
  const captures = [];
  try {
    for (const viewportName of viewports) {
      const viewport = viewportDefinitions[viewportName];
      const context = await browser.newContext({
        viewport,
        deviceScaleFactor: 1,
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      await settlePage(page, url);
      await freezePage(page);
      const path = join(output, `${name}-${viewportName}.png`);
      if (args.selector) {
        const locator = page.locator(String(args.selector)).first();
        await locator.waitFor({ state: "visible", timeout: 10_000 });
        await locator.screenshot({ path, animations: "disabled" });
      } else {
        await page.screenshot({ path, fullPage: true, animations: "disabled" });
      }
      captures.push({
        viewport: viewportName,
        viewportSize: viewport,
        file: basename(path),
        ...imageMetadata(path),
      });
      await context.close();
    }
  } finally {
    await browser.close();
  }
  const manifest = {
    schemaVersion: 1,
    command: "capture",
    createdAt: new Date().toISOString(),
    url,
    selector: args.selector || null,
    captures,
  };
  writeJson(join(output, "manifest.json"), manifest);
  console.log(JSON.stringify({ output, captures }, null, 2));
}

function readSelectorSpec(value) {
  const path = resolve(value);
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(parsed.selectors) || parsed.selectors.length === 0) {
    throw new Error("Selector file must contain a non-empty selectors array.");
  }
  return parsed.selectors.map((item) => {
    if (!item.name || !item.selector) {
      throw new Error("Each selector entry needs name and selector values.");
    }
    return {
      name: String(item.name),
      selector: String(item.selector),
      states: Array.isArray(item.states) ? item.states.map(String) : [],
    };
  });
}

async function inspectElement(locator) {
  return locator.evaluate((element, properties) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const styles = Object.fromEntries(properties.map((property) => [property, style.getPropertyValue(property)]));
    return {
      tagName: element.tagName.toLowerCase(),
      text: (element.textContent || "").trim().replace(/\s+/g, " ").slice(0, 500),
      rect: {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        left: rect.left,
      },
      attributes: {
        role: element.getAttribute("role"),
        ariaLabel: element.getAttribute("aria-label"),
        ariaExpanded: element.getAttribute("aria-expanded"),
        ariaPressed: element.getAttribute("aria-pressed"),
        tabIndex: element.getAttribute("tabindex"),
      },
      styles,
    };
  }, inspectedStyleProperties);
}

function changedStyles(before, after) {
  return Object.fromEntries(
    Object.keys(before).flatMap((key) =>
      before[key] === after[key] ? [] : [[key, { before: before[key], after: after[key] }]],
    ),
  );
}

async function inspect(args) {
  const url = localUrl(requireArg(args, "url"));
  const selectors = readSelectorSpec(requireArg(args, "selectors"));
  const name = slug(args.name || "inspection");
  const viewports = selectedViewports(args.viewports);
  const output = createUniqueDirectory(
    args.output || join(artifactRoot, `${timestamp()}-${name}`),
  );
  const browser = await launchBrowser();
  const results = [];
  try {
    for (const viewportName of viewports) {
      const context = await browser.newContext({
        viewport: viewportDefinitions[viewportName],
        deviceScaleFactor: 1,
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      await settlePage(page, url);
      for (const entry of selectors) {
        const locator = page.locator(entry.selector).first();
        const count = await locator.count();
        if (count === 0) {
          results.push({ viewport: viewportName, ...entry, found: false });
          continue;
        }
        const visible = await locator.isVisible();
        const baseline = await inspectElement(locator);
        const states = {};
        for (const state of entry.states) {
          if (state === "hover" && visible) {
            await locator.hover();
          } else if (state === "focus" && visible) {
            await locator.focus();
          } else {
            states[state] = { supported: false };
            continue;
          }
          await page.waitForTimeout(50);
          const stateValue = await inspectElement(locator);
          states[state] = {
            supported: true,
            changedStyles: changedStyles(baseline.styles, stateValue.styles),
            value: stateValue,
          };
          await page.mouse.move(0, 0);
          await page.evaluate(() => document.activeElement?.blur());
        }
        results.push({
          viewport: viewportName,
          viewportSize: viewportDefinitions[viewportName],
          ...entry,
          found: true,
          visible,
          baseline,
          states,
        });
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
  const report = {
    schemaVersion: 1,
    command: "inspect",
    createdAt: new Date().toISOString(),
    url,
    selectorsSource: resolve(requireArg(args, "selectors")),
    results,
  };
  const reportPath = join(output, "inspection.json");
  writeJson(reportPath, report);
  console.log(JSON.stringify({ output, report: reportPath, inspected: results.length }, null, 2));
}

function findViewportImage(directory, viewportName) {
  const files = readdirSync(directory).filter(
    (file) => file.endsWith(`-${viewportName}.png`) && statSync(join(directory, file)).isFile(),
  );
  if (files.length !== 1) {
    throw new Error(
      `Expected exactly one *-${viewportName}.png in ${directory}, found ${files.length}.`,
    );
  }
  return join(directory, files[0]);
}

function whiteCanvas(width, height) {
  const png = new PNG({ width, height });
  for (let index = 0; index < png.data.length; index += 4) {
    png.data[index] = 255;
    png.data[index + 1] = 255;
    png.data[index + 2] = 255;
    png.data[index + 3] = 255;
  }
  return png;
}

function placeImage(source, canvas) {
  PNG.bitblt(source, canvas, 0, 0, source.width, source.height, 0, 0);
}

function comparePair(referencePath, candidatePath, diffPath) {
  const reference = PNG.sync.read(readFileSync(referencePath));
  const candidate = PNG.sync.read(readFileSync(candidatePath));
  const width = Math.max(reference.width, candidate.width);
  const height = Math.max(reference.height, candidate.height);
  const referenceCanvas = whiteCanvas(width, height);
  const candidateCanvas = whiteCanvas(width, height);
  const diff = whiteCanvas(width, height);
  placeImage(reference, referenceCanvas);
  placeImage(candidate, candidateCanvas);
  const mismatchPixels = pixelmatch(
    referenceCanvas.data,
    candidateCanvas.data,
    diff.data,
    width,
    height,
    { threshold: 0.1, includeAA: false },
  );
  writeFileSync(diffPath, PNG.sync.write(diff));
  const totalPixels = width * height;
  return {
    reference: {
      file: basename(referencePath),
      width: reference.width,
      height: reference.height,
      sha256: sha256(referencePath),
    },
    candidate: {
      file: basename(candidatePath),
      width: candidate.width,
      height: candidate.height,
      sha256: sha256(candidatePath),
    },
    canvas: { width, height },
    mismatchPixels,
    totalPixels,
    matchPercent: Number((((totalPixels - mismatchPixels) / totalPixels) * 100).toFixed(4)),
    diff: basename(diffPath),
  };
}

function compare(args) {
  const referenceDirectory = resolve(requireArg(args, "reference"));
  const candidateDirectory = resolve(requireArg(args, "candidate"));
  const viewports = selectedViewports(args.viewports);
  const name = slug(args.name || "diff");
  const output = createUniqueDirectory(
    args.output || join(artifactRoot, `${timestamp()}-${name}`),
  );
  const minMatch = args["min-match"] === undefined ? null : Number(args["min-match"]);
  if (minMatch !== null && (!Number.isFinite(minMatch) || minMatch < 0 || minMatch > 100)) {
    throw new Error("--min-match must be a number from 0 to 100.");
  }
  const results = viewports.map((viewportName) => {
    const referencePath = findViewportImage(referenceDirectory, viewportName);
    const candidatePath = findViewportImage(candidateDirectory, viewportName);
    return {
      viewport: viewportName,
      ...comparePair(referencePath, candidatePath, join(output, `diff-${viewportName}.png`)),
    };
  });
  const passed = minMatch === null || results.every((result) => result.matchPercent >= minMatch);
  const report = {
    schemaVersion: 1,
    command: "compare",
    createdAt: new Date().toISOString(),
    referenceDirectory,
    candidateDirectory,
    minMatch,
    passed,
    results,
  };
  const reportPath = join(output, "report.json");
  writeJson(reportPath, report);
  console.log(JSON.stringify({ output, report: reportPath, passed, results }, null, 2));
  if (!passed) process.exitCode = 2;
}

function solidPng(path, width, height, color) {
  const png = new PNG({ width, height });
  for (let index = 0; index < png.data.length; index += 4) {
    png.data[index] = color[0];
    png.data[index + 1] = color[1];
    png.data[index + 2] = color[2];
    png.data[index + 3] = 255;
  }
  writeFileSync(path, PNG.sync.write(png));
}

function selftest() {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "pnlab-ui-lab-"));
  try {
    const reference = join(temporaryDirectory, "reference.png");
    const identical = join(temporaryDirectory, "identical.png");
    const changed = join(temporaryDirectory, "changed.png");
    solidPng(reference, 20, 20, [255, 255, 255]);
    solidPng(identical, 20, 20, [255, 255, 255]);
    solidPng(changed, 20, 20, [0, 0, 0]);
    const exact = comparePair(reference, identical, join(temporaryDirectory, "exact-diff.png"));
    const different = comparePair(reference, changed, join(temporaryDirectory, "changed-diff.png"));
    if (exact.matchPercent !== 100 || different.matchPercent >= 100) {
      throw new Error("Pixel comparison self-test failed.");
    }
    let rejectedExternal = false;
    try {
      localUrl("https://example.com");
    } catch {
      rejectedExternal = true;
    }
    if (!rejectedExternal) throw new Error("External URL safety check failed.");
    console.log(
      JSON.stringify(
        {
          passed: true,
          exactMatchPercent: exact.matchPercent,
          changedMatchPercent: different.matchPercent,
          externalUrlRejected: true,
        },
        null,
        2,
      ),
    );
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function usage() {
  console.log(`Usage:
  ui-lab.mjs capture --url <local-url> [--name slug] [--selector css] [--output dir] [--viewports phone,tablet,desktop]
  ui-lab.mjs inspect --url <local-url> --selectors <selectors.json> [--name slug] [--output dir] [--viewports ...]
  ui-lab.mjs compare --reference <dir> --candidate <dir> [--min-match 95] [--output dir] [--viewports ...]
  ui-lab.mjs selftest`);
}

async function main() {
  const [command, ...tokens] = process.argv.slice(2);
  const args = parseArgs(tokens);
  if (command === "capture") await capture(args);
  else if (command === "inspect") await inspect(args);
  else if (command === "compare") compare(args);
  else if (command === "selftest") selftest();
  else {
    usage();
    if (command) process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`UI lab error: ${error.message}`);
  process.exitCode = 1;
});
