import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';
import { contextOptions, widths, MOBILE } from './mobile-parity-helpers.mjs';

// Real shared reader and scrolling helper, with local synthetic text only.
const engine = process.env.UI_ENGINE || 'chromium';
const out = new URL(`../artifacts/2026-09-30-round8-follow-${engine}/`, import.meta.url);
mkdirSync(out, { recursive: true });
const browser = await (engine === 'webkit' ? webkit.launch() : chromium.launch({ channel: 'chrome' }));
const results = [];
try {
  for (const width of widths) {
    const context = await browser.newContext(contextOptions(width));
    await context.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
    const page = await context.newPage();
    await page.goto(`${MOBILE}/tests/fixtures/reader-surface.html?mode=after`);
    await page.locator('[data-transcript-id="17"]').waitFor();
    const measure = await page.evaluate(async (moduleURL) => {
      const { scrollTranscriptSentence } = await import(moduleURL);
      document.documentElement.dataset.theme = 'dark';
      // Room below the sentence avoids the document's final-scroll clamp.
      document.body.style.paddingBottom = '100vh';
      const node = document.querySelector('[data-transcript-id="17"]');
      node.classList.add('active');
      scrollTranscriptSentence(node, node.parentElement, 'instant');
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => {})));
      const style = getComputedStyle(node);
      return { top: node.getBoundingClientRect().top, expected: innerHeight / 3,
        background: style.backgroundColor, color: style.color };
    }, '/@fs' + new URL('../../../web/app/dashboard/episodes/[id]/transcript/transcript-dom.ts', import.meta.url).pathname);
    assert.ok(Math.abs(measure.top - measure.expected) < 1, JSON.stringify({ width, ...measure }));
    assert.equal(measure.color, 'rgb(23, 20, 29)');
    const color = measure.background.match(/^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/)?.slice(1).map(Number);
    assert.ok(color && color.every((value, i) => Math.abs(value - [0.702, 0.183, 293.541][i]) < 0.0001), measure.background);
    await page.screenshot({ path: new URL(`${width}-follow.png`, out).pathname });
    results.push({ width, ...measure });
    await context.close();
  }
} finally {
  await browser.close(); writeFileSync(new URL('report.json', out), JSON.stringify(results, null, 2));
}
console.log(JSON.stringify({ engine, results }));
