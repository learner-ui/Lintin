import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

// Only loopback. Public production DTO snapshots supply real, already-published
// text without a private session, background processing or database mutations.
const snapshots = '/tmp/lintin-free-preview-20261104';
const home = JSON.parse(readFileSync(`${snapshots}/home.json`, 'utf8'));
const origin = 'http://127.0.0.1:3444';
const output = new URL('../artifacts/2026-11-04-free-preview/', import.meta.url);
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: width === 320 ? 720 : width === 390 ? 844 : 900 }, isMobile: width < 1024, hasTouch: width < 1024 });
    const page = await context.newPage(), errors = [], requests = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) requests.push({ path: new URL(request.url()).pathname, method: request.method() }); });
    let samples = home.samples;
    await context.route('**/api/public/home', route => route.fulfill({ json: { ...home, samples } }));
    await context.route('**/api/public/episodes/*', route => {
      const id = new URL(route.request().url()).pathname.split('/').pop();
      if (![11126, 10732, 8612].includes(Number(id))) return route.continue();
      return route.fulfill({ json: JSON.parse(readFileSync(`${snapshots}/episodes-${id}.json`, 'utf8')) });
    });
    await page.goto(`${origin}/dashboard/home`, { waitUntil: 'domcontentloaded' });
    const section = page.locator('[data-home-section="free-preview"]');
    await section.getByRole('link').filter({ hasText: home.samples[0].title }).waitFor();
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity)
        .map(animation => animation.finished.catch(() => {})));
    });
    assert.equal(await section.getByRole('link').count(), 2);
    const geometry = await section.evaluate(async element => {
      await document.fonts.ready;
      const rail = element.querySelector('[data-home-rail-key]'), links = [...rail.querySelectorAll('a')];
      const rect = el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
      return { section: rect(element), heading: rect(element.querySelector('h2')), description: rect(element.querySelector('p')), rail: rect(rail), cards: links.map(rect), covers: links.map(a => rect(a.querySelector('img'))), gap: getComputedStyle(rail).gap, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        beforeCollections: !!(element.compareDocumentPosition(document.querySelector('[data-home-section="collections"]')) & Node.DOCUMENT_POSITION_FOLLOWING) };
    });
    assert.equal(geometry.beforeCollections, true);
    assert.equal(geometry.overflow, 0);
    assert.equal(geometry.rail.h, 94);
    assert.equal(geometry.description.y - geometry.heading.y - geometry.heading.h, 4);
    assert.equal(geometry.rail.y - geometry.description.y - geometry.description.h, 12);
    const expectedWidth = width < 361 ? 256 : width < 601 ? 312 : 576;
    for (const card of geometry.cards) { assert.equal(card.w, expectedWidth); assert.equal(card.h, 88); }
    for (const cover of geometry.covers) { assert.equal(cover.w, 80); assert.equal(cover.h, 80); }
    await page.screenshot({ path: new URL(`home-${width}.png`, output).pathname });
    const second = section.getByRole('link').nth(1);
    await second.scrollIntoViewIfNeeded();
    await second.click();
    await page.waitForURL('**/dashboard/episodes/10732', { waitUntil: 'domcontentloaded' });
    await page.locator('.workspace-content-summary').waitFor();
    assert.equal(await page.getByRole('button', { name: '登录后解锁全文', exact: true }).count(), 0);
    await page.goto(`${origin}/dashboard/episodes/11126?tab=transcript&layout=transcript`, { waitUntil: 'domcontentloaded' });
    await page.locator('.episode-hero').waitFor();
    const transcript = JSON.parse(readFileSync(`${snapshots}/episodes-11126.json`, 'utf8')).detail;
    const firstText = (transcript.sentences[0]?.text || transcript.segments[0]?.text).slice(0, 18);
    await page.getByText(firstText, { exact: false }).first().waitFor();
    await page.goto(`${origin}/dashboard/episodes/8612`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: '登录后解锁全文', exact: true }).waitFor();
    assert.deepEqual(requests.filter(request => request.method !== 'GET'), []);
    assert.deepEqual(errors, []);
    if (width === 1440) {
      samples = [];
      const cleared = page.waitForResponse(response => response.url().endsWith('/api/public/home'));
      await page.goto(`${origin}/dashboard/home`, { waitUntil: 'domcontentloaded' });
      await cleared;
      await section.waitFor({ state: 'detached' });
    }
    report.push({ width, geometry, errors });
    writeFileSync(new URL('report.json', output), JSON.stringify(report, null, 2));
    console.log(`PASS ${width}: two existing cards, placement, open full content, other episode locked, no guest writes`);
    await context.close();
  }
} finally { await browser.close(); }
