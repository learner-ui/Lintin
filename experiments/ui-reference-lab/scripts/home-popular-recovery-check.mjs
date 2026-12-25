import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';
import { discoveryData, discoveryNativeFixture } from './mobile-discovery-fixture.mjs';

const folder = new URL('../artifacts/20261006-home-popular/', import.meta.url);
mkdirSync(folder, { recursive: true });
const env = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
const report = [];
for (const engine of ['chromium', 'webkit']) {
  const browser = await (engine === 'webkit' ? webkit.launch({ env }) : chromium.launch({ channel: 'chrome', env }));
  try {
    for (const width of [320, 390, 768, 1024, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: true, isMobile: width < 768 });
      const data = discoveryData();
      data.home.popular_episodes.forEach((item, index) => { if (index % 3 === 2) item.source_provider = 'youtube-public-search'; });
      data.home.popular_podcasts = Array.from({ length: 20 }, (_, i) => ({ ...data.podcasts[i % data.podcasts.length], id: 990000 + i }));
      await discoveryNativeFixture(page, data);
      await page.goto('http://127.0.0.1:5174/#/dashboard/home');
      const audio = page.locator('[data-home-rail-key="popular-episodes"]');
      const video = page.locator('[data-home-rail-key="popular-videos"]');
      await video.locator('a').first().waitFor();
      await page.evaluate(async () => { await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))); });
      assert.equal(await audio.locator('a').count(), 8);
      assert.equal(await video.locator('a').count(), 4);
      assert.equal(await page.locator('[data-home-rail-key="popular-podcasts"] > a').count(), 15);
      const bounds = await audio.locator('a').first().boundingBox();
      assert.ok(Math.abs(bounds.width - (width <= 360 ? 256 : width <= 600 ? 312 : 576)) < 0.01, JSON.stringify(bounds));
      assert.ok(Math.abs(bounds.height - 88) < 0.01, JSON.stringify(bounds));
      const audioBefore = await audio.evaluate(n => n.scrollLeft);
      await video.evaluate(n => { n.scrollLeft = 600; });
      assert.equal(await audio.evaluate(n => n.scrollLeft), audioBefore, 'rails scroll independently');
      const heading = page.locator('.podwise-home-popular-episodes header');
      await heading.scrollIntoViewIfNeeded();
      await page.screenshot({ path: new URL(`${engine}-${width}.png`, folder).pathname });
      report.push({ engine, width, audio: 8, video: 4, podcasts: 15, bounds });
      await page.close();
    }
    const page = await browser.newPage();
    const counts = {}; let mode = 'transient';
    await page.route('**/cover-*.svg', route => {
      const name = new URL(route.request().url()).pathname;
      counts[name] = (counts[name] ?? 0) + 1;
      const fail = name === '/cover-primary.svg' && (mode === 'permanent' || counts[name] < 3);
      return route.fulfill({ status: fail ? 503 : 200, contentType: 'image/svg+xml', headers: { 'Cache-Control': 'no-store' },
        body: fail ? '' : '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="purple"/></svg>' });
    });
    await page.goto('http://127.0.0.1:5174/tests/fixtures/cover-recovery.html');
    await page.waitForFunction(() => document.querySelector('[data-cover] img')?.naturalWidth > 0);
    assert.equal(counts['/cover-primary.svg'], 3);
    mode = 'permanent'; counts['/cover-primary.svg'] = 0;
    await page.reload();
    await page.waitForFunction(() => document.querySelector('[data-cover] img')?.getAttribute('src') === '/cover-backup.svg');
    assert.equal(counts['/cover-primary.svg'], 3);
    await page.getByRole('button', { name: 'Change' }).click();
    await page.waitForFunction(() => document.querySelector('[data-cover] img')?.getAttribute('src') === '/cover-new.svg');
    await page.waitForTimeout(4500);
    assert.equal(counts['/cover-primary.svg'], 3, 'old URL never retries after source changes');
    report.push({ engine, recovery: 'transient retry, backup source, source-change cancellation', counts });
    await page.close();
  } finally { await browser.close(); }
}
writeFileSync(new URL('recovery-report.json', folder), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.map(({ engine, width, recovery }) => ({ engine, width, recovery }))));
