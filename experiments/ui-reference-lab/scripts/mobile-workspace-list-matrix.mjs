import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { nativeFixture } from './mobile-episode-fixture.mjs';
const folder = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-workspace-list/', import.meta.url);
mkdirSync(folder, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true }), report = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    console.log('Workspace list', width);
    const context = await browser.newContext({ viewport: { width, height: width === 320 ? 720 : width === 390 ? 844 : 900 }, isMobile: width < 1024, hasTouch: width < 1024 });
    await context.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
    const page = await context.newPage(), errors = []; page.on('pageerror', e => errors.push(String(e)));
    await nativeFixture(page, { id: 7, title: '单集工作区归属', description: '原单集界面' });
    await page.goto('http://127.0.0.1:5174/#/dashboard/episodes/7');
    await page.locator('.episode-hero').waitFor();
    async function openList(label) {
      const direct = page.locator('.episode-action-list');
      if (await direct.isVisible()) await direct.click();
      else { await page.locator('.episode-actions .more-button').click(); await page.getByRole('menuitem', { name: label, exact: true }).click(); }
    }
    const dialog = page.getByRole('dialog', { name: '加入列表', exact: true });
    await openList('加入列表'); await dialog.waitFor();
    await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.episodeTest.calls.filter(c => c.method === 'moveEpisode').length), 0);
    await openList('加入列表'); await dialog.getByRole('button', { name: '添加', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.querySelector('.episode-action-list')?.textContent.includes('节目收藏'));
    await page.evaluate(() => { location.hash = '#/dashboard/episodes/8'; });
    await page.getByRole('heading', { name: '下一集', exact: true, level: 1 }).waitFor();
    await page.evaluate(() => { location.hash = '#/dashboard/episodes/7'; });
    await page.waitForFunction(() => document.querySelector('.episode-action-list')?.textContent.includes('节目收藏'));
    await openList('节目收藏'); await dialog.getByRole('combobox').click();
    await page.getByRole('option', { name: '不属于任何列表', exact: true }).click();
    await page.screenshot({ path: new URL(width + '.png', folder).pathname });
    await dialog.getByRole('button', { name: '添加', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.querySelector('.episode-action-list')?.textContent.includes('加入列表'));
    assert.deepEqual(await page.evaluate(() => window.episodeTest.lists[0].episodeIDs), []);
    assert.deepEqual(errors, []);
    report.push({ width, mutations: await page.evaluate(() => window.episodeTest.calls.filter(c => ['moveEpisode', 'removeEpisode'].includes(c.method))), passed: true });
    await context.close();
  }
} finally { writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2)); console.log(folder.pathname); await browser.close(); }
