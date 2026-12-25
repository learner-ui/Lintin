#!/usr/bin/env node

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const scriptDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const labRoot = resolve(scriptDir, "..");
const artifactRoot = join(labRoot, "artifacts");
const baseUrl = process.env.UI_LAB_BASE_URL || "http://localhost:3000";
if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseUrl).hostname)) throw new Error("Clip creation checks require the local server.");
const episodeId = Number(process.env.UI_LAB_EPISODE_ID || 4402);
const viewports = [
  { name: "phone-320", width: 320, height: 700, gesture: "touch-long-press" },
  { name: "phone-390", width: 390, height: 844, gesture: "touch-tap" },
  { name: "tablet-768", width: 768, height: 1024, gesture: "mouse-drag" },
  { name: "desktop-1024", width: 1024, height: 768, gesture: "mouse-click" },
  { name: "desktop-1440", width: 1440, height: 900, gesture: "mouse-drag" },
].filter(viewport => !process.env.UI_LAB_WIDTH || viewport.width === Number(process.env.UI_LAB_WIDTH));
const outputDir = join(artifactRoot, `${new Date().toISOString().replace(/[:.]/g, "-")}-clip-create-matrix`);

async function fetchJson(path, options) {
  const response = await fetch(new URL(path, baseUrl), options);
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`${options?.method || "GET"} ${path} returned HTTP ${response.status}: ${JSON.stringify(payload)}`);
  return payload;
}

async function settle(page) {
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await page.waitForTimeout(180);
}

function fail(failures, message) {
  failures.push(message);
}

async function readSelectionState(page) {
  return page.evaluate(() => {
    const actions = document.querySelector(".transcript-sentence-actions");
    const rect = actions?.getBoundingClientRect();
    return {
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      selection: window.getSelection()?.toString() || "",
      selectedIds: [...document.querySelectorAll("[data-transcript-id].selected")].map((node) => Number(node.getAttribute("data-transcript-id"))),
      actions: rect ? { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height } : null,
    };
  });
}

async function readClipMedia(page) {
  return page.evaluate(() => {
    const audio = document.querySelectorAll("audio")[1];
    if (!audio) return null;
    return {
      src: audio.currentSrc || audio.src,
      readyState: audio.readyState,
      duration: Number.isFinite(audio.duration) ? audio.duration : null,
      paused: audio.paused,
      errorCode: audio.error?.code || null,
    };
  });
}

async function waitForClipMedia(page, expectedPaused = false) {
  await page.waitForFunction((paused) => {
    const audio = document.querySelectorAll("audio")[1];
    return Boolean(audio && audio.readyState >= 1 && Number.isFinite(audio.duration) && audio.duration > 0 && audio.paused === paused);
  }, expectedPaused, { timeout: 10_000 });
}

async function selectWithGesture(page, context, gesture) {
  const sentence = page.locator("[data-transcript-id]").first();
  await sentence.waitFor({ state: "visible", timeout: 8_000 });
  await sentence.scrollIntoViewIfNeeded();
  const first = await sentence.boundingBox();
  if (!first) throw new Error("First transcript sentence has no hit box.");
  if (gesture === "touch-long-press" || gesture === "touch-tap") {
    const x = first.x + first.width / 2;
    const y = first.y + first.height / 2;
    if (gesture === "touch-tap") {
      await page.touchscreen.tap(x, y);
      return { first, gesture };
    }
    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ id: 1, x, y, radiusX: 1, radiusY: 1, force: 1 }],
    });
    await page.waitForTimeout(650);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    return { first, gesture };
  }
  if (gesture === "mouse-click") {
    await sentence.click();
    return { first, gesture };
  }
  const third = page.locator("[data-transcript-id]").nth(2);
  await third.waitFor({ state: "visible", timeout: 8_000 });
  const last = await third.boundingBox();
  if (!last) throw new Error("Third transcript sentence has no hit box.");
  // Inline rects can extend underneath the floating transcript tool rail.
  // Finish on visible text, not the rail at the far-right edge of that rect.
  const endX = last.x + last.width / 2;
  const endY = last.y + last.height / 2;
  const hit = await page.evaluate(({ edgeX, endX, endY }) => {
    const label = e => ({ tag: e?.tagName, className: e?.getAttribute('class'), sentence: e?.closest('[data-transcript-id]')?.getAttribute('data-transcript-id') });
    return { edge: label(document.elementFromPoint(edgeX, endY)), text: label(document.elementFromPoint(endX, endY)) };
  }, { edgeX: last.x + last.width - 4, endX, endY });
  if (hit.text.sentence !== await third.getAttribute('data-transcript-id')) throw new Error("Drag endpoint is obscured instead of hitting transcript text");
  await page.mouse.move(first.x + 4, first.y + first.height / 2);
  await page.mouse.down();
  await page.mouse.move(endX, endY, { steps: 18 });
  await page.mouse.up();
  return { first, last, gesture, hit };
}

