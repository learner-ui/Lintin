import assert from 'node:assert/strict';

/** Actual shared Hook + HashRouter, isolated fixture data; no native/media writes. */
export async function verifyLibraryReturn(page) {
  const width = page.viewportSize().width;
  const targetID = width === 390 ? 330 : 30;
  await page.evaluate(count => { history.scrollRestoration = 'manual'; window.feedTest.extraEpisodes = count; }, width === 390 ? 360 : 60);
  await page.getByRole('button', { name: '刷新当前节目列表', exact: true }).click();
  await page.getByRole('button', { name: '加载更多', exact: true }).click();
  if (width === 390) for (let pageIndex = 2; pageIndex < 14; pageIndex++) await page.getByRole('button', { name: '加载更多', exact: true }).click();
  const link = page.locator(`.library-episode-main[href="#/dashboard/episodes/${targetID}"]`);
  await link.waitFor();
  await link.evaluate(element => {
    const target = document.querySelector('.library-scrollarea') || window;
    const y = target === window ? scrollY : target.scrollTop;
    target.scrollTo({ top: y + element.getBoundingClientRect().top - 220, behavior: 'instant' });
  });
  const before = await link.evaluate(element => ({ y: (document.querySelector('.library-scrollarea') || document.scrollingElement).scrollTop, top: element.getBoundingClientRect().top }));
  assert.ok(before.y > 500, 'fixture must exercise a genuinely scrolled list');
  await link.click();
  await page.waitForURL(`**/#/dashboard/episodes/${targetID}`);
  await page.locator('.episode-hero h1').filter({ hasText: `返回测试 ${targetID}` }).waitFor();
  await page.goBack();
  await page.waitForURL('**/#/dashboard/episodes');
  await link.waitFor();
  await page.waitForFunction(({ top, targetID }) => {
    const element = document.querySelector(`.library-episode-main[href="#/dashboard/episodes/${targetID}"]`);
    return element && Math.abs(element.getBoundingClientRect().top - top) < 2;
  }, { top: before.top, targetID });
  assert.equal(await page.evaluate(() => history.state?.pnlabLibraryReturn ?? null), null, 'return point consumed on its own entry');
  // A real wheel event must release the anchor rather than fight further user movement.
  await page.mouse.wheel(0, -120);
  // Playwright wheel dispatch returns before the compositor applies the native scroll.
  await page.waitForFunction(y => (document.querySelector('.library-scrollarea') || document.scrollingElement).scrollTop < y - 40, before.y);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.evaluate(() => {
    const target = document.querySelector('.library-scrollarea') || window;
    target.scrollTo({ top: 50, behavior: 'instant' });
    const spacer = document.createElement('div');
    spacer.id = 'return-resize-fixture'; spacer.style.height = '20px';
    document.body.append(spacer);
  });
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => (document.querySelector('.library-scrollarea') || document.scrollingElement).scrollTop), 50,
    'resize after user input cannot reclaim the old anchor');
  await page.evaluate(() => { document.getElementById('return-resize-fixture').remove(); window.scrollTo(0, 0); });
  // Leave for Settings › Developer (the account menu route on Web) through a real navigation.
  await page.evaluate(() => { window.location.hash = '/dashboard/settings?section=developer'; });
  await page.waitForURL('**/#/dashboard/settings?section=developer');
  // A fresh navigation (not history Back) creates the new library entry under test.
  await page.evaluate(() => { window.location.hash = '/dashboard/episodes'; });
  await page.waitForURL('**/#/dashboard/episodes');
  assert.equal(await page.evaluate(() => history.state?.pnlabLibraryReturn ?? null), null, 'new library entry cannot inherit old return point');
  await page.evaluate(() => { window.feedTest.extraEpisodes = 0; history.scrollRestoration = 'auto'; });
  await page.getByRole('button', { name: '刷新当前节目列表', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.library-episode-main[href="#/dashboard/episodes/30"]'));
}
