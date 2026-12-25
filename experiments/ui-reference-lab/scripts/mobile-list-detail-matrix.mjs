import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
const folder = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-list-detail/', import.meta.url);
mkdirSync(folder, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true }), report = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const height = width === 320 ? 720 : width === 390 ? 844 : 900;
    const context = await browser.newContext({ viewport: { width, height }, isMobile: width < 1024, hasTouch: width < 1024 });
    await context.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
    const page = await context.newPage(), errors = []; page.on('pageerror', e => errors.push(String(e)));
    console.log('List detail', width);
    await page.goto('http://127.0.0.1:5174/tests/fixtures/list-detail.html#/dashboard/lists/1');
    await page.locator('.collection-detail-empty').waitFor();
    await page.getByRole('button', { name: '更多列表操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '添加节目', exact: true }).click();
    await page.getByRole('dialog', { name: '添加到列表' }).waitFor();
    await page.getByRole('button', { name: '添加测试单集', exact: true }).click();
    await page.locator('.collection-picker-empty').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.collection-picker').waitFor({ state: 'hidden' });
    await page.locator('.library-episode-row').waitFor();
    await page.getByRole('button', { name: '更多列表操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '全部加入队列', exact: true }).click();
    await page.waitForFunction(() => window.detailFixture.calls.includes('queue:7'));
    await page.getByRole('button', { name: '更多列表操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '编辑', exact: true }).click();
    await page.locator('#list-editor-name').fill('详情改名');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByRole('heading', { name: '详情改名', exact: true }).waitFor();
    await page.locator('.collection-detail-search input').fill('没有匹配');
    await page.getByRole('button', { name: '提交搜索', exact: true }).click();
    await page.locator('.collection-detail-empty').waitFor();
    await page.locator('.collection-detail-search input').fill('');
    await page.getByRole('button', { name: '提交搜索', exact: true }).click();
    await page.locator('.library-episode-row').waitFor();
    await page.screenshot({ path: new URL(width + '.png', folder).pathname });
    const geometry = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth, visual: visualViewport.width }));
    assert.ok(geometry.scroll <= width + 1); assert.ok(Math.abs(geometry.visual - width) < 1);
    assert.deepEqual(errors, []);
    report.push({ width, geometry, calls: await page.evaluate(() => window.detailFixture.calls), passed: true });
    await context.close();
  }
} finally { writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2)); console.log(folder.pathname); await browser.close(); }
