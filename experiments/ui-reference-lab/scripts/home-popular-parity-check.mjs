import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { discoveryData, discoveryNativeFixture, installWebDiscoveryRoutes } from './mobile-discovery-fixture.mjs';
import { compare, contextOptions, snapshot, settle, startIsolatedWeb, WEB, MOBILE, widths } from './mobile-parity-helpers.mjs';

const folder = new URL('../artifacts/20261006-home-popular/', import.meta.url);
mkdirSync(folder, { recursive: true });
const server = startIsolatedWeb(), report = [];
const env = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
const browser = await chromium.launch({ channel: 'chrome', env });
try {
  await server.ready();
  for (const width of widths) {
    const data = discoveryData();
    data.home.popular_episodes.forEach((item, i) => { if (i % 3 === 2) item.source_provider = 'youtube-public-search'; });
    data.home.popular_podcasts = Array.from({ length: 20 }, (_, i) => ({ ...data.podcasts[i % data.podcasts.length], id: 990000 + i }));
    const sides = {}, errors = [], forbidden = [];
    for (const side of ['web', 'mobile']) {
      const context = await browser.newContext(contextOptions(width));
      await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      const page = await context.newPage(); page.on('pageerror', error => errors.push(String(error)));
      if (side === 'web') await installWebDiscoveryRoutes(page, forbidden, data); else await discoveryNativeFixture(page, data);
      await page.goto(side === 'web' ? WEB + '/dashboard/home' : MOBILE + '/#/dashboard/home');
      await page.locator('[data-home-rail-key="popular-videos"] a').first().waitFor();
      sides[side] = { default: await snapshot(page, '.podwise-home-page') };
      const card = page.locator('[data-home-rail-key="popular-episodes"] a').first();
      await card.scrollIntoViewIfNeeded(); await settle(page); await card.hover();
      sides[side].hover = await snapshot(page, '.podwise-home-popular-episodes');
      await page.mouse.down();
      sides[side].pressed = await snapshot(page, '.podwise-home-popular-episodes');
      await page.mouse.move(0, 0); await page.mouse.up();
      for (const key of ['popular-episodes', 'popular-videos', 'popular-podcasts']) {
        await page.locator(`[data-home-rail-key="${key}"]`).evaluate(n => { n.scrollLeft = n.scrollWidth; });
      }
      sides[side].scrolled = await snapshot(page, '.podwise-home-page');
      if (width === 390) await page.screenshot({ path: new URL(`parity-${side}-390.png`, folder).pathname, fullPage: true });
      await page.waitForTimeout(3000);
      await context.close();
    }
    for (const state of Object.keys(sides.web)) {
      const result = compare(`${width}-${state}`, sides.web[state], sides.mobile[state]);
      report.push(result); assert.equal(result.issueCount, 0, JSON.stringify(result));
    }
    assert.deepEqual(errors, []); assert.deepEqual(forbidden, []);
  }
} finally { await browser.close(); await server.stop(); }
writeFileSync(new URL('parity-report.json', folder), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
