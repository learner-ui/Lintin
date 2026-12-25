import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { nativeFixture } from './mobile-episode-fixture.mjs';
import { createEpisodeRouteCssFixture, createEpisodeRouteCssAudit, installEpisodeRouteCssFixtureRoutes } from './episode-route-css-fixture.mjs';

// Isolated native-port fixture; no real provider or media traffic.
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const page = await context.newPage();
const errors = []; page.on('pageerror', error => errors.push(String(error)));
await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
await nativeFixture(page, { id: 100, title: '边界测试' });
await page.addInitScript(() => { window.episodeTest.failProvider = true; window.episodeTest.failRead = true; });
try {
  await page.goto('http://127.0.0.1:5174/#/dashboard/episodes/100');
  await page.getByRole('alert').filter({ hasText: '无法读取单集' }).waitFor();
  await page.evaluate(() => { window.episodeTest.failRead = false; });
  await page.getByRole('button', { name: '重试读取', exact: true }).click();
  await page.locator('.episode-hero h1').filter({ hasText: '边界测试' }).waitFor();
  await page.getByRole('alert').filter({ hasText: '无法读取服务配置' }).waitFor();
  await page.locator('.episode-actions .play-button').click();
  await page.waitForFunction(() => document.querySelector('.episode-actions .play-button').textContent.includes('暂停'));
  await page.locator('.episode-actions .play-button').click();
  console.log('PASS metadata retry and provider failure independent of playback');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('.episode-actions .more-button').click();
  await page.locator('#episode-action-menu[data-state="open"]').waitFor();
  const motionStyle = node => ({ duration: getComputedStyle(node).animationDuration, name: getComputedStyle(node).animationName });
  const animation = await page.locator('#episode-action-menu').evaluate(motionStyle);
  const web = await context.newPage();
  const fixture = createEpisodeRouteCssFixture();
  await installEpisodeRouteCssFixtureRoutes(web, fixture, createEpisodeRouteCssAudit(), 'http://127.0.0.1:3419');
  await web.emulateMedia({ reducedMotion: 'reduce' });
  await web.goto(`http://127.0.0.1:3419/dashboard/episodes/${fixture.ids.unprocessed}`);
  await web.locator('.episode-actions .more-button').click();
  assert.deepEqual(animation, await web.locator('#episode-action-menu').evaluate(motionStyle));
  // Existing Web still animates this menu under reduce. Preserve parity and
  // report this shared accessibility gap, rather than inventing a Mobile motion.
  console.log('EXISTING WEB GAP reduced-motion menu', animation);
  await web.close();
  await page.locator('.episode-hero h1').click();
  await page.locator('#episode-action-menu').waitFor({ state: 'detached' });
  console.log('PASS reduced-motion Web parity and outside pointer dismissal');

  await page.evaluate(() => { window.episodeTest.delay = 300; });
  await page.locator('.episode-navigation a').last().click();
  await page.waitForFunction(() => location.hash.endsWith('/101'));
  await page.locator('.episode-topbar-back').click();
  await page.locator('.episode-hero h1').filter({ hasText: /^边界测试$/ }).waitFor();
  await page.waitForTimeout(450);
  assert.equal(await page.locator('.episode-hero h1').textContent(), '边界测试');
  await page.evaluate(() => { window.episodeTest.failState = true; });
  await page.locator('.episode-actions .more-button').click();
  await page.getByRole('menuitem', { name: '收藏', exact: true }).click();
  await page.locator('.episode-navigation a').last().click();
  await page.locator('.episode-hero h1').filter({ hasText: /^下一集$/ }).waitFor();
  await page.waitForTimeout(450);
  assert.equal(await page.getByRole('alert').filter({ hasText: '状态保存失败' }).count(), 0);
  assert.deepEqual(errors, []);
  assert.equal(await page.evaluate(() => window.episodeTest.calls.filter(call => ['start', 'startDownload', 'importFeed'].includes(call.method)).length), 0);
  console.log('PASS stale route read/action isolation and zero processing writes');
} finally { await context.close(); await browser.close(); }
