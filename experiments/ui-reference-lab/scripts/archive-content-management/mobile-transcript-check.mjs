// Archived 2026-09-30: content management was explicitly removed by the user.
import { openContentManagement, closeContentManagement } from './mobile-content-navigation.mjs';
import assert from 'node:assert/strict';
import { verifyNativeSplit } from '../mobile-split-check.mjs';

async function selectTab(page, name) {
  await page.locator('.workspace-tabs').waitFor();
  // Metadata and transcript eligibility arrive independently on remount. Choose
  // the requested layout explicitly instead of sampling a transient empty DOM.
  const singleColumn = page.getByRole('button', {name:'普通单栏',exact:true});
  if (name === '逐字稿' && await singleColumn.isVisible()) {
    await singleColumn.click();
    await page.waitForFunction(()=>!document.querySelector('.episode-layout.is-split'));
  }
  const target = page.getByRole('tab', { name, exact: true });
  await target.click();
  const value = { '摘要':'summary', '思维导图':'mindmap', '逐字稿':'transcript', '片段':'clips', '关键词':'keywords', '高亮':'highlights', '节目说明':'shownotes' }[name];
  await page.waitForFunction(({name,value}) => {
    const query = new URL(location.hash.slice(1), location.href).searchParams;
    return (query.get('tab') || 'summary') === value && document.querySelector('.workspace-tabs [role=tab][aria-selected=true]')?.textContent === name;
  }, {name,value});
  // The shared URL observer commits its tab in rAF; wait for that commit before
  // acting on the remounted Reader, rather than retaining a detached node.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await target.getAttribute('aria-selected'), 'true');
}

