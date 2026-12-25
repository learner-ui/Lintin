import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { discoveryNativeFixture } from './mobile-discovery-fixture.mjs';
import { contextOptions, MOBILE, widths } from './mobile-parity-helpers.mjs';

const out = new URL('../artifacts/2026-09-29-device-home/', import.meta.url);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
try {
  for (const width of widths) {
    const context = await browser.newContext(contextOptions(width));
    await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await discoveryNativeFixture(page);
    await page.addInitScript(() => localStorage.setItem('shengzhi-locale', 'en'));
    await page.goto(`${MOBILE}/#/dashboard/home`);
    await page.locator('.podwise-home-popular-card').first().waitFor();
    await page.evaluate(() => {
      window.discoveryTest.data.native.podcasts = [];
      window.discoveryTest.data.native.updates = [];
      window.discoveryTest.emit('discoveryChanged', {});
    });
    await page.getByText('Follow some podcasts to get started.', { exact: true }).waitFor();
    assert.equal(await page.getByText('No following podcasts yet.', { exact: true }).count(), 2);
    assert.equal(await page.getByText('Follow podcasts to see latest episodes here.', { exact: true }).count(), 1);
    assert.equal(await page.locator('[data-home-empty-state] a, [data-home-empty-state] svg, .podwise-home-empty-row').count(), 0);
    assert.ok(await page.locator('.podwise-home-collection-card').count() > 0);
    assert.ok(await page.locator('.podwise-home-recommendation-rail a').count() > 0);
    const geometry = await page.locator('.podwise-home-podcasts [data-home-empty-state]').evaluate(el => {
      const css = getComputedStyle(el);
      return { border: css.borderWidth, align: css.textAlign, font: css.fontSize, lineHeight: css.lineHeight, height: el.getBoundingClientRect().height };
    });
    assert.equal(geometry.border, '0px'); assert.equal(geometry.align, 'start');
    if (width === 390) await page.screenshot({ path: new URL('mobile-empty-after-390.png', out).pathname, fullPage: true });
    await page.evaluate(() => {
      const home = window.discoveryTest.data.home;
      window.savedPublicHome = structuredClone(home);
      home.collections = []; home.for_you = []; home.popular_episodes = []; home.popular_podcasts = []; home.refreshing = true;
      window.discoveryTest.emit('discoveryChanged', {});
    });
    await page.locator('[data-home-section="collections"] [role="status"]').waitFor();
    assert.equal(await page.locator('[data-home-skeleton][role="status"]').count(), 4);
    assert.equal(await page.getByText('No collections yet.', { exact: true }).count(), 0);
    // A native result arrives while the user stays on Home.
    await page.evaluate(() => { window.discoveryTest.data.home = window.savedPublicHome; window.discoveryTest.emit('discoveryChanged', {}); });
    await page.locator('.podwise-home-popular-card').first().waitFor();
    assert.equal(await page.locator('[data-home-skeleton][role="status"]').count(), 0);
    assert.equal(await page.getByText('No following podcasts yet.', { exact: true }).count(), 2);
    await page.evaluate(() => { window.discoveryTest.data.home.refresh_failed = true; window.discoveryTest.emit('discoveryChanged', {}); });
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await page.waitForFunction(() => window.discoveryTest.calls.some(call => call.plugin === 'LintinDiscovery' && call.method === 'refresh'));
    assert.ok(await page.locator('.podwise-home-popular-card').count() > 0, 'cached public cards survive refresh failure');
    await page.waitForTimeout(3000);
    assert.deepEqual(errors, []);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    assert.equal(overflow, false);
    results.push({ width, geometry, pass: true });
    await context.close();
  }
} finally { await browser.close(); }
writeFileSync(new URL('home-empty-report.json', out), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results));