async function clipAudioPreflight(clipId) {
  const response = await fetch(new URL(`/api/clips/${clipId}/audio`, baseUrl));
  const contentType = response.headers.get("content-type") || "";
  const bytes = new Uint8Array(await response.arrayBuffer());
  return { status: response.status, contentType, bytes: bytes.byteLength };
}

async function runScenario(browser, viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    hasTouch: viewport.gesture.startsWith("touch"),
    isMobile: viewport.gesture.startsWith("touch"),
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const failures = [];
  const phases = {};
  let createdId = null;
  let creating = false;
  const existing = new Set((await fetchJson("/api/clips")).map(clip => clip.id));
  const detail = await fetchJson(`/api/episodes/${episodeId}?include_related=false`);
  const unexpected = [];
  await context.route("**/api/**", async route => {
    const request = route.request(), { pathname } = new URL(request.url());
    if (request.method() === "GET") return route.continue();
    if (request.method() === "POST" && pathname === "/api/clips" && !createdId && !creating) {
      const payload = request.postDataJSON();
      if (payload.episode_id !== episodeId) { unexpected.push(pathname); return route.abort(); }
      creating = true;
      const response = await route.fetch();
      if (response.ok()) {
        const clip = await response.json();
        if (existing.has(clip.id) || clip.episode_id !== episodeId) throw new Error("Created clip identity is not owned by this test");
        // Capture ownership before forwarding: even a lost browser response can be cleaned up.
        createdId = clip.id;
      }
      return route.fulfill({ response });
    }
    if (request.method() === "DELETE" && createdId && pathname === `/api/clips/${createdId}`) return route.continue();
    if (request.method() === "PUT" && /^\/api\/episodes\/\d+\/state$/.test(pathname)) return route.fulfill({ json: { is_read: true } });
    unexpected.push(`${request.method()} ${pathname}`); return route.abort();
  });
  try {
    await page.goto(new URL(`/dashboard/episodes/${episodeId}?tab=transcript`, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    await settle(page);
    phases.gesture = await selectWithGesture(page, context, viewport.gesture);
    await page.waitForSelector(".transcript-sentence-actions", { state: "visible", timeout: 5_000 });
    phases.selection = await readSelectionState(page);
    if (!phases.selection.selection) fail(failures, `${viewport.name}/selection: native selection is empty`);
    if (!phases.selection.actions) fail(failures, `${viewport.name}/selection: sentence action bar is missing`);
    if (phases.selection.overflow > 0.5) fail(failures, `${viewport.name}/selection: horizontal overflow ${phases.selection.overflow}px`);
    if (phases.selection.actions && (
      phases.selection.actions.x < -0.5
      || phases.selection.actions.right > viewport.width + 0.5
      || phases.selection.actions.height <= 0
    )) fail(failures, `${viewport.name}/selection: action bar is outside viewport`);
    if (viewport.gesture === "mouse-drag" && phases.selection.selectedIds.length < 2) {
      fail(failures, `${viewport.name}/selection: drag did not select multiple sentences`);
    }

    const createResponsePromise = page.waitForResponse(
      (response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/clips",
      { timeout: 30_000 },
    );
    await page.locator(".transcript-sentence-actions button").filter({ hasText: "片段" }).click();
    const createResponse = await createResponsePromise;
    if (!createResponse.ok()) throw new Error(`UI Clip create returned HTTP ${createResponse.status()}.`);
    const created = await createResponse.json();
    createdId = created.id;
    phases.created = {
      id: created.id,
      startSeconds: created.start_seconds,
      endSeconds: created.end_seconds,
      status: created.status,
      title: created.title,
    };
    if (created.status !== "SUCCEEDED") fail(failures, `${viewport.name}/created: status is ${created.status}`);
    if (!(created.end_seconds > created.start_seconds)) fail(failures, `${viewport.name}/created: range is not positive`);
    const selected = detail.sentences.filter(sentence => phases.selection.selectedIds.includes(sentence.id));
    if (!selected.length) throw new Error("Selection has no matching source evidence");
    const expectedStart = Math.min(...selected.map(sentence => sentence.start_seconds));
    const expectedEnd = Math.max(expectedStart + .5, ...selected.map(sentence => sentence.end_seconds));
    if (Math.abs(created.start_seconds - expectedStart) > .01 || Math.abs(created.end_seconds - expectedEnd) > .01) fail(failures, `${viewport.name}/created: audio range differs from the selected source sentences`);
    const summary = await fetchJson(`/api/clips/${created.id}/summary`);
    if (summary.status !== "NOT_STARTED") fail(failures, `${viewport.name}/created: creating audio unexpectedly generated a summary`);
    const listed = await fetchJson("/api/clips");
    if (!listed.some((item) => item.id === created.id && item.status === "SUCCEEDED")) fail(failures, `${viewport.name}/created: Clip is missing from the library list`);
    phases.audio = await clipAudioPreflight(created.id);
    if (phases.audio.status !== 200 || !phases.audio.contentType.startsWith("audio/") || phases.audio.bytes <= 0) {
      fail(failures, `${viewport.name}/audio: Clip audio is not a non-empty audio response`);
    }

    await page.locator(".workspace-tabs button").filter({ hasText: "片段" }).click();
    // Identify the freshly created card by its stable clip id.  Titles are not
    // unique (the fixture excerpt can contain the same text), so text-based
    // filtering may keep pointing at an older card after deletion.
    const createdLink = page.locator(`.episode-clip-card-link[href="/dashboard/clips/${created.id}"]`);
    const card = page.locator(".episode-clip-card").filter({ has: createdLink });
    await card.waitFor({ state: "visible", timeout: 8_000 });
    phases.card = { rect: await card.boundingBox(), count: await page.locator(".episode-clip-card").count() };
    if (phases.card.rect && (phases.card.rect.x < -0.5 || phases.card.rect.x + phases.card.rect.width > viewport.width + 0.5)) fail(failures, `${viewport.name}/card: card exceeds viewport`);

    await card.locator(".episode-clip-more").click();
    await page.locator(".episode-clip-dialog").waitFor({ state: "visible", timeout: 5_000 });
    await page.getByRole("dialog", { name: "片段操作", exact: true }).getByRole("button", { name: "播放", exact: true }).click();
    await page.locator(".clip-review-player").waitFor({ state: "visible", timeout: 8_000 });
    await waitForClipMedia(page, false);
    phases.playback = await readClipMedia(page);
    phases.reviewRect = await page.locator(".clip-review-player").evaluate((element) => ({
      rect: element.getBoundingClientRect().toJSON(),
      footer: element.querySelector(".clip-review-footer button")?.getBoundingClientRect().toJSON(),
      styles: { position: getComputedStyle(element).position, zIndex: getComputedStyle(element).zIndex, overflow: getComputedStyle(element).overflow },
    }));
    if (!phases.playback || phases.playback.paused || phases.playback.readyState < 1 || !(phases.playback.duration > 0)) {
      fail(failures, `${viewport.name}/playback: created Clip did not really play`);
    }
    await page.locator(".clip-review-footer button").click();
    await page.locator(".clip-review-player").waitFor({ state: "hidden", timeout: 8_000 });

    await card.locator(".episode-clip-more").click();
    await page.locator(".episode-clip-dialog").waitFor({ state: "visible", timeout: 5_000 });
    await page.getByRole("dialog", { name: "片段操作", exact: true }).getByRole("button", { name: "删除片段", exact: true }).click();
    const deleteResponsePromise = page.waitForResponse(
      (response) => response.request().method() === "DELETE" && new URL(response.url()).pathname === `/api/clips/${created.id}`,
      { timeout: 15_000 },
    );
    await page.getByRole("alertdialog", { name: "删除片段", exact: true }).getByRole("button", { name: "删除", exact: true }).click();
    const deleteResponse = await deleteResponsePromise;
    if (!deleteResponse.ok()) throw new Error(`UI Clip delete returned HTTP ${deleteResponse.status()}.`);
    await card.waitFor({ state: "detached", timeout: 8_000 });
    const afterDelete = await fetch(new URL(`/api/clips/${created.id}/audio`, baseUrl));
    phases.deleted = { audioStatus: afterDelete.status, listed: (await fetchJson("/api/clips")).some((item) => item.id === created.id) };
    if (phases.deleted.audioStatus !== 404 || phases.deleted.listed) fail(failures, `${viewport.name}/delete: deleted Clip remains addressable`);
    createdId = null;
    if (unexpected.length) fail(failures, `${viewport.name}: unexpected writes ${unexpected.join(", ")}`);
  } catch (error) {
    fail(failures, `${viewport.name}: ${error instanceof Error ? error.message : String(error)}`);
    phases.failureSelection = await readSelectionState(page).catch(() => null);
    await page.screenshot({ path: join(outputDir, `${viewport.name}-failure.png`) }).catch(() => {});
  } finally {
    if (createdId && !existing.has(createdId)) {
      const result = await fetch(new URL(`/api/clips/${createdId}`, baseUrl), { method: "DELETE" });
      if (!result.ok && result.status !== 404) fail(failures, `${viewport.name}: cleanup failed for owned clip ${createdId}: ${result.status}`);
    }
    await context.close();
  }
  return { viewport, phases, failures };
}

async function main() {
  mkdirSync(outputDir, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.UI_LAB_BROWSER_CHANNEL || "chrome", headless: true });
  const results = [];
  try {
    for (const viewport of viewports) results.push(await runScenario(browser, viewport));
  } finally {
    await browser.close();
  }
  const failures = results.flatMap((result) => result.failures);
  const report = {
    generatedAt: new Date().toISOString(),
    baseUrl,
    episodeId,
    viewports,
    summary: {
      scenarios: results.length,
      passed: results.filter((result) => !result.failures.length).length,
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
