import assert from 'node:assert/strict';
import { runLibraryAction } from './mobile-library-actions-check.mjs';

export async function verifyLibraryPartitions(page) {
  const tab = name => page.locator('.library-status-tabs [role="tab"]').filter({ hasText: new RegExp(`^${name}$`) });
  const select = async name => {
    await tab(name).click();
    await tab(name).and(page.locator('[aria-selected="true"]')).waitFor();
    await page.locator('.episodes-status-toolbar .library-refresh[aria-busy="false"]').waitFor();
  };
  const rows = () => page.locator('.library-episode-main').allTextContents();
  await select('更新');
  await page.getByRole('button', { name: '更多操作：隔离测试节目', exact: true }).waitFor();
  await runLibraryAction(page, '隔离测试节目', '收藏');
  await select('收藏');
  await page.getByRole('button', { name: '更多操作：隔离测试节目', exact: true }).waitFor();
  assert.equal((await rows()).length, 1);
  const input = page.getByRole('textbox', { name: '节目名称', exact: true });
  await input.fill('找不到');
  assert.equal((await rows()).length, 1, 'draft does not submit a search');
  await page.getByRole('button', { name: '提交搜索', exact: true }).click();
  await page.getByText('这里还没有节目', { exact: true }).waitFor();
  // As on Web, a submitted search re-reads the list and disables submit until it settles.
  await page.locator('.episodes-status-toolbar .library-refresh[aria-busy="false"]').waitFor();
  await input.fill(' 隔离测试节目 '); await input.press('Enter');
  await page.getByRole('button', { name: '更多操作：隔离测试节目', exact: true }).waitFor();
  await runLibraryAction(page, '隔离测试节目', '取消收藏');
  await page.getByText('这里还没有节目', { exact: true }).waitFor();
  await page.evaluate(() => { window.feedTest.partitionDelays = { starred: 900 }; });
  await select('更新');
  const oldReads = await page.evaluate(() => window.feedTest.calls.filter(c => c.method === 'listEpisodes' && c.options?.state === 'starred').length);
  await tab('收藏').click();
  await page.waitForFunction(count => window.feedTest.calls.filter(c => c.method === 'listEpisodes' && c.options?.state === 'starred').length > count, oldReads);
  await select('上传');
  await page.getByRole('link', { name: '导入原件', exact: true }).waitFor();
  await page.waitForTimeout(1000);
  assert.equal((await rows()).length, 1);
  assert.match((await rows())[0], /导入原件/, 'late starred read cannot overwrite uploads');
  await page.evaluate(() => { window.feedTest.partitionDelays = {}; window.feedTest.partitionFail = 'read'; });
  await select('已读');
  await page.getByRole('alert').filter({ hasText: '分区读取失败测试' }).waitFor();
  await page.evaluate(() => { window.feedTest.partitionFail = null; });
  await page.getByRole('button', { name: '刷新当前节目列表', exact: true }).click(); // Web: the toolbar refresh is the retry.
  await page.getByRole('alert').waitFor({ state: 'detached' });
  await page.getByText('这里还没有节目', { exact: true }).waitFor();
  await select('收件箱');
  await page.getByRole('button', { name: '更多操作：隔离测试节目', exact: true }).waitFor();
  await page.getByRole('combobox', { name: '筛选', exact: true }).click();
  await page.getByRole('option', { name: '就绪', exact: true }).click();
  await page.getByText('这里还没有节目', { exact: true }).waitFor();
  await page.getByRole('combobox', { name: '筛选', exact: true }).click();
  await page.getByRole('option', { name: '全部', exact: true }).click();
  await page.evaluate(() => { window.feedTest.dismissFail = true; });
  await page.getByRole('button', { name: '清除', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: '清空失败测试' }).waitFor();
  assert.equal((await rows()).length, 1, 'failed dismissal preserves inbox');
  await page.evaluate(() => { window.feedTest.dismissFail = false; });
  const before = await page.evaluate(() => window.feedTest.calls.filter(c => c.method === 'dismissInbox').length);
  await page.getByRole('button', { name: '清除', exact: true }).evaluate(node => { node.click(); node.click(); });
  await page.getByText('这里还没有节目', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.feedTest.calls.filter(c => c.method === 'dismissInbox').length), before + 1);
  await select('更新');
  await page.getByRole('button', { name: '更多操作：隔离测试节目', exact: true }).waitFor();
  assert.equal(await page.locator('.compact-player-title').textContent(), '第二集', 'dismissal does not change playback');
  const overflow = page.getByRole('button', { name: '打开节目分区', exact: true });
  const help = page.getByRole('button', { name: '查看节目分类说明', exact: true });
  if (await overflow.isVisible()) {
    await overflow.click();
    await page.locator('.library-episode-help-layer').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.library-episode-help-layer').waitFor({ state: 'detached' });
    assert.equal(await overflow.evaluate(node => node === document.activeElement), true);
  } else {
    await help.click(); await page.locator('.library-episode-help-layer').waitFor();
    await page.keyboard.press('Escape'); await page.locator('.library-episode-help-layer').waitFor({ state: 'detached' });
    assert.equal(await help.evaluate(node => node === document.activeElement), true);
  }
}
