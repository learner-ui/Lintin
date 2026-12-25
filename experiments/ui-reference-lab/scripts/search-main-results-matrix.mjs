import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createSearchDirectoryFixture, createSearchDirectoryAudit, installSearchDirectoryFixtureRoutes } from './search-directory-fixture.mjs';

const out = new URL('../artifacts/20260918-search-main-results/', import.meta.url);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const results = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 640, hasTouch: width < 640 });
    const page = await context.newPage();
    const fixture = createSearchDirectoryFixture({ includeLocalPodcast: true });
    fixture.local.podcasts = Array.from({ length: 6 }, (_, i) => ({ ...fixture.local.podcasts[0], id: 42 + i, title: `半拿铁 Local ${i}` }));
    fixture.directory.podcasts = fixture.directory.podcasts.map(p => ({ ...p, country: 'tw' }));
    const audit = createSearchDirectoryAudit();
    await installSearchDirectoryFixtureRoutes(page, fixture, audit);
    await page.addInitScript(() => localStorage.setItem('shengzhi-locale', 'en'));
    await page.goto('http://127.0.0.1:3000/dashboard/search?q=半拿铁&tab=podcasts');
    await page.waitForFunction(() => document.querySelector('#podcast-result-count')?.textContent === '15 podcasts found');
    await page.waitForFunction(() => document.querySelector('.global-search-submit')?.getAttribute('aria-busy') === 'false');
    assert.equal(await page.locator('.global-podcast-results article').count(), 10);
    assert.equal(await page.locator('.global-podcast-results a[href*="country=tw"]').count(), 8);
    const first = await page.locator('.global-podcast-results h2').allTextContents();
    await page.getByRole('button', { name: 'Next page', exact: true }).click();
    assert.equal(await page.locator('.global-podcast-results article').count(), 5);
    const second = await page.locator('.global-podcast-results h2').allTextContents();
    assert.equal(new Set([...first, ...second]).size, 15);
    assert.equal(await page.locator('.global-podcast-results a[href*="country=tw"]').count(), 10);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    await page.screenshot({ path: new URL(`${width}-page2.png`, out).pathname });
    // The same visible list must survive a directory outage on an explicit retry.
    await page.route('**/api/apple/content-search?**', route => route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ detail: 'Fixture offline' }) }));
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#podcast-result-count')?.textContent === '6 podcasts found');
    assert.equal(await page.locator('.global-podcast-results article').count(), 6);
    assert.equal(await page.locator('.global-search-pagination').count(), 0);
    await page.locator('.global-search-provider-note').waitFor();
    assert.equal(audit.forbiddenRequests.length, 0);
    results.push({ width, mergedCount: 15, pages: [10, 5], fallbackCount: 6, passed: true });
    console.log('passed', width);
    await context.close();
  }
} finally {
  await browser.close();
  writeFileSync(new URL('matrix.json', out), JSON.stringify(results, null, 2));
}
