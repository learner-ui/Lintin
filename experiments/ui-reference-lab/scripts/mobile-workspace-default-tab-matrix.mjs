import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const out = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-workspace-default-tab/', import.meta.url);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    for (const mode of ['after', 'native']) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 768, hasTouch: width <= 768 });
      const page = await context.newPage();
      page.setDefaultTimeout(3000);
      await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      try {
        const route = mode === 'native' ? '#/dashboard/episodes/1?' : '&';
        await page.goto('http://127.0.0.1:5174/tests/fixtures/workspace-navigation.html?fixture=' + mode + route + 'tab=transcript&layout=content');
        await page.waitForFunction(() => window.navTest?.effectiveWorkspaceTab === 'transcript');
        for (const invalid of [null, 'unknown-tab', null]) {
          await page.evaluate(() => window.navTest.selectWorkspaceTab('transcript'));
          await page.waitForFunction(() => window.navTest.effectiveWorkspaceTab === 'transcript');
          // Exercise URL navigation, not a local setTab call: Back/default links
          // must reset the same tab state even when the query is absent/invalid.
          await page.evaluate(({ mode, invalid }) => {
            const url = mode === 'native' ? new URL(location.hash.slice(1), location.href) : new URL(location.href);
            if (invalid === null) url.searchParams.delete('tab'); else url.searchParams.set('tab', invalid);
            history.replaceState({}, '', mode === 'native' ? '#' + url.pathname + url.search : url.href);
            dispatchEvent(new PopStateEvent('popstate'));
          }, { mode, invalid });
          await page.waitForFunction(() => window.navTest.effectiveWorkspaceTab === 'summary');
          // A late scheduled URL observer must not overwrite a newer choice.
          await page.evaluate(() => { window.navTest.selectWorkspaceTab('shownotes'); window.navTest.selectWorkspaceTab('summary'); });
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.equal(await page.evaluate(() => window.navTest.effectiveWorkspaceTab), 'summary');
        }
        results.push({ width, mode, passed: true });
      } catch (error) {
        results.push({ width, mode, passed: false, error: String(error), state: await page.locator('output').textContent(), url: page.url() });
      } finally { await context.close(); }
      writeFileSync(new URL('report.json', out), JSON.stringify(results, null, 2));
      console.log(results.at(-1));
    }
  }
} finally { await browser.close(); }
console.log(out.pathname);
if (results.some(result => !result.passed)) process.exitCode = 1;
