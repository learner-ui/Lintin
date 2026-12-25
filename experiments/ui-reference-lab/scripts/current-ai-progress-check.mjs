import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
const out = new URL('../artifacts/2026-10-01-ai-progress-current/', import.meta.url);
mkdirSync(out, { recursive: true });
const report = [];
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});
  try {
    for (const width of [320, 390, 768, 1024, 1440]) {
      const context = await browser.newContext({ viewport: { width, height: 956 }, isMobile: width < 1024, hasTouch: true });
      await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      const page = await context.newPage(), errors = [];
      page.on('pageerror', error => errors.push(String(error)));
      await page.goto('http://127.0.0.1:5174/tests/fixtures/current-ai-progress.html');
      await page.waitForFunction(() => window.aiProgress);
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
        for (const [activity, progress] of [['cleaning_transcript', 19], ['planning_content', 34], ['drafting_content', 53], ['editing_content', 76], ['summarizing_content', 95]]) {
          const snapshots = [];
          for (const mode of ['web', 'native']) {
            await page.evaluate(([activity, progress, mode]) => window.aiProgress.select(activity, progress, mode), [activity, progress, mode]);
            await page.waitForFunction(value => document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow') === String(value), progress);
            await page.waitForTimeout(350);
            snapshots.push(await page.locator('.episode-unprocessed-cta').evaluate(el => {
              const rect = el.getBoundingClientRect(), bar = el.querySelector('[role=progressbar]');
              const track = bar.getBoundingClientRect();
              return { text: el.textContent, box: [rect.x, rect.y, rect.width, rect.height], track: [track.width, track.height],
                value: bar.getAttribute('aria-valuenow'), label: bar.getAttribute('aria-label'), transform: getComputedStyle(bar.firstElementChild).transform };
            }));
          }
          assert.deepEqual(snapshots[1], snapshots[0]);
          assert.equal(snapshots[1].track[1], 16); assert(snapshots[1].track[0] > 200);
          assert.match(snapshots[1].text, /第 2\/9 批/);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
          report.push({ engine: engine.name(), width, theme, activity, progress, nativeMatchesWeb: true });
        }
        await page.evaluate(() => window.aiProgress.select('cleaning_transcript', 19, 'native', true));
        await page.getByRole('button', { name: '重试 AI 处理' }).click();
        assert.match(await page.locator('.episode-unprocessed-cta').textContent(), /超时/);
        if (width === 390) await page.screenshot({ path: new URL(`${engine.name()}-${theme}-timeout.png`, out).pathname });
      }
      assert.deepEqual(errors, []); await context.close();
    }
  } finally { await browser.close(); }
}
writeFileSync(new URL('report.json', out), JSON.stringify(report, null, 2));
console.log(`${report.length} Web/native progress states passed`);
