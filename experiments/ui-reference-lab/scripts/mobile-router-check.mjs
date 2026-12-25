import assert from 'node:assert/strict';

/** Exercise the actual router with the existing isolated native fixture; never attach to user Chrome. */
export async function verifyMobileRouter(page) {
  await page.waitForURL('**/#/dashboard/episodes');
  const writes = () => page.evaluate(() => window.feedTest.calls.filter(c =>
    /^(playEpisode|playerCommand|queueCommand|addFeed|refreshFeed|startDownload|cancelDownload|removeDownload|pickAudio)$/.test(c.method)).length);
  const before = await writes();
  const connections = await page.evaluate(() => window.playbackListenerIDs());
  assert.equal(connections.length, 2, 'one player and one queue subscription after StrictMode cleanup');
  const reads = () => page.evaluate(() => window.feedTest.calls.filter(c => ['playerState', 'queueState'].includes(c.method)).length);
  const readsBefore = await reads();
  const developer = () => page.locator('.settings-section-content h1:visible').filter({ hasText: '开发者' }).waitFor();
  await page.evaluate(() => { window.location.hash = '/dashboard/settings?section=developer'; });
  await page.waitForURL('**/#/dashboard/settings?section=developer');
  await developer();
  await page.evaluate(() => window.simulatePlayer({ position: 17, rate: 1.25, status: 'paused' }));
  await page.goBack();
  await page.waitForURL('**/#/dashboard/episodes');
  await page.locator('.episodes-library-page .library-status-tabs').waitFor(); // Web library (no page heading).
  await page.locator('.compact-player-title').click();
  await page.waitForFunction(() => document.querySelector('[aria-label="播放进度"]').value === '17');
  await page.getByRole('button', { name: '播放设置', exact: true }).click();
  assert.equal(await page.getByRole('slider', { name: '播放速度', exact: true }).inputValue(), '1.25');
  await page.getByRole('button', { name: '确定', exact: true }).click();
  await page.locator('.player-settings-layer').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '收起播放器', exact: true }).click();
  await page.getByRole('button', { name: '播放', exact: true }).waitFor();
  await page.goForward();
  await page.waitForURL('**/#/dashboard/settings?section=developer');
  await page.goBack();
  await page.waitForURL('**/#/dashboard/episodes');
  await page.evaluate(() => { window.location.hash = 'settings/providers'; });
  await page.waitForURL('**/#/dashboard/settings?section=developer');
  await developer();
  await page.goBack(); // Legacy redirect replaces its entry; Back returns directly to the library.
  await page.waitForURL('**/#/dashboard/episodes');
  for (const route of ['/dashboard/episodes/0', '/dashboard/episodes/-1', '/dashboard/episodes/9007199254740992', '/dashboard/episodes/1x', '/unknown']) {
    await page.evaluate(path => { window.location.hash = path; }, route);
    await page.getByRole('alert').filter({ hasText: '此页面尚未接入本机版本。' }).waitFor();
    await page.getByRole('link', { name: '返回资料库', exact: true }).click();
    await page.waitForURL('**/#/dashboard/episodes');
  }
  assert.equal(await writes(), before, 'navigation/invalid deep links cannot issue media commands or processing');
  assert.equal(await reads(), readsBefore, 'route changes do not recreate playback connections or reread their snapshots');
  assert.deepEqual(await page.evaluate(() => window.playbackListenerIDs()), connections,
    'settings, back/forward, redirects and unknown routes keep the same subscriptions');
  assert.equal(await page.locator('audio, video').count(), 0, 'no browser media competes with AVPlayer');
}
