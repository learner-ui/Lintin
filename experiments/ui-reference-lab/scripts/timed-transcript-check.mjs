import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';

const engine = process.env.UI_ENGINE || 'chromium';
const out = new URL(`../artifacts/2026-10-02-timed-transcript/${engine}/`, import.meta.url);
mkdirSync(out, { recursive: true });
const browser = await (engine === 'webkit' ? webkit.launch() : chromium.launch({ channel: 'chrome' }));
const results = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 1024, hasTouch: width < 1024 });
    await context.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto('http://127.0.0.1:5174/tests/fixtures/timed-transcript.html');
    await page.locator('[data-transcript-id="145"]').waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const rows = await page.evaluate(() => window.timedTranscriptTest.rows);
    assert.equal(rows.length, 146);
    assert.deepEqual(await page.locator('[data-transcript-id]').allTextContents(), rows.map(r => r.text));
    assert.equal(await page.locator('[data-transcript-fragment]').count(), 0, 'real timed rows do not rely on cosmetic fragments');
    const labels = await page.locator('.transcript-turn-time').allTextContents();
    assert.ok(labels.length > 15);
    assert.equal(new Set(labels).size, labels.length, 'blocks must have distinct real timestamps');
    for (const index of [0, 1, 20, 75, 100, 145]) {
      await page.getByRole('spinbutton', { name: '回放时间' }).fill(String((rows[index].start + rows[index].end) / 2));
      await page.waitForFunction(i => {
        const active = [...document.querySelectorAll('[data-transcript-id].active')];
        return active.length === 1 && Number(active[0].dataset.transcriptId) === i;
      }, index);
    }
    await page.getByRole('spinbutton', { name: '回放时间' }).fill('-1');
    assert.equal(await page.locator('[data-transcript-id].active').count(), 0);
    const sentence = page.locator('[data-transcript-id="75"]');
    await sentence.scrollIntoViewIfNeeded();
    if (width < 1024) await sentence.tap(); else await sentence.click();
    const actions = page.locator('.transcript-sentence-actions');
    await actions.getByRole('button', { name: '播放', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.timedTranscriptTest.events.at(-1)), { type: 'seek', seconds: rows[75].start });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
      await page.evaluate(async () => {
        await new Promise(requestAnimationFrame);
        await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})));
      });
      const neutral = page.locator('[data-transcript-id]:not(.active):not(.selected)').first();
      assert.equal(await neutral.evaluate(e => getComputedStyle(e).color),
        await neutral.evaluate(e => getComputedStyle(e.closest('.transcript-turn-copy')).color));
      await page.screenshot({ path: new URL(`${width}-${theme}.png`, out).pathname });
    }
    if (width < 1024) await sentence.tap(); else await sentence.click();
    await actions.getByRole('button', { name: '复制', exact: true }).click();
    assert.equal((await page.evaluate(() => window.timedTranscriptTest.events.find(e => e.type === 'copy').text)).trim(), rows[75].text.trim());
    if (width < 1024) await sentence.tap(); else await sentence.click();
    await actions.locator('button').filter({ hasText: '片段' }).click();
    const clip = await page.evaluate(() => window.timedTranscriptTest.events.find(e => e.type === 'clip'));
    assert.equal(clip.sentence.id, 75); assert.equal(clip.sentence.start_seconds, rows[75].start);
    assert.equal(clip.sentence.end_seconds, rows[75].end);
    if (await actions.count()) await actions.getByRole('button', { name: '关闭操作', exact: true }).click();
    await page.getByTestId('locate').click();
    await page.waitForFunction(() => document.querySelector('[data-located-sentence-id="90"]'));
    await page.waitForFunction(() => {
      const r = document.querySelector('[data-transcript-id="90"]').getBoundingClientRect();
      return r.y >= 0 && r.bottom < innerHeight;
    });
    await page.getByRole('button', { name: '搜索逐字稿', exact: true }).click();
    const query = rows[100].text.slice(0, 10);
    await page.getByRole('textbox', { name: '搜索内容' }).fill(query);
    await page.getByRole('button', { name: '开始搜索', exact: true }).click();
    await page.locator('.transcript-search-list > button').first().click();
    await page.getByRole('button', { name: '关闭搜索', exact: true }).click();
    await page.waitForFunction(() => {
      const r = document.querySelector('[data-transcript-id="100"]').getBoundingClientRect();
      return r.y >= 0 && r.bottom < innerHeight;
    });
    await page.getByRole('spinbutton', { name: '回放时间' }).fill(String(rows[125].start + 0.1));
    await page.getByRole('button', { name: '回到当前播放位置并同步音频', exact: true }).click();
    await page.waitForFunction(() => {
      const r = document.querySelector('[data-transcript-id="125"]').getBoundingClientRect();
      return r.y >= 0 && r.bottom < innerHeight;
    });
    await page.getByRole('spinbutton', { name: '回放时间' }).fill(String(rows[135].start + 0.1));
    await page.waitForFunction(() => {
      const node = document.querySelector('[data-transcript-id="135"].active');
      if (!node) return false;
      const r = node.getBoundingClientRect(); return r.y >= 0 && r.bottom < innerHeight;
    });
    const geometry = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
    assert.ok(geometry.scroll <= geometry.width);
    await page.goto('http://127.0.0.1:5174/tests/fixtures/timed-transcript.html?unavailable');
    await page.locator('[data-transcript-id="145"]').waitFor();
    await page.getByRole('spinbutton', { name: '回放时间' }).fill('100');
    assert.equal(await page.locator('[data-transcript-id].active').count(), 0);
    assert.match(await page.getByRole('status').innerText(), /无法可靠恢复/);
    assert.deepEqual(errors, []);
    results.push({ width, sentences: rows.length, distinctTimeLabels: labels.length,
      activeClockChecks: 6, realSeek: rows[75].start, copy: true, clip: true, locate: true, search: true, following: true, unavailableWithoutFalseHighlight: true });
    console.log('PASS', engine, width);
    await context.close();
  }
} finally {
  await browser.close();
  writeFileSync(new URL('report.json', out), JSON.stringify(results, null, 2));
}
