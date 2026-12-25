import assert from "node:assert/strict";
import { chromium } from "playwright";

// Local-only regression: never attach to the user's signed-in browser profile.
const origin = "http://127.0.0.1:3000";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const failures = [];
let resources = 0;
try {
  for (const width of [390, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: width === 390, isMobile: width === 390 });
    const page = await context.newPage();
    await page.route("**/*", (route) => {
      const request = route.request();
      return request.method() === "GET" && new URL(request.url()).origin === origin ? route.continue() : route.abort();
    });
    page.on("pageerror", (error) => failures.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && /hydration|hydrating|server rendered/i.test(message.text())) failures.push(message.text());
    });
    page.on("response", (response) => {
      if (!response.url().startsWith(`${origin}/_next/static/`)) return;
      resources += 1;
      if (response.status() >= 400) failures.push(`${response.status()} ${response.url()}`);
    });
    for (let round = 0; round < 3; round += 1) {
      await page.goto(`${origin}/dashboard/home`, { waitUntil: "domcontentloaded" });
      const entry = page.locator(".home-search-entry");
      if (width === 390) await entry.tap();
      else await entry.click();
      await page.waitForURL("**/dashboard/new");
      // Visible SSR inputs precede hydration. Wait for the page's focus effect
      // and a React-driven state change before reload/back navigation.
      await page.waitForFunction(() => document.activeElement?.matches(".add-content-workbench input"));
      await page.locator("input").fill("preview");
      await page.locator(".add-submit-button:not(:disabled)").waitFor();
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => document.activeElement?.matches(".add-content-workbench input"));
      await page.locator("input").fill("reload");
      await page.locator(".add-submit-button:not(:disabled)").waitFor();
      await page.goBack({ waitUntil: "domcontentloaded" });
      await page.locator(".home-search-entry").waitFor();
    }
    await context.close();
    console.log(`${width}px: navigation, hydration and reload passed`);
  }
  assert.ok(resources > 0, "No static resources observed");
  assert.deepEqual(failures, []);
  console.log(`PASS: ${resources} static responses, zero resource/hydration failures`);
} finally {
  await browser.close();
}
