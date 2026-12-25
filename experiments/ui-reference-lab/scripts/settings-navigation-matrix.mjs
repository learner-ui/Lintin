import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";

const base = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
assert.ok(["localhost", "127.0.0.1"].includes(new URL(base).hostname));
const output = new URL(`../artifacts/${new Date().toISOString().replace(/[:.]/g, "-")}-settings-navigation/`, import.meta.url);
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const results = [];
try {
  for (const [width, height] of [[320,720],[390,844],[768,900],[1024,900],[1440,1000]]) {
    const context = await browser.newContext({ viewport: { width, height }, isMobile: width < 900, hasTouch: width < 900 });
    const page = await context.newPage();
    const mutations = [];
    page.on("request", request => { if (request.url().includes("/api/") && request.method() !== "GET") mutations.push(request.url()); });
    await page.goto(`${base}/dashboard/billing`);
    await page.locator('.billing-account-actions a[href="/dashboard/settings"]').click();
    await page.waitForURL(url => url.pathname === "/dashboard/settings" && !url.search);
    if (width < 900) {
      assert.equal(await page.locator(".settings-mobile-index").isVisible(), true, "Billing Settings must open the category index");
      assert.equal(await page.locator(".settings-account-profile").count(), 0, "Billing Settings must not open Account");
    }
    await page.goto(`${base}/dashboard/settings`);
    if (width < 900) {
      const links = await page.locator(".mobile-nav a").evaluateAll(elements => elements.map(e => e.getBoundingClientRect().toJSON()));
      assert.equal(links.length, 4);
      const heading = await page.locator(".settings-mobile-index h1").boundingBox();
      assert.equal(heading.x, width > 600 ? 24 : 16);
      assert.equal(heading.y, width > 600 ? 64 : 48);
      if (height >= 844) {
        assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), height, "fitting settings index must not scroll");
      }
      links.forEach((rect, index) => {
        assert.ok(Math.abs(rect.width - width / 4) < 1, `navigation item ${index} width ${rect.width}`);
        assert.ok(Math.abs(rect.x - index * width / 4) < 1, `navigation item ${index} left ${rect.x}`);
        assert.equal(rect.height, 56);
      });
      await page.screenshot({ path: new URL(`${width}-index.png`, output).pathname });
    }
    const nav = page.locator(width < 900 ? ".settings-mobile-index" : ".settings-section-nav");
    await nav.locator('a[href="?section=general"]').click();
    const preview = page.locator(".settings-font-preview");
    await preview.waitFor();
    if (width < 900) {
      await page.locator(".settings-section-content").evaluate(async e => {
        await Promise.all(e.getAnimations().map(a => a.finished.catch(() => {})));
      });
      const panel = await page.locator(".settings-section-content").boundingBox();
      assert.equal(panel.y, 0);
      assert.equal(panel.height, height);
      assert.equal(await page.locator(".settings-mobile-header").evaluate(e => e.getBoundingClientRect().height), 56);
      assert.equal(await page.locator(".settings-mobile-header button").evaluate(e => e.getBoundingClientRect().width), 36);
      assert.equal(await page.locator(".settings-mobile-header button").evaluate(e => e.getBoundingClientRect().y), 7);
      assert.equal(await page.locator(".settings-mobile-header button").evaluate(e => getComputedStyle(e).borderRadius), "50%");
      assert.equal(await page.locator(".mobile-nav").evaluate(e => getComputedStyle(e).pointerEvents), "none");
      assert.equal(await page.evaluate(() => Boolean(document.elementFromPoint(innerWidth / 2, innerHeight - 20)?.closest(".settings-section-content"))), true);
    }
    assert.equal(await preview.getAttribute("aria-expanded"), "false");
    const collapsed = await preview.evaluate(e => e.getBoundingClientRect().height);
    await preview.click();
    assert.equal(await preview.getAttribute("aria-expanded"), "true");
    assert.ok(await preview.evaluate(e => e.getBoundingClientRect().height) > collapsed);
    await preview.click();
    assert.equal(await preview.getAttribute("aria-expanded"), "false");
    const size = page.locator('.settings-size-options [aria-selected="true"]');
    const originalSize = await size.textContent();
    await page.locator(".settings-size-options button").filter({ hasText: /^XL$/ }).click();
    assert.equal(await preview.locator("span").evaluate(e => getComputedStyle(e).fontSize), width < 900 ? "20px" : "24px");
    await page.reload();
    await page.locator('.settings-size-options button[aria-selected="true"]').filter({ hasText: /^XL$/ }).waitFor();
    await page.locator(".settings-size-options button").filter({ hasText: new RegExp(`^${originalSize}$`) }).click();
    const translation = page.getByRole("combobox", { name: /自动显示翻译|Auto Translation Display/ });
    await translation.click();
    await page.getByRole("option", { name: "English", exact: true }).click();
    await page.reload();
    await translation.filter({ hasText: "English" }).waitFor();
    await translation.click();
    await page.keyboard.press("Escape");
    assert.equal(await translation.getAttribute("aria-expanded"), "false");
    await translation.click();
    await page.getByRole("option", { name: /关闭|Disabled/ }).click();
    const preferred = page.getByRole("combobox", { name: /首选内容语言|Preferred Content Language/ });
    await preferred.click();
    await page.getByRole("listbox", { name: /首选内容语言|Preferred Content Language/ }).getByRole("option", { name: /英语|English/, exact: true }).click();
    await page.reload();
    await preferred.filter({ hasText: /英语|English/ }).waitFor();
    assert.equal(await page.locator("html").getAttribute("lang"), "zh-CN");
    await preferred.click();
    const popup = page.getByRole("listbox", { name: /首选内容语言|Preferred Content Language/ });
    const popupRect = await popup.boundingBox();
    assert.ok(popupRect.x >= 0 && popupRect.x + popupRect.width <= width);
    assert.ok(popupRect.y >= 0 && popupRect.y + popupRect.height <= height);
    await page.getByRole("option", { name: /全部|All/, exact: true }).click();
    await page.screenshot({ path: new URL(`${width}-general.png`, output).pathname, fullPage: true });
    if (width < 900) {
      const returnFrames = await page.evaluate(async () => {
        const frames = [];
        document.querySelector(".settings-mobile-header button").click();
        for (let i = 0; i < 24; i++) {
          await new Promise(requestAnimationFrame);
          const nav = document.querySelector(".mobile-nav");
          const player = document.querySelector(".global-player");
          frames.push({ navY: nav.getBoundingClientRect().y, navVisibility: getComputedStyle(nav).visibility, playerY: player?.getBoundingClientRect().y, playerVisibility: player ? getComputedStyle(player).visibility : null });
        }
        return frames;
      });
      assert.ok(returnFrames.every(frame => frame.navY === height - 56 && frame.navVisibility === "visible"), "return must reveal a stationary navigation bar");
      const playerFrames = returnFrames.filter(frame => frame.playerY != null);
      if (playerFrames.length) assert.ok(playerFrames.every(frame => frame.playerY === playerFrames[0].playerY && frame.playerVisibility === "visible"), "return must not restart player entrance");
      await page.waitForURL(url => url.search === "");
      await page.locator(".settings-mobile-index").waitFor({ state: "visible" });
      await page.waitForURL(url => url.search === "");
      assert.equal(new URL(page.url()).search, "");
    }
    await nav.locator('a[href="?section=account"]').click();
    await page.locator(".settings-account-profile").waitFor();
    if (width < 900) {
      const scroll = await page.locator(".settings-section-scroll").evaluate(e => ({ client: e.clientHeight, height: e.scrollHeight, overflow: getComputedStyle(e).overflowY }));
      assert.equal(scroll.overflow, "auto");
      if (height >= 844) assert.equal(scroll.height, scroll.client, "fitting account panel must not scroll");
    }
    await page.goBack();
    if (width < 900) await page.locator(".settings-mobile-index").waitFor({ state: "visible" });
    else await preview.waitFor({ state: "visible" });
    await nav.locator('a[href="?section=connections"]').click();
    const howTo = page.locator(".settings-connection-row").filter({ has: page.getByRole("heading", { name: "Obsidian", exact: true }) }).getByRole("button");
    await howTo.click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    assert.ok((await dialog.innerText()).includes("Markdown"));
    assert.equal(await dialog.evaluate(e => e.scrollHeight), await dialog.evaluate(e => e.clientHeight), "short help dialog must not scroll");
    assert.equal(await page.locator(".settings-section-scroll").evaluate(e => e.style.overflowY), "hidden");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await page.locator(".settings-section-scroll").evaluate(e => e.style.overflowY), "");
    assert.equal(await howTo.evaluate(e => e === document.activeElement), true);
    await howTo.click();
    await dialog.getByRole("button", { name: /关闭|Close/ }).click();
    await dialog.waitFor({ state: "hidden" });
    if (width < 900) {
      await page.getByRole("button", { name: /返回设置|Back to settings/ }).click();
      await page.waitForURL(url => url.search === "");
    }
    const geometry = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth, viewport: visualViewport.width, back: document.querySelector(".topbar-back").getBoundingClientRect().toJSON() }));
    if (width < 900) {
      const widths = await page.locator(".mobile-nav a").evaluateAll(elements => elements.map(e => e.getBoundingClientRect().width));
      widths.forEach(value => assert.ok(Math.abs(value - width / 4) < 1));
      assert.equal(geometry.back.x, width > 600 ? 24 : 16);
      assert.equal(geometry.back.y, width > 600 ? 8 : 4);
    }
    assert.equal(geometry.width, geometry.scroll);
    assert.equal(geometry.back.width, 32);
    assert.equal(geometry.back.height, 32);
    assert.deepEqual(mutations, []);
    if (width === 390) {
      await page.goto(`${base}/dashboard/billing`);
      await page.goto(`${base}/dashboard/settings`);
      await page.locator('.settings-mobile-index a[href="?section=account"]').click();
      await page.getByRole("button", { name: /返回设置|Back to settings/ }).click();
      await page.waitForURL(url => url.pathname === "/dashboard/settings" && url.search === "");
      await page.goBack();
      await page.waitForURL(url => url.pathname === "/dashboard/billing");
      assert.equal(new URL(page.url()).pathname, "/dashboard/billing", "close must not add a duplicate settings history entry");
    }
    results.push({ width, height, geometry, passed: true });
    await context.close();
  }
} finally {
  await browser.close();
  writeFileSync(new URL("report.json", output), JSON.stringify(results, null, 2));
}
console.log(JSON.stringify({ output: output.pathname, passed: results.length }));
