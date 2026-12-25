import assert from 'node:assert/strict';
import { openLibraryActions } from './mobile-library-actions-check.mjs';

function formGeometry() {
  const form = document.querySelector('.page-frame .upload-page');
  const origin = form.getBoundingClientRect();
  return [form, ...form.querySelectorAll('*')].map(node => {
    const rect = node.getBoundingClientRect(), style = getComputedStyle(node);
    return { tag: node.tagName, className: node.getAttribute('class'), x: rect.x - origin.x, y: rect.y - origin.y,
      width: rect.width, height: rect.height, display: style.display, font: style.fontFamily, fontSize: style.fontSize,
      lineHeight: style.lineHeight, padding: style.padding, gap: style.gap, color: style.color,
      background: style.backgroundColor, border: style.border, radius: style.borderRadius, transition: style.transition };
  });
}

async function compareUpload(page) {
  // The navigation click may leave the pointer over the new form's header link.
  await page.mouse.move(0, page.viewportSize().height - 1);
  await page.waitForTimeout(200);
  const reference = await page.context().newPage();
  const actual = await page.evaluate(formGeometry);
  const results = [];
  try {
    await reference.route('**/api/**', route => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
    // Production has the pre-extraction Web form; isolated build has the newly shared form.
    for (const origin of ['http://127.0.0.1:3000', 'http://127.0.0.1:3419']) {
      await reference.goto(origin + '/dashboard/episodes/upload');
      await reference.locator('.page-frame .upload-page').waitFor();
      await reference.evaluate(() => document.fonts.ready);
      assert.equal(await reference.locator('.page-frame').evaluate(n => getComputedStyle(n).boxSizing), 'border-box');
      const baseline = await reference.evaluate(formGeometry);
      assert.equal(actual.length, baseline.length);
      let maximumDifference = 0;
      for (let index = 0; index < actual.length; index++) for (const key of Object.keys(actual[index])) {
        if (typeof actual[index][key] === 'number') {
          const delta = Math.abs(actual[index][key] - baseline[index][key]);
          maximumDifference = Math.max(maximumDifference, delta);
          assert.ok(delta < 0.6, `${origin} upload ${index}.${key}: ${actual[index][key]} vs ${baseline[index][key]}`);
        } else assert.equal(actual[index][key], baseline[index][key], `${origin} upload ${index}.${key}`);
      }
      results.push({ origin, nodes: actual.length, maximumDifference });
    }
  } finally { await reference.close(); }
  return results;
}

export async function verifyAudioImport(page) {
  const entry = page.locator('.library-section-header a[href="#/dashboard/episodes/upload"]');
  assert.equal(await page.getByRole('button', { name: '导入音频', exact: true }).count(), 0, 'pilot import control removed');
  await entry.click();
  await page.locator('.upload-page').waitFor();
  await page.evaluate(() => document.fonts.ready);
  const comparison = await compareUpload(page);
  assert.equal(await page.evaluate(() => window.feedTest.calls.some(c => /^(prepareAudio|commitAudio)$/.test(c.method))), false);
  const choose = page.locator('.audio-drop-zone');
  const save = page.locator('.upload-save');
  assert.equal(await save.isDisabled(), true);
  // Keep the fixture's asynchronous picker visible long enough to inspect under CI load.
  // Product timing and the choosing-state assertion remain unchanged.
  await page.evaluate(() => { window.feedTest.importDelay = 700; });
  await choose.click();
  await page.getByRole('button', { name: '正在选择文件…', exact: true }).waitFor();
  await save.filter({ hasText: /^保存$/ }).waitFor();
  assert.equal(await page.locator('.audio-drop-zone.has-file').count(), 0);
  await page.evaluate(() => { window.feedTest.importMode = 'fail'; });
  await choose.click(); await page.getByRole('alert').filter({ hasText: '导入失败测试' }).waitFor();
  await page.evaluate(() => { window.feedTest.importMode = 'success'; });
  const before = await page.evaluate(() => window.feedTest.calls.filter(c => c.method === 'prepareAudio').length);
  await choose.evaluate(node => { node.click(); node.click(); });
  await page.locator('.audio-drop-zone.has-file').waitFor();
  assert.equal(await page.evaluate(() => window.feedTest.calls.filter(c => c.method === 'prepareAudio').length), before + 1);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('fixtureImport')), null, 'selection cannot publish');
  await page.getByPlaceholder('输入描述（可选）', { exact: true }).fill('保留描述');
  await page.getByPlaceholder('输入用逗号分隔的关键词（可选）', { exact: true }).fill('关键词甲,关键词乙');
  await page.getByPlaceholder('输入用逗号分隔的说话人姓名（可选）', { exact: true }).fill('甲,乙');
  await page.evaluate(() => { window.feedTest.commitFail = true; });
  await save.click(); await page.getByRole('alert').filter({ hasText: '保存失败测试' }).waitFor();
  assert.equal(await page.getByPlaceholder('输入描述（可选）', { exact: true }).inputValue(), '保留描述');
  assert.equal(await page.locator('.audio-drop-zone.has-file').count(), 1);
  await page.evaluate(() => { window.feedTest.commitFail = false; });
  const commits = await page.evaluate(() => window.feedTest.calls.filter(c => c.method === 'commitAudio').length);
  await save.evaluate(node => { node.click(); node.click(); });
  await page.getByText('音频已加入资料库', { exact: true }).waitFor();
  const calls = await page.evaluate(() => window.feedTest.calls.filter(c => c.method === 'commitAudio'));
  assert.equal(calls.length, commits + 1);
  assert.deepEqual(calls.at(-1).options, { token: '11111111-1111-4111-8111-111111111111', confirmed: true,
    title: '导入原件', description: '保留描述', keywords: '关键词甲,关键词乙', speakers: '甲,乙' });
  assert.equal(await save.isDisabled(), true);
  await page.getByRole('link', { name: '打开资料库', exact: true }).click();
  await page.getByRole('link', { name: '导入原件', exact: true }).waitFor();
  // The library row is Web's (no per-row download control); the "本地导入" audio status lives in
  // 管理本集内容 › 音频 (mobile-content-management-matrix).
  assert.equal(await page.getByRole('button', { name: '下载 导入原件', exact: true }).count(), 0);
  await openLibraryActions(page, '导入原件');
  const play = page.getByRole('button', { name: '立即播放', exact: true });
  assert.equal(await play.isEnabled(), true);
  await page.evaluate(() => window.publishDownloads({ revision: 900, downloads: [], downloadedBytes: 0 }));
  assert.equal(await play.isEnabled(), true, 'independent source survives empty download snapshot');
  await play.click();
  await page.waitForFunction(() => document.querySelector('.compact-player-title')?.textContent === '导入原件');
  await page.reload(); await openLibraryActions(page, '导入原件'); await play.waitFor();
  assert.equal(await play.isEnabled(), true);
  assert.equal(await page.evaluate(() => window.feedTest.calls.some(c => c.method === 'pickAudio')), false);
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('.library-episode-control-dialog').waitFor({ state: 'detached' });
  await entry.click();
  await page.evaluate(() => { window.feedTest.importMode = 'success'; window.feedTest.importDelay = 700; });
  const discardedBefore = await page.evaluate(() => window.feedTest.calls.filter(c => c.method === 'discardAudio').length);
  await choose.click();
  await page.getByRole('link', { name: '查看全部上传', exact: true }).click();
  await page.waitForTimeout(900);
  assert.equal(await page.getByRole('alert').filter({ hasText: '导入失败测试' }).count(), 0);
  assert.equal(await page.evaluate(() => window.feedTest.calls.filter(c => c.method === 'discardAudio').length), discardedBefore + 1, 'late selection cleaned');
  await page.evaluate(() => { window.location.hash = '/dashboard/episodes'; });
  await page.waitForURL('**/#/dashboard/episodes');
  return comparison;
}
