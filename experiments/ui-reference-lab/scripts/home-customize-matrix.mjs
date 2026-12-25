import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {createNextServer} from '../../../web/tests/support/next-server.mjs';
import {createHomeRouteCssFixture,createHomeRouteCssAudit,installHomeRouteCssFixtureRoutes} from './home-route-css-fixture.mjs';
const out=new URL(process.env.HOME_CUSTOMIZE_ARTIFACTS || '../artifacts/20260918-home-customize/',import.meta.url);
const server=createNextServer({projectRoot:new URL('../../../web/',import.meta.url),port:3433});
const browser=await chromium.launch({channel:'chrome',headless:true});
const results=[];
await server.start();
try {
 for(const [width,locale] of [[320,'en'],[390,'en'],[768,'en'],[1024,'en'],[1440,'en'],[390,'zh'],[1440,'zh']]) {
  const context=await browser.newContext({viewport:{width,height:900},isMobile:width<768,hasTouch:width<768});
  const page=await context.newPage();page.setDefaultTimeout(6000);
  await page.addInitScript(locale=>localStorage.setItem('shengzhi-locale',locale),locale);
  const fixture=createHomeRouteCssFixture(),audit=createHomeRouteCssAudit();
  await installHomeRouteCssFixtureRoutes(page,fixture,audit,'http://127.0.0.1:3433');
  await page.goto('http://127.0.0.1:3433/dashboard/home');
  const trigger=page.locator('.podwise-home-customize-trigger'),dialog=page.locator('[role=dialog]'),rows=page.locator('[data-customize-section]');
  await trigger.waitFor();await page.waitForTimeout(250);
  const headings=await page.locator('.podwise-home-section > header h1,.podwise-home-section > header h2').evaluateAll(es=>es.map(e=>({font:getComputedStyle(e).fontSize,weight:getComputedStyle(e).fontWeight,gap:getComputedStyle(e.parentElement).gap})));
  assert(headings.every(e=>e.font===(width<1024?'18px':'20px')&&e.weight==='400'&&e.gap==='4px'));

  await page.evaluate(()=>scrollTo({top:document.documentElement.scrollHeight,behavior:"instant"}));
  const bottom=await trigger.evaluate(e=>innerHeight-e.getBoundingClientRect().bottom);
  assert.equal(bottom,width<640?72:width<1024?80:24,'Home no-player reserve');
  const order=()=>rows.evaluateAll(es=>es.map(e=>e.dataset.customizeSection));
  const open=async()=>{await trigger.click();await dialog.waitFor();await page.waitForTimeout(550)};
  await open();const original=await order();
  const geometry=await dialog.evaluate(e=>{const r=e.getBoundingClientRect(),list=e.querySelector('.podwise-home-customize-list').getBoundingClientRect(),f=e.querySelector('footer').getBoundingClientRect();return {x:r.x,width:r.width,listY:list.y,listH:list.height,footerY:f.y,footerBottom:f.bottom,blur:getComputedStyle(e.parentElement).backdropFilter,animation:getComputedStyle(e).animationDuration}});
  assert.equal(geometry.width,Math.min(384,width*.8));assert.equal(geometry.blur,'blur(4px)');assert.equal(geometry.animation,'0.5s');
  assert(Math.abs(geometry.footerY-(width<640?788:geometry.listY+404+16))<1);
  assert.equal(geometry.footerBottom,width<640?876:geometry.footerY+88);
  const a=await rows.first().boundingBox(),b=await rows.nth(4).boundingBox();
  await page.mouse.move(a.x+35,a.y+20);await page.mouse.down();await page.mouse.move(a.x+45,a.y+30,{steps:3});
  await page.mouse.move(a.x+70,b.y+20,{steps:18});
  const active=await page.locator('.is-dragging').evaluate(e=>({x:e.getBoundingClientRect().x,opacity:getComputedStyle(e).opacity,shadow:getComputedStyle(e).boxShadow,outline:getComputedStyle(e).outline,outlineStyle:getComputedStyle(e).outlineStyle,outlineWidth:getComputedStyle(e).outlineWidth,outlineColor:getComputedStyle(e).outlineColor,borderColor:getComputedStyle(e).borderColor,radius:getComputedStyle(e).borderRadius,transform:getComputedStyle(e).transform}));
  assert.equal(active.outlineStyle,'solid');assert.equal(active.outlineWidth,'1px');assert.equal(active.outlineColor,'rgb(233, 226, 216)');assert.equal(active.radius,'4px');
  assert.equal(active.opacity,'1');assert.equal(active.shadow,'none');assert(Math.abs(active.x-a.x)<1);assert(active.transform.startsWith('matrix(1, 0, 0, 1'));
  assert.deepEqual(await order(),original,'DOM order changes only once on release');
  await page.mouse.up();await page.waitForTimeout(120);
  assert(await rows.evaluateAll(es=>es.every(e=>getComputedStyle(e).outlineStyle==='none')),'drop clears drag outline');
  const moved=await order();assert.equal(moved[4],original[0]);assert.equal(moved[0],original[1]);
  // One movement must reorder too: a distance activation threshold used to consume it.
  for (const [from,to,expected] of [[4,0,original],[0,4,moved]]) {
    const source=await rows.nth(from).boundingBox(),target=await rows.nth(to).boundingBox();
    await page.mouse.move(source.x+35,source.y+20);await page.mouse.down();
    await page.locator('.is-dragging').waitFor();
    await page.mouse.move(target.x+35,target.y+20);await page.waitForTimeout(60);
    await page.mouse.up();await page.waitForTimeout(80);
    assert.deepEqual(await order(),expected,'single-movement reverse/forward drag');
  }
  if(width<768) {
    await rows.first().locator('button').first().evaluate(e=>{window.__touchTarget=e;const r=e.getBoundingClientRect();window.__touchPoint={x:r.x+30,y:r.y+18};const t=new Touch({identifier:1,target:e,clientX:r.x+30,clientY:r.y+18});e.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,cancelable:true,touches:[t],changedTouches:[t]}))});
    await page.waitForTimeout(220);await page.locator('.is-dragging').waitFor();
    await page.evaluate(()=>{const e=window.__touchTarget,p=window.__touchPoint,t=new Touch({identifier:1,target:e,clientX:p.x+80,clientY:p.y+60});e.dispatchEvent(new TouchEvent('touchmove',{bubbles:true,cancelable:true,touches:[t],changedTouches:[t]}))});
    await page.waitForTimeout(60);await page.evaluate(()=>window.__touchTarget.dispatchEvent(new TouchEvent('touchcancel',{bubbles:true,cancelable:true,touches:[],changedTouches:[]})));
    await page.waitForTimeout(80);assert.equal(await page.locator('.is-dragging').count(),0);assert.deepEqual(await order(),moved);
  }

  await rows.first().locator('button').first().focus();await page.keyboard.press('Space');await page.locator('.is-dragging').waitFor();await page.waitForTimeout(60);await page.keyboard.press('ArrowDown');await page.waitForTimeout(80);await page.keyboard.press('Escape');await page.waitForTimeout(100);
  assert(await rows.evaluateAll(es=>es.every(e=>getComputedStyle(e).outlineStyle==='none')),'cancel clears drag outline');
  assert(await dialog.isVisible(),'Escape cancels drag only');assert.deepEqual(await order(),moved);
  await rows.first().locator('button').first().focus();await page.keyboard.press('Space');await page.locator('.is-dragging').waitFor();await page.waitForTimeout(60);await page.keyboard.press('ArrowDown');await page.waitForTimeout(80);await page.keyboard.press('Space');await page.waitForTimeout(100);
  assert.equal((await order())[1],moved[0]);
  const toggle=rows.first().locator('.podwise-home-visibility-toggle'); if(width<768)await toggle.tap();else await toggle.click();
  assert.equal(await toggle.getAttribute('aria-pressed'),'false');assert.equal(await page.locator('.is-dragging').count(),0);
  await page.screenshot({path:new URL(`local-${width}-${locale}.png`,out).pathname});
  await page.locator('.podwise-home-customize-close').focus();await page.keyboard.press('Tab');assert(await rows.first().locator('button').first().evaluate(e=>e===document.activeElement));
  await page.locator('.podwise-home-customize-drawer footer button').last().evaluate(e=>e.addEventListener('click',()=>setTimeout(()=>{window.__exitFrame={mounted:!!document.querySelector('[role=dialog]'),closing:!!document.querySelector('.is-closing'),duration:getComputedStyle(document.querySelector('.podwise-home-customize-drawer')).animationDuration}},100),{once:true}));
  await page.locator('.podwise-home-customize-drawer footer button').last().click();await dialog.waitFor({state:'detached'});assert.deepEqual(await page.evaluate(()=>window.__exitFrame),{mounted:true,closing:true,duration:'0.3s'});
  assert(await trigger.evaluate(e=>e===document.activeElement));
  await open();assert.deepEqual(await order(),original);assert.equal(await rows.first().locator('.podwise-home-visibility-toggle').getAttribute('aria-pressed'),'true');
  await rows.first().locator('button').first().focus();await page.keyboard.press('Space');await page.locator('.is-dragging').waitFor();await page.waitForTimeout(60);await page.keyboard.press('ArrowDown');await page.waitForTimeout(80);await page.keyboard.press('Space');await page.waitForTimeout(100);
  const saved=await order();await page.locator('.podwise-home-customize-save').click();await dialog.waitFor({state:'detached'});await page.reload();await trigger.waitFor();await open();assert.deepEqual(await order(),saved);
  await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
  await page.emulateMedia({reducedMotion:'reduce'});await open();assert.equal(await dialog.evaluate(e=>getComputedStyle(e).animationName),'none');
  await page.setViewportSize({width,height:500});
  await page.locator('.podwise-home-customize-drawer footer button').last().scrollIntoViewIfNeeded();await page.locator('.podwise-home-customize-drawer footer button').last().click();await dialog.waitFor({state:'detached'});
  assert.equal(audit.mutations.length,0);
  results.push({width,locale,bottom,...geometry,drag:active,passed:true});console.log(width,locale,'passed');await context.close();
 }
 writeFileSync(new URL('matrix.json',out),JSON.stringify(results,null,2));
}finally{await browser.close();await server.stop()}
