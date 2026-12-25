import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { discoveryNativeFixture } from './mobile-discovery-fixture.mjs';
import { contextOptions, MOBILE, widths } from './mobile-parity-helpers.mjs';
const out = new URL('../artifacts/2026-09-29-home-insets/', import.meta.url);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
try {
 for (const width of widths) {
  const context = await browser.newContext(contextOptions(width));
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await discoveryNativeFixture(page);
  await page.addInitScript(() => {
   localStorage.setItem('shengzhi-locale', 'en'); localStorage.setItem('shengzhi-theme', 'light');
   window.discoveryTest.holdHome = true;
  });
  await page.goto(`${MOBILE}/#/dashboard/home`);
  await page.locator('[data-home-skeleton]').first().waitFor();
  await page.evaluate(() => {
   document.documentElement.style.setProperty('--app-safe-top','62px');
   document.documentElement.style.setProperty('--app-safe-bottom','34px');
  });
  assert.equal(await page.locator('[data-home-skeleton]').count(), 7);
  assert.equal(await page.locator('[data-home-section] header').count(), 7);
  assert.equal(await page.locator('[data-home-empty-state]').count(), 0);
  if(width === 390) await page.screenshot({path: new URL('loading-390.png',out).pathname,fullPage:true});
  await page.evaluate(() => { window.discoveryTest.holdHome = false; window.discoveryTest.releaseHome(); });
  await page.locator('.podwise-home-collection-card').first().waitFor();
  await page.waitForFunction(() => window.discoveryTest.calls.some(c=>c.plugin==='SystemBars' && c.options.style==='LIGHT'));
  // Theme bridge must follow resolved app appearance, independent of system setting.
  await page.evaluate(() => { document.documentElement.dataset.theme='dark'; });
  await page.waitForFunction(() => window.discoveryTest.calls.some(c=>c.plugin==='SystemBars' && c.options.style==='DARK'));
  await page.evaluate(() => { document.documentElement.dataset.theme='light'; });
  for (const player of [false,true]) {
   if(player) {
    await page.evaluate(async () => { await window.Capacitor.nativePromise('LintinLibrary','playEpisode',{episodeID:960001}); });
    await page.locator('.global-player').waitFor();
   }
   await page.evaluate(() => window.scrollTo({top:document.documentElement.scrollHeight,behavior:"instant"}));
   await page.waitForTimeout(400);
   const bounds = await page.evaluate(() => {
    const button=document.querySelector('.podwise-home-customize-trigger'), r=button.getBoundingClientRect();
    const blocker=document.querySelector('.global-player') ?? (innerWidth<1024 ? document.querySelector('.mobile-nav') : null);
    const top=blocker?.getBoundingClientRect().top ?? innerHeight;
    const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
    return {padding:getComputedStyle(document.querySelector(".page-frame")).paddingBottom,scrollY,scrollHeight:document.documentElement.scrollHeight,innerHeight,bottom:r.bottom,blockerTop:top,clickable:button.contains(hit),overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth};
   });
   assert.ok(bounds.bottom<=bounds.blockerTop-8,JSON.stringify({width,player,bounds}));
   assert.equal(bounds.clickable,true); assert.equal(bounds.overflow,false);
   await page.getByRole('button',{name:'Customize',exact:true}).click();
   const drawer=page.getByRole('dialog'); await drawer.waitFor(); await page.waitForTimeout(600);
   const header=await drawer.locator('header').boundingBox(); assert.ok(header.y>=62);
   const close=await page.locator('.podwise-home-customize-close').boundingBox(); assert.ok(close.y>=62);
   await drawer.getByRole('button',{name:'Cancel',exact:true}).scrollIntoViewIfNeeded();
   const cancel=await drawer.getByRole('button',{name:'Cancel',exact:true}).boundingBox();
   assert.ok(cancel.y+cancel.height <= page.viewportSize().height-34);
   if(width===390) await page.screenshot({path:new URL(`drawer-player-${player}-390.png`,out).pathname});
   await drawer.getByRole('button',{name:'Cancel',exact:true}).click(); await drawer.waitFor({state:'detached'});
   results.push({width,player,bounds,headerTop:header.y,cancelBottom:cancel.y+cancel.height,pass:true});
  }
  await page.waitForTimeout(3000); assert.deepEqual(errors,[]);
  await context.close();
 }
} finally { await browser.close(); writeFileSync(new URL('report.json',out),JSON.stringify(results,null,2)); }
console.log(JSON.stringify(results));
