import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
const folder = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-episode-list-picker/', import.meta.url);
mkdirSync(folder, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true }), report = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    console.log('Episode list picker', width);
    const context = await browser.newContext({ viewport: { width, height: width === 320 ? 720 : width === 390 ? 844 : 900 }, isMobile: width < 1024, hasTouch: width < 1024 });
    await context.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
    const page = await context.newPage(), errors = []; page.on('pageerror', e => errors.push(String(e)));
    await page.goto('http://127.0.0.1:5174/tests/fixtures/episode-list-picker.html');
    const open = () => page.getByRole('button', { name: '打开列表归属' }).click();
    const dialog = page.getByRole('dialog', { name: '加入列表', exact: true });
    await open(); await dialog.waitFor();
    await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => window.episodeListFixture.calls), []);
    await open(); await dialog.getByRole('combobox').click(); await page.getByRole('option', { name: '移动目标', exact: true }).click();
    await page.screenshot({ path: new URL(width + '.png', folder).pathname });
    await dialog.getByRole('button', { name: '添加', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => window.episodeListFixture.lists.map(list => list.episodeIDs)), [[], [7]]);
    await open(); await dialog.getByRole('combobox').click(); await page.getByRole('option', { name: '不属于任何列表', exact: true }).click();
    await dialog.getByRole('button', { name: '添加', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => window.episodeListFixture.calls), [['move', 7, 2], ['remove', 7, 2]]);
    assert.equal(await page.evaluate(() => window.episodeListFixture.changes), 2);
    assert.deepEqual(errors, []);
    report.push({ width, passed: true }); await context.close();
  }
} finally { writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2)); console.log(folder.pathname); await browser.close(); }
