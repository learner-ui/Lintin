import assert from 'node:assert/strict';
import {writeFileSync, mkdirSync} from 'node:fs';
import {chromium} from 'playwright';
import {createNextServer} from '../../../web/tests/support/next-server.mjs';
import {createHomeRouteCssFixture,createHomeRouteCssAudit,installHomeRouteCssFixtureRoutes} from './home-route-css-fixture.mjs';
const out = new URL('../artifacts/20260918-home-editorial/', import.meta.url);
mkdirSync(out,{recursive:true});
const server=createNextServer({projectRoot:new URL('../../../web/',import.meta.url),port:3432});
const browser=await chromium.launch({channel:'chrome',headless:true});
const results=[];
await server.start();
try {
 for(const width of [320,390,768,1024,1440]) {
  const context=await browser.newContext({viewport:{width,height:900},isMobile:width<768,hasTouch:width<768});
  const page=await context.newPage();
  const fixture=createHomeRouteCssFixture(),audit=createHomeRouteCssAudit();
  fixture.homeDiscovery.collections[0].name='AI 与工作';
  fixture.homeDiscovery.collections[0].description='工作方式、职业技能与教育体系正在如何被 AI 改变';
  fixture.collections=structuredClone(fixture.homeDiscovery.collections);
  await installHomeRouteCssFixtureRoutes(page,fixture,audit,'http://127.0.0.1:3432');
  await page.route('**/api/discovery/collections',r=>r.fulfill({contentType:'application/json',body:JSON.stringify(fixture.collections)}));
  await page.goto('http://127.0.0.1:3432/dashboard/home');
  const card=page.locator('.podwise-home-collection-card').first();
  await card.waitFor(); await page.waitForTimeout(300);
  const measure=()=>card.evaluate(e=>{
   const rect=x=>{const r=x.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}};
   const art=e.querySelector('[data-collection-cover]'),t=e.querySelector('[data-collection-title]'),d=e.querySelector('[data-collection-description]');
   return {card:rect(e),art:rect(art),title:rect(t),description:rect(d),font:getComputedStyle(t).fontSize,weight:getComputedStyle(t).fontWeight,descFont:getComputedStyle(d).fontSize,radius:getComputedStyle(art).borderRadius,bg:getComputedStyle(art).backgroundImage,overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth,arrow:getComputedStyle(e.querySelector('.podwise-home-collection-count svg')).opacity};
  });
  const before=await measure();
  assert.equal(before.art.w,width<1024?224:256);assert.equal(before.art.h,width<1024?112:128);
  assert.equal(before.card.w,before.art.w+8);assert.equal(before.card.h,before.art.h+40);
  assert.equal(before.font,width<1024?'18px':'20px');assert.equal(before.weight,'400');assert.equal(before.descFont,width<1024?'14px':'16px');
  assert.equal(before.radius,'4px');assert(before.bg.includes('84, 116, 109'));assert(!before.overflow);
  assert(before.description.h<=40);assert(Math.abs(before.title.y+((before.description.y+before.description.h-before.title.y)/2)-(before.art.y+before.art.h/2))<1);
  if(width>=768) {await card.hover();await page.waitForTimeout(250);const hovered=await measure();assert.equal(hovered.arrow,'1');assert.deepEqual(hovered.card,before.card);}
  await page.screenshot({path:new URL(`local-home-${width}.png`,out).pathname});
  if(width<768) await card.tap(); else await card.click();
  await page.locator('.editorial-collection-detail').waitFor();
  await page.goBack();await card.waitFor();
  await page.locator('.podwise-home-collections header a').click();
  await page.locator('.editorial-collection-card').first().waitFor();
  assert.equal(await page.locator('[data-collection-cover]').first().evaluate(e=>e.getBoundingClientRect().height),width<1024?112:128);
  assert.equal(audit.mutations.length,0);
  results.push({width,...before,interaction:'home/detail/back/index passed'});
  console.log(width,'passed');await context.close();
 }
 writeFileSync(new URL('matrix.json',out),JSON.stringify(results,null,2));
} finally {await browser.close();await server.stop();}
