import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
import { createSearchDirectoryFixture,createSearchDirectoryAudit,installSearchDirectoryFixtureRoutes } from './search-directory-fixture.mjs';
const out=new URL('../artifacts/20260918-search-scroll-pagination/',import.meta.url);
const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});const results=[];
try{
for(const width of [320,390,768,1024,1440]){
 const context=await browser.newContext({viewport:{width,height:900},isMobile:width<1024,hasTouch:width<1024});const page=await context.newPage();
 const f=createSearchDirectoryFixture({includeLocalPodcast:true});f.local.podcasts=Array.from({length:100},(_,i)=>({...f.local.podcasts[0],id:42+i,title:`半拿铁 Local ${i}`,description:'A '.repeat(65)}));
 const audit=createSearchDirectoryAudit();await installSearchDirectoryFixtureRoutes(page,f,audit);await page.addInitScript(()=>{localStorage.setItem('shengzhi-locale','en');document.addEventListener('DOMContentLoaded',()=>document.documentElement.style.scrollBehavior='auto');});
 await page.goto('http://127.0.0.1:3000/dashboard/search?q=半拿铁&tab=podcasts');
 await page.locator('.global-directory-card').first().waitFor();
 assert.equal(await page.locator('.global-podcast-results article').count(),10);
 assert.equal(await page.locator('.global-directory-card').count(),10,'mapped directory result stays in independent provider section');
 for(const y of [0,47,48,55,56,120,0]){
  await page.evaluate(y=>scrollTo({top:y,behavior:'instant'}),y);await page.waitForTimeout(80);
  const r=await page.locator('.global-search-tabs').evaluate(e=>({top:e.getBoundingClientRect().top,height:e.getBoundingClientRect().height}));
  assert.equal(r.top,Math.max((width<640?88:104)-y,width<640?40:48));assert.equal(r.height,47);
 }
 await page.evaluate(()=>scrollTo({top:120,behavior:'instant'}));await page.waitForTimeout(250);
 assert.equal(await page.locator('.dashboard-scroll-scrim').evaluate(e=>e.getBoundingClientRect().height),width<640?87:95);
 const rail=await page.locator('.global-directory-results > div:last-child').evaluate(e=>({display:getComputedStyle(e).display,overflow:getComputedStyle(e).overflowX,width:e.querySelector('a').getBoundingClientRect().width,cover:e.querySelector('a>span').getBoundingClientRect().width}));
 assert.equal(rail.display,'flex');assert.equal(rail.cover,width<1024?112:192);assert.equal(rail.width,width<1024?120:200);
 await page.locator('.global-directory-results > div:last-child').evaluate(e=>e.scrollLeft=250);
 assert.ok(await page.locator('.global-directory-results > div:last-child').evaluate(e=>e.scrollLeft)>0);
 const spacing=await page.locator('.global-search-pagination').evaluate(e=>{const select=e.querySelector('.search-page-select').getBoundingClientRect();const label=e.querySelector(':scope > span').getBoundingClientRect();return label.left-select.right;});assert.equal(spacing,8);
 const combo=page.getByRole('combobox',{name:'Select page',exact:true});await combo.scrollIntoViewIfNeeded();await combo.click();
 const box=page.getByRole('listbox',{name:'Select page',exact:true});await box.waitFor();await page.waitForTimeout(200);
 const bounds=await box.evaluate(e=>({rect:e.getBoundingClientRect().toJSON(),width:visualViewport.width,left:visualViewport.offsetLeft}));assert.equal(bounds.rect.width,128);assert.ok(bounds.rect.left>=bounds.left && bounds.rect.right<=bounds.left+bounds.width);
 assert.equal(await page.getByRole('option',{selected:true}).innerText(),'1');
 await page.screenshot({path:new URL(`${width}-menu.png`,out).pathname});
 await page.getByRole('option',{name:'2',exact:true}).click();assert.equal(await combo.innerText(),'2');assert.equal(await page.locator('.global-podcast-results article').count(),10);
 await combo.press('ArrowDown');await page.waitForFunction(()=>document.activeElement?.getAttribute('role')==='option' && document.activeElement.textContent==='2');await page.keyboard.press('ArrowDown');await page.waitForFunction(()=>document.activeElement?.textContent==='3');await page.keyboard.press('Enter');await page.waitForFunction(()=>document.querySelector('.search-page-select [role=combobox]')?.textContent==='3');
 await combo.click();await page.keyboard.press('Escape');await box.waitFor({state:'hidden'});assert.equal(await combo.getAttribute('aria-expanded'),'false');
 await combo.click();await page.locator('.global-search-count').first().click();await box.waitFor({state:'hidden'});
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),0);
 results.push({width,rail,bounds,passed:true});console.log('passed',width);await context.close();
}
}finally{await browser.close();writeFileSync(new URL('matrix.json',out),JSON.stringify(results,null,2));}