// The v2 Reader preserves all text for search/copy/selection; old bounded-DOM assertions
// deliberately do not apply. Bridge reads remain 100 rows, with generation isolation.
export async function verifyTranscriptReader(page, width, out) {
  const rows = page.locator('[data-transcript-id]');
  await selectTab(page, '逐字稿');
  await page.getByRole('button', { name: '重试正文', exact: true }).waitFor();
  assert.equal(await rows.count(), 0, 'failed document must not publish partial text');
  await page.evaluate(() => { window.asrTest.pageFail = false; });
  await page.getByRole('button', { name: '重试正文', exact: true }).click();
  await rows.last().waitFor();
  assert.equal(await rows.count(), 3000);
  const sync = page.getByRole('button', {name:'回到当前播放位置并同步音频',exact:true});
  assert.equal(await sync.count(), 0, 'same default sync state as Web');
  await page.evaluate(() => window.dispatchEvent(new Event('pnlab:toggle-transcript-sync')));
  await sync.waitFor();
  const reads = await page.evaluate(() => window.asrTest.calls.filter(c => c.method === 'segments').length);
  await page.waitForTimeout(2100);
  assert.equal(await page.evaluate(() => window.asrTest.calls.filter(c => c.method === 'segments').length), reads, 'polling must not reread same generation');
  const tabHistory = await page.evaluate(() => history.length);
  await page.locator('#transcript-sentence-99').scrollIntoViewIfNeeded();
  const savedScroll = await page.evaluate(() => scrollY);
  await selectTab(page, '节目说明');
  await page.locator('.workspace-content-shownotes').waitFor();
  assert.equal(await rows.count(), 0, 'Reader unmounts while the document owner retains text');
  await selectTab(page, '逐字稿');
  await page.waitForFunction(y => Math.abs(scrollY - y) <= 1, savedScroll);
  assert.equal(await rows.count(), 3000);
  for (const tab of ['摘要', '思维导图', '片段', '关键词', '高亮']) {
    await selectTab(page, tab);
    const expected = ['摘要', '关键词', '思维导图', '高亮'].includes(tab)
      ? '本集尚无已保存的 AI 内容，请从“管理本集内容”生成。'
      : '还没有片段。可以从播放器或逐字稿创建。';
    await page.locator('.workspace-content').getByText(expected, {exact:true}).waitFor();
  }
  await selectTab(page, '逐字稿');
  await page.waitForFunction(y => Math.abs(scrollY - y) <= 1, savedScroll);
  assert.equal(await page.evaluate(() => history.length), tabHistory, 'tab selection replaces history');
  assert.equal(await page.evaluate(() => window.asrTest.calls.filter(c => c.method === 'segments').length), reads, 'tab switches must not reread the document');
  assert.equal(await sync.count(), 1, 'sync disabled survives tab remount');
  await sync.click();
  await selectTab(page, '节目说明');
  await selectTab(page, '逐字稿');
  assert.equal(await sync.count(), 0, 'sync enabled survives tab remount');
  const clockReads = await page.evaluate(() => window.asrTest.calls.filter(c => ['segments','playEpisode','playerCommand'].includes(c.method)).length);
  for (const [value, sentence] of [['42',21],['-1',0],['Infinity',0],['bad',0],['0',0]]) {
    await page.evaluate(value => { location.hash = `/dashboard/episodes/1?tab=transcript&t=${value}`; }, value);
    await page.waitForFunction(id => document.querySelector(`#transcript-sentence-${id}`)?.classList.contains('active'), sentence);
  }
  assert.equal(await page.evaluate(() => window.asrTest.calls.filter(c => ['segments','playEpisode','playerCommand'].includes(c.method)).length), clockReads,
    'deep-link display cursor neither plays nor reloads the transcript');
  if (width >= 1024) {
    await page.evaluate(() => { location.hash = '/dashboard/episodes/1?tab=summary&t=42&layout=player'; });
    await page.waitForFunction(() => document.querySelector('.workspace-player-card .expanded-player-times')?.textContent.includes('0:42'));
    await page.getByRole('button',{name:'普通单栏',exact:true}).click();
  }
  await page.evaluate(() => { location.hash = '/dashboard/episodes/1?tab=transcript&t=0&layout=content'; });
  await page.waitForFunction(() => document.querySelector('#transcript-sentence-0')?.classList.contains('active'));
  await verifyNativeSplit(page,width,out);
  await page.locator('#transcript-sentence-0').scrollIntoViewIfNeeded();
  await page.screenshot({ path: new URL(width + '-transcript-top.png', out).pathname });
  const beforePlay = await page.evaluate(() => window.asrTest.calls.length);
  await page.locator('.transcript-turn').first().getByRole('button').click();
  await page.waitForFunction(n => window.asrTest.calls.slice(n).some(c => c.method === 'playEpisode'), beforePlay);
  const commands = await page.evaluate(n => window.asrTest.calls.slice(n).filter(c => ['playEpisode', 'playerCommand'].includes(c.method)), beforePlay);
  assert.deepEqual(commands, [{ method: 'playEpisode', options: { episodeID: 1, startAt: 0 } }]);
  await page.evaluate(() => { location.hash = '/dashboard/episodes/1?tab=transcript&t=42&layout=content'; });
  await page.waitForFunction(() => new URL(location.hash.slice(1),location.href).searchParams.get('t') === '42');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.locator('#transcript-sentence-0').evaluate(node => node.classList.contains('active')), true,
    'current Native playback overrides a display-only deep-link cursor');
  await verifyNativeSplit(page,width,out,true);

  const beforeLocate = await page.evaluate(() => ({
    media: window.asrTest.calls.filter(c => ['playEpisode','playerCommand'].includes(c.method)).length,
    pages: window.asrTest.calls.filter(c => c.method === 'segments').length,
  }));
  await page.evaluate(() => { window.location.hash = '/dashboard/episodes/1?tab=transcript&locate=42'; });
  await page.waitForFunction(() => document.querySelector('#transcript-sentence-21')?.closest('.transcript-turn')?.classList.contains('located'));
  const locateHistoryLength = await page.evaluate(() => history.length);
  for (let repeat = 0; repeat < 2; repeat++) {
    await page.locator('#transcript-sentence-2999').scrollIntoViewIfNeeded();
    await page.getByRole('button', { name: '定位播放位置', exact: true }).click();
    await page.waitForFunction(() => {
      const e=document.querySelector('#transcript-sentence-0'),r=e?.getBoundingClientRect();
      return e?.closest('.transcript-turn')?.classList.contains('located') && r.top>=0 && r.top<innerHeight;
    });
    assert.match(await page.evaluate(() => location.hash), /locate=0/);
    assert.equal(await page.evaluate(() => history.length), locateHistoryLength, 'same-page locate must replace, not grow the Back stack');
    await page.waitForTimeout(2100);
  }
  assert.deepEqual(await page.evaluate(() => ({
    media: window.asrTest.calls.filter(c => ['playEpisode','playerCommand'].includes(c.method)).length,
    pages: window.asrTest.calls.filter(c => c.method === 'segments').length,
  })), beforeLocate, 'navigation/locate must not play, seek, or reread the generation');

  await page.getByRole('button', { name: '搜索逐字稿', exact: true }).click();
  await page.getByRole('textbox', { name: '搜索内容', exact: true }).fill('第2999段');
  await page.getByRole('button', { name: '开始搜索', exact: true }).click();
  const result = page.locator('.transcript-search-list button').filter({ hasText: '第2999段' });
  await result.click();
  await page.getByRole('button', { name: '关闭搜索', exact: true }).click();
  await page.locator('#transcript-sentence-2999').scrollIntoViewIfNeeded();
  assert.equal(await rows.count(), 3000, 'offscreen text remains selectable');

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://127.0.0.1:5174' });
  await page.getByRole('button', { name: '更多逐字稿操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '复制完整逐字稿', exact: true }).click();
  await page.locator('.episode-action-notice').filter({hasText:'完整逐字稿已复制，包含时间点和说话人。'}).waitFor();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(copied, /第1版原文第0段/); assert.match(copied, /第1版原文第2999段/);
  assert.equal((copied.match(/第1版原文第\d+段/g) || []).length, 3000);

  // Cross-page boundary 99 -> 101 is one continuous native DOM Range.
  await page.locator('#transcript-sentence-99').scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    const first=document.querySelector('#transcript-sentence-99'),last=document.querySelector('#transcript-sentence-101');
    const range=document.createRange(); range.setStart(first.firstChild,0);range.setEnd(last.firstChild,last.firstChild.textContent.length);
    const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
    first.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
  });
  await page.locator('.transcript-sentence-actions').waitFor();
  assert.equal(await page.locator('[data-transcript-id].selected').count(), 3);
  await page.locator('.transcript-sentence-actions').getByRole('button', { name: '复制', exact: true }).click();
  const selectionCopy = await page.evaluate(() => navigator.clipboard.readText());
  for (const id of [99,100,101]) assert.match(selectionCopy, new RegExp(`第1版原文第${id}段`));
  await page.locator('.transcript-sentence-actions').getByRole('button', { name: '分享', exact: true }).click();
  await page.getByRole('button', { name: '复制链接', exact: true }).click();
  await page.getByText('本机逐字稿没有公开分享链接。', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), selectionCopy);
  await page.getByRole('button', { name: '下载', exact: true }).click();
  // The card is a .txt through the Share Sheet with no page URL (the device has no public link).
  await page.waitForFunction(() => window.asrTest.calls.some(call => call.method === 'shareTextFile'));
  const card = await page.evaluate(() => window.asrTest.calls.find(call => call.method === 'shareTextFile').options);
  assert.match(card.fileName, /^highlight-\d+\.txt$/); assert.match(card.text, /“第1版原文第99段/);
  assert.doesNotMatch(card.text, /https?:|capacitor:|localhost/);
  await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('dialog').waitFor({state:'detached'});
  const geometry = await page.locator('.sentence-transcript').evaluate(node => ({ width: node.clientWidth, scrollWidth: node.scrollWidth }));
  assert.ok(geometry.scrollWidth <= geometry.width + 1);
  const pages = await page.evaluate(() => window.asrTest.calls.filter(c => c.method === 'segments').map(c => c.options));
  assert.ok(pages.every(p => p.limit === 100 && p.episodeID === 1 && p.offset % 100 === 0));

  // Remount with an intentionally held old read, then publish the replacement.
  await page.evaluate(() => { window.asrTest.segmentDelay = 4500; window.location.hash = '#/dashboard/episodes'; });
  await page.getByRole('link', { name: '真实边界隔离测试单集', exact: true }).click();
  await selectTab(page, '逐字稿');
  await page.getByText('正在读取完整逐字稿…', { exact: true }).waitFor();
  await openContentManagement(page);
  await page.getByRole('combobox', { name: '选择转录服务', exact: true }).click();
  await page.getByRole('option', { name: '测试转录服务', exact: true }).click();
  await page.locator('.settings-info-dialog').getByRole('button', { name: '重新识别', exact: true }).click();
  await page.getByRole('button', { name: '继续', exact: true }).click();
  await page.locator('.episode-process-dialog').waitFor({ state: 'detached' });
  assert.equal(await page.getByText('原始 ASR 逐字稿 · 3000 段', { exact: true }).count(), 1);
  await closeContentManagement(page);
  await page.evaluate(() => { window.asrTest.segmentDelay = 0; window.completeASR(); });
  await page.waitForFunction(() => document.querySelector('#transcript-sentence-0')?.textContent.includes('第2版原文'));
  await page.waitForTimeout(4700);
  assert.equal(await rows.filter({ hasText: '第1版原文' }).count(), 0);
  assert.equal(await rows.count(), 3000);
  return { segments: 3000, pages: pages.length, fullCopy: true, searchLast: true, crossPageSelection: true,
    localURLNotShared: true, deepLinkLocate: true, repeatedPlayerLocate: true, locateHasNoMediaCommands: true,
    geometry, replacementDiscardsOldReads: true, tabScrollRestored: true, tabSwitchDoesNotRead: true, tabSyncPreserved: true, unavailableTabsTruthful: true };
}
