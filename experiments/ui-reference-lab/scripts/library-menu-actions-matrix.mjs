import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";

const base = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
if (!["localhost", "127.0.0.1"].includes(new URL(base).hostname)) throw new Error("Local fixture only");
const out = resolve("experiments/ui-reference-lab/artifacts", `${Date.now()}-library-menu-actions`);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const results = [];

for (const viewport of [
  { name: "phone-320", width: 320, height: 844 },
  { name: "phone-390", width: 390, height: 844 },
  { name: "tablet-768", width: 768, height: 844 },
  { name: "desktop-1024", width: 1024, height: 844 },
  { name: "desktop-1440", width: 1440, height: 844 },
]) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    isMobile: viewport.width < 640,
    hasTouch: viewport.width < 640,
  });
  await context.addInitScript(() => localStorage.setItem("shengzhi-locale", "en"));
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  const errors = [];
  const unexpected = [];
  const writes = [];
  const state = {
    inLibrary: { ready: true, read: true, completed: false },
  };
  const episodes = [
    {
      id: 99001,
      podcast_id: 1,
      title: "Processed read episode",
      podcast_title: "Fixture podcast",
      description: "Processed fixture",
      published_at: "2026-09-12T00:00:00Z",
      duration_seconds: 600,
      transcript_status: "succeeded",
      workspace_ready: true,
      is_read: 1,
      completed: 0,
      starred: 0,
      queued: 0,
      in_inbox: 1,
      play_position_seconds: 42,
    },
    {
      id: 99002,
      podcast_id: 1,
      title: "Unprocessed episode",
      podcast_title: "Fixture podcast",
      description: "Unprocessed fixture",
      published_at: "2026-09-11T00:00:00Z",
      duration_seconds: 300,
      transcript_status: "missing",
      workspace_ready: false,
      is_read: 0,
      completed: 0,
      starred: 0,
      queued: 0,
      in_inbox: 1,
      play_position_seconds: 0,
    },
  ];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.route((url) => ["http:", "https:"].includes(url.protocol) && url.origin !== new URL(base).origin, (route) => route.abort());
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const episode = episodes.find((item) => item.id === Number(url.pathname.split("/")[3]));
    if (url.pathname === "/api/episodes" && request.method() === "GET") {
      const view = url.searchParams.get("state");
      const visible = episodes.filter((item) => item.id !== 99001 || state.inLibrary.ready);
      if (view === "queued") return route.fulfill({ json: [episodes[0]] });
      return route.fulfill({ json: view === "inbox" ? visible.filter((item) => item.in_inbox) : view === "updates" ? visible : [] });
    }
    if (episode && url.pathname.endsWith("/library") && request.method() === "DELETE") {
      writes.push({ method: "DELETE", id: episode.id });
      state.inLibrary.ready = false;
      return route.fulfill({ json: { removed: true } });
    }
    if (episode && url.pathname.endsWith("/state") && request.method() === "PUT") {
      writes.push({ method: "PUT", id: episode.id, ...request.postDataJSON() });
      return route.fulfill({ json: { ...episode, ...request.postDataJSON() } });
    }
    if (["/api/lists", "/api/clips", "/api/ai/providers", "/api/asr/providers"].includes(url.pathname)) return route.fulfill({ json: [] });
    unexpected.push(`${request.method()} ${url.pathname}`);
    return route.fulfill({ status: 409, json: { detail: "Blocked fixture request" } });
  });
  try {
    await page.goto(`${base}/dashboard/episodes?view=updates`);
    const rows = page.locator(".library-episode-row");
    await rows.first().waitFor();
    await rows.first().getByRole("button", { name: /More actions/ }).click();
    await page.getByRole("dialog").waitFor({ state: "visible" });
    await page.getByRole("dialog").evaluate(async (dialog) => {
      await Promise.all(dialog.getAnimations().map((animation) => animation.finished));
    });
    assert.equal(await page.getByRole("button", { name: "Export", exact: true }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "Mark Unread", exact: true }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "Remove from Library", exact: true }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "Play Next", exact: true }).isDisabled(), false);
    assert.equal(await page.getByRole("button", { name: "Play Next", exact: true }).evaluate((element) => getComputedStyle(element).color), "rgb(138, 132, 146)");
    const menu = await page.getByRole("dialog").boundingBox();
    const expectedHeight = viewport.width < 1024 ? 618 : 602;
    assert.equal(Math.round(menu.height), expectedHeight);
    await page.getByRole("button", { name: "Close", exact: true }).click();

    await page.getByRole("tab", { name: "Inbox", exact: true }).click();
    await rows.first().waitFor();
    await rows.first().getByRole("button", { name: /More actions/ }).click();
    await page.getByRole("dialog").waitFor({ state: "visible" });
    await page.getByRole("dialog").evaluate(async (dialog) => {
      await Promise.all(dialog.getAnimations().map((animation) => animation.finished));
    });
    assert.equal(await page.getByRole("button", { name: "Export", exact: true }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "Mark Unread", exact: true }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "Remove from Library", exact: true }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Play Next", exact: true }).isDisabled(), false);
    assert.equal(await page.getByRole("button", { name: "Play Next", exact: true }).evaluate((element) => getComputedStyle(element).color), "rgb(138, 132, 146)");
    await page.getByRole("button", { name: "Close", exact: true }).click();

    await page.getByRole("tab", { name: "Updates", exact: true }).click();
    await rows.first().waitFor();
    await rows.first().getByRole("button", { name: /More actions/ }).click();
    await page.getByRole("dialog").waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Remove from Library", exact: true }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.locator(".library-episode-row").first().waitFor();
    assert.equal(await page.locator(".library-episode-row").count(), 1);
    await page.locator(".library-episode-row").first().getByRole("button", { name: /More actions/ }).click();
    await page.getByRole("dialog").waitFor({ state: "visible" });
    assert.equal(await page.getByRole("link", { name: "AI Process", exact: true }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "Export", exact: true }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Mark Unread", exact: true }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Remove from Library", exact: true }).count(), 1);
    await page.getByRole("button", { name: "Close", exact: true }).click();
    assert.deepEqual(writes, [{ method: "DELETE", id: 99001 }]);
    assert.deepEqual(errors, []);
    assert.deepEqual(unexpected, []);
    results.push({ viewport: viewport.name, passed: true, menu, writes });
  } catch (error) {
    results.push({ viewport: viewport.name, passed: false, error: String(error), errors, unexpected, writes });
  }
  await context.close();
}

await browser.close();
writeFileSync(resolve(out, "report.json"), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results));
console.log(out);
if (results.some((result) => !result.passed)) process.exitCode = 1;
