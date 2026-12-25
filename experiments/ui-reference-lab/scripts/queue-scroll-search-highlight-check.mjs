import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';

const folder = new URL(`../artifacts/${new Date().toISOString().replaceAll(':', '-')}-queue-search/`, import.meta.url);
mkdirSync(folder, { recursive: true });
const report = [];
async function drag(page, sourceID, targetID) {
  const from = await page.locator(`[data-queue-episode="${sourceID}"] .queue-drag-handle`).boundingBox();
  const to = await page.locator(`[data-queue-episode="${targetID}"] .queue-drag-handle`).boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down(); await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 20 });
  await page.mouse.up(); await page.waitForTimeout(100);
}
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});
  try {
    for (const width of [320, 390, 768, 1024, 1440]) {
      const context = await browser.newContext({ viewport: { width, height: 956 }, isMobile: width < 1024, hasTouch: width < 1024 });
      await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      const page = await context.newPage(), errors = [];
      page.on('pageerror', error => errors.push(String(error)));
      await page.goto('http://127.0.0.1:5174/tests/fixtures/long-queue.html');
      await page.waitForTimeout(650);
      const scroll = page.locator('.queue-drawer-scroll');
      assert.equal(await page.locator('.queue-drag-handle').first().evaluate(el => getComputedStyle(el).touchAction), 'none');
      assert.notEqual(await page.locator('.queue-episode-button').first().evaluate(el => getComputedStyle(el).touchAction), 'none');
      await scroll.evaluate(el => { el.scrollTop = 700; });
      const visible = await page.locator('[data-queue-episode]').evaluateAll(els => {
        const r = document.querySelector('.queue-drawer-scroll').getBoundingClientRect();
        return els.filter(el => { const b = el.getBoundingClientRect(); return b.top > r.top + 30 && b.bottom < r.bottom - 30; }).map(el => Number(el.dataset.queueEpisode));
      });
      const source = visible[1], target = visible[3] ?? visible[2];
      await drag(page, source, target);
      const saved = await page.evaluate(() => window.longQueue.writes.at(-1));
      assert(saved && saved.indexOf(source) > saved.indexOf(target));
      assert.equal(new Set(saved).size, 39); assert(!saved.includes(1));
      // Escape during a second drag restores the order and never persists it.
      const h = await page.locator(`[data-queue-episode="${source}"] .queue-drag-handle`).boundingBox();
      await page.mouse.move(h.x + 16, h.y + 20); await page.mouse.down(); await page.mouse.move(h.x + 16, h.y - 12, { steps: 6 });
      await page.keyboard.press('Escape'); await page.mouse.up();
      assert.equal(await page.evaluate(() => window.longQueue.writes.length), 1);
      // At the lower edge, the scroll owner advances while preserving queue membership.
      await scroll.evaluate(el => { el.scrollTop = 700; });
      const viewport = await scroll.boundingBox();
      const start = await page.locator('.queue-drag-handle').evaluateAll((els, viewport) => els.map(el => el.getBoundingClientRect().toJSON())
        .filter(r => r.top > viewport.y + 20 && r.bottom < viewport.y + viewport.height - 20)
        .sort((a, b) => Math.abs(a.y - viewport.y - viewport.height / 2) - Math.abs(b.y - viewport.y - viewport.height / 2))[0], viewport);
      assert(start, 'edge scrolling must begin on a currently visible handle');
      await page.mouse.move(start.x + 16, start.y + 20); await page.mouse.down();
      await page.mouse.move(start.x + 16, viewport.y + viewport.height - 12, { steps: 15 });
      await page.waitForFunction(() => document.querySelector('.queue-drawer-scroll').scrollTop > 760);
      await page.mouse.up(); await page.waitForTimeout(100);
      assert.equal(new Set(await page.evaluate(() => window.longQueue.writes.at(-1))).size, 39);
      report.push({ engine: engine.name(), width, queue: 'scrolled reorder/cancel/auto-scroll passed' });

      await page.goto('http://127.0.0.1:5174/tests/fixtures/search-highlight.html');
      await page.locator('.global-episode-results mark').first().waitFor();
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
        for (const tab of ['节目', '播客']) {
          await page.getByRole('tab', { name: tab, exact: true }).click();
          const root = page.locator(tab === '节目' ? '.global-episode-results' : '.global-podcast-results');
          await root.waitFor();
          const matches = await root.locator('mark').evaluateAll(els => els.map(el => {
            const s = getComputedStyle(el); return { text: el.textContent, bg: s.backgroundColor, color: s.color, padding: s.padding,
              radius: s.borderRadius, style: s.fontStyle, ink: getComputedStyle(document.documentElement).getPropertyValue('--text-primary').trim() };
          }));
          assert.equal(matches.length, 2);
          for (const match of matches) {
            assert.equal(match.text, '半拿铁'); assert.equal(match.padding, '0px'); assert.equal(match.radius, '2px'); assert.equal(match.style, 'normal');
            assert.match(match.bg, theme === 'dark' ? /0\.476.*0\.114.*61\.907/ : /0\.945.*0\.129.*101\.54/);
          }
          if (tab === '节目') assert.equal(await root.locator('.global-result-podcast mark').count(), 0);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
          if (width === 390) await page.screenshot({ path: new URL(`${engine.name()}-${theme}-${tab}.png`, folder).pathname });
          report.push({ engine: engine.name(), width, theme, tab, matches });
        }
      }
      assert.deepEqual(errors, []); await context.close();
      console.log(engine.name(), width, 'passed');
    }
  } finally { await browser.close(); }
}
writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2));
console.log(folder.pathname);
