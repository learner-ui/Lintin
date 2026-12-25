import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
const folder = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-saved-lists/', import.meta.url);
mkdirSync(folder, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    console.log('Lists', width);
    const height = width === 320 ? 720 : width === 390 ? 844 : 900;
    const context = await browser.newContext({ viewport: { width, height }, isMobile: width < 1024, hasTouch: width < 1024 });
    await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    const page = await context.newPage(), errors = []; page.on('pageerror', e => errors.push(String(e)));
    await page.goto('http://127.0.0.1:5174/tests/fixtures/saved-lists.html#/dashboard/lists');
    await page.locator('.library-list-row').waitFor();
    await page.getByRole('button', { name: '保留的列表的操作' }).click();
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    await page.locator('#list-editor-name').fill('改名保留成员');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.getByRole('button', { name: '改名保留成员的操作' }).waitFor();
    assert.equal(await page.locator('.library-list-row img').count(), 1);
    assert.deepEqual(await page.evaluate(() => window.listFixture.lists[0].episodeIDs), [7]);
    assert.equal(await page.evaluate(() => window.listFixture.lists[0].kind), null);
    await page.getByRole('tab', { name: '播客', exact: true }).click();
    assert.equal(await page.locator('.library-list-row img').count(), 1);
    assert.deepEqual(await page.evaluate(() => window.listFixture.lists[0].podcastIDs), [5]);
    await page.getByRole('tab', { name: '节目', exact: true }).click();
    await page.getByRole('button', { name: '新建', exact: true }).click();
    await page.getByRole('dialog', { name: '新建列表' }).getByRole('button', { name: '播客', exact: true }).click();
    await page.locator('#list-editor-name').fill('播客收藏');
    await page.getByRole('button', { name: '列表图标' }).click();
    await page.getByRole('button', { name: 'heart', exact: true }).click();
    await page.screenshot({ path: new URL(width + '-editor.png', folder).pathname });
    await page.getByRole('button', { name: '创建', exact: true }).click();
    await page.getByRole('button', { name: '播客收藏的操作' }).waitFor();
    assert.equal(await page.getByRole('tab', { name: '播客', exact: true }).getAttribute('aria-selected'), 'true');
    await page.getByRole('button', { name: '播客收藏的操作' }).click();
    await page.getByRole('button', { name: '分享', exact: true }).click();
    await page.waitForFunction(() => window.listFixture.shares.length === 1);
    assert.deepEqual(await page.evaluate(() => window.listFixture.shares), [2]);
    await page.getByRole('button', { name: '播客收藏的操作' }).click();
    await page.getByRole('button', { name: '删除', exact: true }).click();
    const deletion = page.getByRole('alertdialog', { name: '删除列表', exact: true });
    await deletion.waitFor();
    await deletion.getByRole('button', { name: '删除', exact: true }).click();
    await deletion.waitFor({ state: 'hidden' });
    await page.getByRole('tab', { name: '节目', exact: true }).click();
    await page.getByRole('button', { name: '改名保留成员的操作' }).waitFor();
    await page.evaluate(() => {
      window.listFixture.lists[0].clipIDs = ['a'.repeat(32), 'b'.repeat(32)];
      window.listFixture.lists.push({ id: 3, name: '片段收藏', kind: 'clips', icon: 'book', episodeIDs: [], podcastIDs: [], clipIDs: ['c'.repeat(32)] });
    });
    await page.getByRole('button', { name: '刷新当前列表集合' }).click();
    await page.getByRole('tab', { name: '片段', exact: true }).click();
    const legacyClips = page.locator('.library-list-row').filter({ hasText: '改名保留成员' });
    await legacyClips.waitFor();
    assert.match(await legacyClips.innerText(), /片段\s*2/);
    assert.match(await page.locator('.library-list-row').filter({ hasText: '片段收藏' }).innerText(), /片段\s*1/);
    await page.getByRole('button', { name: '片段收藏的操作' }).click();
    await page.getByRole('button', { name: '编辑', exact: true }).click();
    await page.locator('#list-editor-name').fill('已改名片段');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    const editedClips = page.locator('.library-list-row').filter({ hasText: '已改名片段' });
    await editedClips.waitFor();
    assert.match(await editedClips.innerText(), /片段\s*1/);
    await page.getByRole('tab', { name: '节目', exact: true }).click();
    const geometry = await page.evaluate(() => {
      const selectors = ['.library-list-row', '.library-list-main', '.library-scroll-toolbar'];
      return { viewport: { client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth, visual: visualViewport.width },
        rects: selectors.map(s => { const el = document.querySelector(s), r = el.getBoundingClientRect(); return { selector: s, x: r.x, y: r.y, width: r.width, height: r.height, box: getComputedStyle(el).boxSizing }; }) };
    });
    assert.ok(geometry.viewport.scroll <= width + 1); assert.ok(Math.abs(geometry.viewport.visual - width) < 1);
    assert.deepEqual(errors, []);
    report.push({ width, geometry, calls: await page.evaluate(() => window.listFixture.calls), passed: true });
    await context.close();
  }
} finally { writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2)); console.log(folder.pathname); await browser.close(); }
