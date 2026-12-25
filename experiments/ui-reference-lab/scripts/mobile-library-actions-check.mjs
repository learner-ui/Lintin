import assert from 'node:assert/strict';

export async function openLibraryActions(page, title) {
  await page.getByRole('button', { name: `更多操作：${title}`, exact: true }).click();
  await page.locator('.library-episode-control-dialog[data-state="open"]').waitFor();
}

export async function runLibraryAction(page, title, action) {
  await openLibraryActions(page, title);
  await page.getByRole('button', { name: action, exact: true }).click();
  await page.locator('.library-episode-control-dialog').waitFor({ state: 'detached' });
}

export async function verifyLibraryActions(page) {
  await page.locator('.library-status-tabs [role="tab"]').filter({ hasText: /^更新$/ }).click();
  await openLibraryActions(page, '第二集');
  await page.evaluate(() => { window.feedTest.playFail = true; });
  await page.getByRole('button', { name: '立即播放', exact: true }).click();
  await page.locator('.library-episode-control-error').filter({ hasText: '播放失败测试' }).waitFor();
  assert.equal(await page.locator('.compact-player-title').textContent(), '导入原件');
  await page.evaluate(() => { window.feedTest.playFail = false; });
  await page.getByRole('button', { name: '立即播放', exact: true }).click();
  await page.locator('.library-episode-control-dialog').waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.querySelector('.compact-player-title').textContent === '第二集');

  await openLibraryActions(page, '隔离测试节目');
  await page.evaluate(() => { window.feedTest.queueFail = true; });
  await page.getByRole('button', { name: '接着播放', exact: true }).click();
  await page.locator('.library-episode-control-error').filter({ hasText: '队列写入失败测试' }).waitFor();
  await page.evaluate(() => { window.feedTest.queueFail = false; });
  await page.getByRole('button', { name: '接着播放', exact: true }).click();
  await page.locator('.library-episode-control-dialog').waitFor({ state: 'detached' });

  await openLibraryActions(page, '第二集');
  await page.evaluate(() => { window.feedTest.stateFail = true; });
  await page.getByRole('button', { name: '收藏', exact: true }).click();
  await page.locator('.library-episode-control-error').filter({ hasText: '状态写入失败测试' }).waitFor();
  assert.equal(await page.getByRole('button', { name: '收藏', exact: true }).count(), 1);
  await page.evaluate(() => { window.feedTest.stateFail = false; });
  const before = await page.evaluate(() => window.feedTest.calls.filter(c => c.method === 'setEpisodeState').length);
  await page.getByRole('button', { name: '收藏', exact: true }).evaluate(node => { node.click(); node.click(); });
  await page.locator('.library-episode-control-dialog').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.feedTest.calls.filter(c => c.method === 'setEpisodeState').length), before + 1);
  await openLibraryActions(page, '第二集');
  await page.getByRole('button', { name: '取消收藏', exact: true }).waitFor();
  await page.getByRole('button', { name: '标记完成', exact: true }).click();
  await page.locator('.library-episode-control-dialog').waitFor({ state: 'detached' });
  await openLibraryActions(page, '第二集');
  await page.getByRole('button', { name: '标记未完成', exact: true }).waitFor();
  // Add to List (P7) opens the shared picker over native lists; Share (P8) hands the episode to the Share Sheet.
  await page.getByRole('button', { name: '加入列表', exact: true }).click();
  const picker = page.getByRole('dialog', { name: '加入列表', exact: true });
  await picker.waitFor();
  await picker.getByRole('button', { name: '取消', exact: true }).click();
  await picker.waitFor({ state: 'detached' });
  await openLibraryActions(page, '第二集');
  await page.getByRole('button', { name: '分享', exact: true }).click();
  await page.locator('.library-episode-control-dialog').waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.feedTest.calls.filter(c => c.method === 'shareEpisode').map(c => c.options.episodeID)), [2]);
  await openLibraryActions(page, '第二集');

  await page.evaluate(() => { window.feedTest.stateDelay = 1500; });
  await page.getByRole('button', { name: '取消收藏', exact: true }).click();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('.library-episode-control-dialog').waitFor({ state: 'detached' });
  await openLibraryActions(page, '第二集');
  await page.getByRole('button', { name: '收藏', exact: true }).waitFor();
  assert.equal(await page.locator('.library-episode-control-dialog[data-state="open"]').count(), 1, 'late success must not close a newly opened dialog');
  await page.evaluate(() => { window.feedTest.stateDelay = 150; window.feedTest.stateFail = true; });
  await page.getByRole('button', { name: '移出资料库', exact: true }).click();
  await page.locator('.library-episode-control-error').filter({ hasText: '状态写入失败测试' }).waitFor();
  assert.equal(await page.getByRole('button', { name: '更多操作：第二集', exact: true }).count(), 1);
  await page.evaluate(() => { window.feedTest.stateFail = false; });
  await page.getByRole('button', { name: '移出资料库', exact: true }).click();
  await page.getByRole('button', { name: '更多操作：第二集', exact: true }).waitFor({ state: 'detached' });
  assert.equal(await page.locator('.compact-player-title').textContent(), '第二集', 'library removal preserves active playback');
  await page.locator('.compact-player-queue').click();
  await page.locator('.queue-now-card').filter({ hasText: '第二集' }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.queue-drawer').waitFor({ state: 'detached' });
  const readsBefore = await page.evaluate(() => window.feedTest.calls.filter(c => c.method === 'listEpisodes').length);
  const queueBefore = await page.evaluate(() => sessionStorage.getItem('fixtureQueue'));
  await page.evaluate(() => { location.hash = '/dashboard/episodes/2'; });
  await page.locator('.episode-hero h1').filter({ hasText: '第二集' }).waitFor();
  assert.equal(await page.evaluate(() => window.feedTest.calls.filter(c => c.method === 'listEpisodes').length), readsBefore,
    'detail must not reload or search the visible Library');
  assert.equal(await page.evaluate(() => window.feedTest.calls.filter(c => c.method === 'getEpisode').at(-1)?.options.episodeID), 2);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('fixtureQueue')), queueBefore, 'read must preserve queue');
  await page.goBack();
  await page.locator('.library-status-tabs').waitFor();
}
