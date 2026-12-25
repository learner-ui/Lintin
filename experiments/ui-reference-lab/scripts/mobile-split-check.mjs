import assert from 'node:assert/strict';

const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const counts = page => page.evaluate(() => ({
  pages: window.asrTest.calls.filter(c => c.method === 'segments').length,
  media: window.asrTest.calls.filter(c => ['playEpisode','playerCommand'].includes(c.method)).length,
  connections: window.asrTest.calls.filter(c => c.method === 'playerState').length,
  history: history.length,
}));

export async function verifyNativeSplit(page, width, out, active = false) {
  const before = await counts(page);
  if (width < 1024) {
    assert.equal(await page.getByRole('group',{name:'阅读布局',exact:true}).isVisible(), false);
    assert.equal(await page.locator('.episode-layout.is-split').count(),0);
    return;
  }
  await page.getByRole('button',{name:'逐字稿双栏',exact:true}).click();
  await page.getByRole('complementary',{name:'逐字稿侧栏',exact:true}).waitFor();await settle(page);
  assert.equal(await page.getByRole('tab',{name:'逐字稿',exact:true}).count(),0);
  assert.equal(await page.locator('.sentence-transcript').count(),1);
  const pane=page.locator('.workspace-pane-scroll');
  await page.locator('#transcript-sentence-2999').scrollIntoViewIfNeeded();
  assert.ok(await pane.evaluate(e=>e.scrollTop>0),'the original pane owns Reader scrolling');
  const original=await page.locator('.workspace-side-panel').boundingBox();
  await page.getByRole('button',{name:'交换左右两栏',exact:true}).click();await settle(page);
  const swapped=await page.locator('.workspace-side-panel').boundingBox();
  assert.ok(swapped.x<original.x,'swap moves the pane to the left');
  await page.getByRole('button',{name:'交换左右两栏',exact:true}).click();
  await page.getByRole('button',{name:'关闭逐字稿侧栏',exact:true}).click();await settle(page);
  assert.equal(await page.locator('.workspace-side-panel').count(),0);
  await page.getByRole('button',{name:'播放中心双栏',exact:true}).click();await settle(page);
  const surface=page.locator('.workspace-player-card');await surface.waitFor();
  assert.equal(await surface.count(),1);
  assert.equal(await page.locator('audio,video').count(),0,'no second browser media engine');
  if (!active) {
    await surface.getByRole('button',{name:'前进 30 秒',exact:true}).click();
    assert.match(await surface.locator('.expanded-player-times').textContent(),/0:30/);
    await surface.getByRole('button',{name:'播放设置',exact:true}).click();
    await page.getByRole('dialog').waitFor();await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({state:'detached'});
    await surface.getByRole('button',{name:'逐字稿',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('#transcript-sentence-15')?.closest('.transcript-turn')?.classList.contains('located'));
  } else {
    assert.equal(await surface.locator('button[aria-label="暂停"]').count(),1,'same native playing snapshot');
    assert.equal(await surface.evaluate(e=>e.classList.contains('stable-workspace-player')),true);
  }
  await page.screenshot({path:new URL(`${width}-split-${active?'active':'idle'}.png`,out).pathname});
  await page.getByRole('button',{name:'普通单栏',exact:true}).click();await settle(page);
  await page.getByRole('tab',{name:'逐字稿',exact:true}).click();await settle(page);
  assert.equal(await page.locator('.sentence-transcript').count(),1);
  assert.deepEqual(await counts(page),before,'layout/preview/locate do not play, reread, reconnect, or grow history');
}
