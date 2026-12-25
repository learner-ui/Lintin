import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';

const engine = process.env.UI_ENGINE || 'chromium';
const out = new URL(`../artifacts/2026-10-02-long-transcript/${engine}/`, import.meta.url);
mkdirSync(out, { recursive: true });
const browser = await (engine === 'webkit' ? webkit.launch() : chromium.launch({ channel: 'chrome' }));
const results = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 1024, hasTouch: width < 1024 });
    await context.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto('http://127.0.0.1:5174/tests/fixtures/long-transcript.html?shape=long');
    await page.locator('[data-transcript-fragment]').first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const geometry = await page.evaluate(() => {
      const anchor = document.querySelector('[data-transcript-id="7"]');
      const parts = [...anchor.querySelectorAll('[data-transcript-fragment]')];
      return { text: anchor.textContent, original: window.longTranscriptTest.original,
        anchors: document.querySelectorAll('[data-transcript-id]').length,
        ids: [...document.querySelectorAll('[id]')].map(e => e.id),
        width: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth,
        pieces: parts.map(p => ({ length: [...p.textContent].length, height: p.getBoundingClientRect().height })),
        font: getComputedStyle(anchor).fontSize, lineHeight: getComputedStyle(anchor).lineHeight };
    });
    assert.equal(geometry.text, geometry.original);
    assert.equal(geometry.anchors, 1);
    assert.equal(new Set(geometry.ids).size, geometry.ids.length);
    assert.ok(geometry.scrollWidth <= geometry.width);
    assert.ok(geometry.pieces.length > 5);
    assert.ok(geometry.pieces.every(p => p.length <= (width < 1024 ? 130 : 280)));
    assert.ok(geometry.pieces.every(p => p.height < 320));
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
      await page.evaluate(async () => {
        await new Promise(requestAnimationFrame);
        await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})));
      });
      assert.equal(await page.locator('[data-transcript-id="7"]').evaluate(e => getComputedStyle(e).color),
        await page.locator('.transcript-turn-copy').evaluate(e => getComputedStyle(e).color));
      await page.screenshot({ path: new URL(`${width}-${theme}.png`, out).pathname });
    }
    const fragment = page.locator('[data-transcript-id="7"] [data-transcript-fragment]').nth(2);
    const clickedText = await fragment.textContent();
    if (width < 1024) await fragment.tap(); else await fragment.click();
    await page.locator('.transcript-sentence-actions').waitFor();
    assert.equal((await page.evaluate(() => getSelection().toString())).trim(), clickedText.trim());
    const toolbar = await page.locator('.transcript-sentence-actions').boundingBox();
    assert.ok(toolbar.x >= 0 && toolbar.x + toolbar.width <= width + 1);
    assert.ok(toolbar.y >= 0 && toolbar.y < 900);
    await page.locator('.transcript-sentence-actions').getByRole('button', { name: '播放', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.longTranscriptTest.events), [{ type: 'seek', time: 10 }]);
    await page.getByRole('button', { name: '搜索逐字稿', exact: true }).click();
    await page.getByRole('textbox', { name: '搜索内容' }).fill('原文第18句');
    await page.getByRole('button', { name: '开始搜索', exact: true }).click();
    await page.locator('.transcript-search-list > button').first().click();
    await page.getByRole('button', { name: '关闭搜索', exact: true }).click();
    const located = page.locator('[data-transcript-fragment]').filter({ hasText: '原文第18句' });
    const location = await located.boundingBox();
    assert.ok(location.y >= 0 && location.y + location.height <= 900, JSON.stringify(location));
    await page.evaluate(() => window.scrollTo(0, 0));
    for (const mode of ['bilingual', 'translation_only']) {
      await page.getByTestId('language-mode').click();
      const translation = page.locator('[data-transcript-translation-id="7"]');
      await translation.waitFor();
      assert.equal(await translation.textContent(), await page.evaluate(() => window.longTranscriptTest.translated));
      assert.ok(await translation.locator('[data-transcript-fragment]').count() > 3);
      const translatedFragment = translation.locator('[data-transcript-fragment]').first();
      const text = await translatedFragment.textContent();
      if (width < 1024) await translatedFragment.tap(); else await translatedFragment.click();
      await page.locator('.transcript-sentence-actions').waitFor();
      assert.equal((await page.evaluate(() => getSelection().toString())).trim(), text.trim());
      await page.getByRole('button', { name: '关闭操作', exact: true }).click();
      await page.evaluate(() => window.scrollTo(0, 0));
      assert.equal(await page.getByTestId('language-mode').textContent(), mode);
    }
    await page.goto('http://127.0.0.1:5174/tests/fixtures/long-transcript.html?shape=sentences');
    await page.locator('#transcript-sentence-36').waitFor();
    assert.equal(await page.locator('[data-transcript-id]').count(), 30);
    assert.equal(await page.locator('[data-transcript-fragment]').count(), 0);
    await page.waitForTimeout(3000);
    assert.deepEqual(errors, []);
    results.push({ width, fragments: geometry.pieces.length, font: geometry.font, lineHeight: geometry.lineHeight, selectionAndSeek: true, searchLocatedFragment: true, translationModes: true, shortRecordsUnchanged: true });
    console.log('PASS', engine, width);
    await context.close();
  }
} finally {
  await browser.close();
  writeFileSync(new URL('report.json', out), JSON.stringify(results, null, 2));
}
