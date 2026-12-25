import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createPersonalListDetailFixture, createPersonalListDetailAudit, installPersonalListDetailFixtureRoutes } from './personal-list-detail-fixture.mjs';
const base = 'http://127.0.0.1:3000';
const output = new URL('../artifacts/' + new Date().toISOString().replace(/[:.]/g, '-') + '-list-kind-navigation/', import.meta.url);
mkdirSync(output, {recursive:true});
const browser = await chromium.launch({channel:'chrome', headless:true});
const results = [], kinds = ['episodes','podcasts','clips'];
const selectors = ['.collection-episode-list .library-episode-row','.collection-podcast-list .library-podcast-row','.episode-clip-card'];
try {
 for (const width of [320,390,768,1024,1440]) {
  const context = await browser.newContext({viewport:{width,height:900},hasTouch:width<1024,isMobile:width<1024});
  const page = await context.newPage(); page.setDefaultTimeout(10000); page.setDefaultNavigationTimeout(20000);
  const fixture=createPersonalListDetailFixture(), audit=createPersonalListDetailAudit();
  fixture.collection.preview_images_by_kind={episodes:['https://fixture.invalid/images/episode-1.png'],podcasts:['https://fixture.invalid/images/podcast.png'],clips:['https://fixture.invalid/images/clip.png']};
  await installPersonalListDetailFixtureRoutes(page,fixture,audit,base);
  await page.route('**/api/lists',route=>route.request().method()==='GET'?route.fulfill({json:[fixture.collection]}):route.fallback());
  for (const [index,kind] of kinds.entries()) {
   await page.goto(base+'/dashboard/lists?kind='+kind);
   const link=page.locator('.library-list-main');await link.waitFor();
   const href='/dashboard/lists/'+fixture.collection.id+'?kind='+kind;
   await page.waitForFunction(href=>document.querySelector('.library-list-main')?.getAttribute('href')===href,href);
   assert.equal(await page.locator('[role=tab][aria-selected=true]').last().innerText(),['节目','播客','片段'][index]);
   assert.equal(await link.locator('img').getAttribute('src'),fixture.collection.preview_images_by_kind[kind][0]);
   await page.locator('.library-list-menu-trigger').click();
   const dialog=page.getByRole('dialog');await dialog.waitFor();
   assert.equal(await dialog.locator('a').getAttribute('href'),href);
   await dialog.locator('a').click();await page.locator('.collection-detail-page').waitFor();
   for(const [i,selector] of selectors.entries())assert.equal(await page.locator(selector).count(),i===index?(i===0?2:1):0,'Wrong resource family in '+kind);
   assert.equal(await page.locator('.collection-detail-page').getAttribute('data-list-kind'),kind);
   const geometry=await page.evaluate(()=>({client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,visual:visualViewport.width}));
   assert.equal(geometry.client,geometry.scroll);assert.equal(Math.round(geometry.visual),width);
   await page.getByRole('button',{name:/更多列表操作|More list actions/}).click();
   assert.equal(await page.getByRole('menuitem').count(),kind==='episodes'?4:2,'Episode actions leaked');
   await page.keyboard.press('Escape');
   const search=page.locator('.collection-detail-search input');await search.fill('no-such-resource');await search.press('Enter');
   await page.locator('.collection-detail-empty').waitFor();for(const selector of selectors)assert.equal(await page.locator(selector).count(),0);
   await search.fill('');await search.press('Enter');await page.locator(selectors[index]).first().waitFor();
   await page.reload();await page.locator(selectors[index]).first().waitFor();
   for(const [i,selector] of selectors.entries())assert.equal(await page.locator(selector).count(),i===index?(i===0?2:1):0);
   await page.screenshot({path:new URL(width+'-'+kind+'.png',output).pathname,timeout:10000});
   results.push({width,kind,passed:true,geometry,href});
  }
  fixture.collection.kind='podcasts';
  await page.goto(base+'/dashboard/lists/'+fixture.collection.id+'?kind=clips');await page.locator(selectors[1]).waitFor();
  assert.equal(await page.locator(selectors[0]+','+selectors[2]).count(),0,'Query overrode stored type');
  fixture.collection.kind=null;
  await page.goto(base+'/dashboard/lists/'+fixture.collection.id+'?kind=unknown');await page.locator(selectors[0]).first().waitFor();
  assert.equal(await page.locator(selectors[1]+','+selectors[2]).count(),0,'Invalid kind exposed mixed data');
  assert.equal(audit.forbiddenRequests.length,0,JSON.stringify(audit.forbiddenRequests));assert.equal(audit.mutations.length,0);assert.equal(audit.externalRequests.length,0);
  console.log('Passed width',width);await context.close();
 }
}finally{await browser.close();}
writeFileSync(new URL('report.json',output),JSON.stringify({passed:results.length===15,results},null,2));
console.log('List kind navigation passed',results.length,'/15',output.pathname);
