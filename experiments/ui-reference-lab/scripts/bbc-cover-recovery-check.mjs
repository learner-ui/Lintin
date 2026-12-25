import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';

const folder = new URL('../artifacts/20261006-bbc-cover/', import.meta.url);
mkdirSync(folder, { recursive: true });
const env = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
const report = [];
for (const [engine, launcher] of Object.entries({ chromium, webkit })) {
  const browser = await launcher.launch({ env, ...(engine === 'chromium' ? { channel: 'chrome' } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const requests = [];
    page.on('request', request => { if (request.url().includes('ichef.bbci.co.uk')) requests.push(request.url()); });
    await page.goto('http://127.0.0.1:5174/tests/fixtures/cover-recovery.html');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-bbc] img')].filter(n => n.naturalWidth > 0).length === 3, undefined, { timeout: 60000 });
    const images = await page.locator('[data-bbc] img').evaluateAll(nodes => nodes.map(n => ({ source: n.src, width: n.naturalWidth, height: n.naturalHeight })));
    assert.equal(images.length, 3);
    assert.ok(requests.length >= 3);
    assert.ok(requests.every(url => url.startsWith('https://ichef.bbci.co.uk/images/ic/')));
    assert.ok(images.every(n => n.width > 0 && n.height > 0));
    await page.screenshot({ path: new URL(`${engine}.png`, folder).pathname });
    report.push({ engine, images, requests });
  } finally { await browser.close(); }
}
writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
