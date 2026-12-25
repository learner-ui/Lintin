import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
const results = [];
const env = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
for (const engine of ['chromium', 'webkit']) {
  const browser = await (engine === 'webkit' ? webkit.launch({ env }) : chromium.launch({ channel: 'chrome', env }));
  try {
    for (const width of [320, 390, 768, 1024, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: true, isMobile: width < 768 });
      const errors = []; page.on('pageerror', e => errors.push(e.message));
      await page.goto('http://127.0.0.1:5174/tests/fixtures/podcast-history.html');
      await page.waitForFunction(() => document.querySelectorAll('[data-id]').length === 20);
      assert.equal(await page.evaluate(() => historyTest.calls.length), 0, 'opening never fetches history');
      await page.evaluate(() => historyTest.fail = true);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.getByRole('alert').waitFor();
      assert.equal(await page.locator('[data-id]').count(), 20);
      await page.evaluate(() => historyTest.fail = false);
      await page.getByRole('button', { name: '重试' }).click();
      await page.waitForFunction(() => document.querySelectorAll('[data-id]').length === 40);
      assert.equal(await page.evaluate(() => historyTest.calls[0] === historyTest.calls[1]), true, 'retry keeps request identity');
      for (const count of [60, 65]) {
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await page.waitForFunction(count => document.querySelectorAll('[data-id]').length === count, count);
      }
      assert.equal(await page.locator('[data-catalog-footer]').count(), 0);
      const ids = await page.locator('[data-id]').evaluateAll(nodes => nodes.map(n => Number(n.dataset.id)));
      assert.deepEqual(ids, Array.from({ length: 65 }, (_, i) => i + 1));
      await page.getByRole('button', { name: '排序' }).click();
      await page.waitForFunction(() => document.querySelector('[data-id]')?.dataset.id === '65');
      await page.goto('http://127.0.0.1:5174/tests/fixtures/podcast-history.html');
      await page.waitForFunction(() => document.querySelectorAll('[data-id]').length === 20);
      await page.evaluate(() => { historyTest.delay = 300; window.scrollTo(0, document.documentElement.scrollHeight); });
      await page.waitForFunction(() => historyTest.calls.length === 1);
      await page.getByRole('button', { name: '排序' }).click();
      await page.waitForFunction(() => document.querySelector('[data-id]')?.dataset.id === '20');
      await page.waitForTimeout(400);
      assert.equal(await page.locator('[data-id]').count(), 20, 'old append cannot overwrite a changed sort');
      assert.equal(await page.locator('[data-id]').first().getAttribute('data-id'), '20');
      await page.goto('http://127.0.0.1:5174/tests/fixtures/podcast-history.html?sparse');
      await page.waitForFunction(() => document.querySelectorAll('[data-id]').length === 2);
      assert.deepEqual(await page.locator('[data-id]').evaluateAll(nodes => nodes.map(n => Number(n.dataset.id))), [2, 61]);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForFunction(() => document.querySelectorAll('[data-id]').length === 21);
      assert.deepEqual(await page.locator('[data-id]').evaluateAll(nodes => nodes.map(n => Number(n.dataset.id))), [...Array.from({ length: 20 }, (_, i) => i + 1), 61]);
      assert.equal(await page.locator('[data-author]').textContent(), 'Verified creator');
      assert.equal(await page.locator('[data-avatar]').textContent(), 'https://example.test/channel-avatar.jpg');
      await page.goto('http://127.0.0.1:5174/tests/fixtures/podcast-history.html?sparse');
      await page.waitForFunction(() => document.querySelectorAll('[data-id]').length === 2);
      await page.evaluate(() => { historyTest.detailFailure = true; historyTest.stopAfterPage = true; window.scrollTo(0, document.documentElement.scrollHeight); });
      await page.getByRole('alert').waitFor();
      assert.equal(await page.locator('[data-id]').count(), 2);
      await page.getByRole('button', { name: '重试' }).click();
      await page.waitForFunction(() => document.querySelectorAll('[data-id]').length === 21);
      assert.equal(await page.evaluate(() => historyTest.calls[0] === historyTest.calls[1]), true, 'local failure after remote commit retains the replay key');
      assert.equal(await page.locator('[data-catalog-footer]').count(), 0);
      assert.deepEqual(errors, []);
      await page.goto('http://127.0.0.1:5174/tests/fixtures/podcast-history.html?sparse&query=Episode%2061');
      await page.getByRole('button', { name: '继续加载', exact: true }).waitFor();
      const filteredCalls = await page.evaluate(() => historyTest.calls.length);
      await page.waitForTimeout(500);
      assert.equal(await page.evaluate(() => historyTest.calls.length), filteredCalls, 'no matching additions require manual continuation');
      assert.equal(await page.locator('[data-id]').count(), 1);
      results.push({ engine, width, pages: [20, 40, 60, 65], retry: true, dedup: true, oldest: true, sparseBackfillAndHeader: true });
      await page.close();
    }
  } finally { await browser.close(); }
}
const out = new URL('../artifacts/2026-10-06-youtube-channel-recovery/', import.meta.url);
mkdirSync(out, { recursive: true }); writeFileSync(new URL('report.json', out), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results));
