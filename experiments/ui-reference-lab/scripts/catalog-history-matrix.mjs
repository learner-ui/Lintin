import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
import { createPodcastDetailFixture, createPodcastDetailAudit, installPodcastDetailFixtureRoutes } from './podcast-detail-fixture.mjs';
const output=new URL('../artifacts/20260918-catalog-history/',import.meta.url);
const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
const results=[];
try {
 for(const width of [320,390,768,1024,1440]) {
  const context=await browser.newContext({viewport:{width,height:844},isMobile:width<1024,hasTouch:width<1024});
  const page=await context.newPage();
  const fixture=createPodcastDetailFixture();
  fixture.episodes=Array.from({length:20},(_,id)=>({...fixture.episodes[0],id:930000+id,title:`Local Episode ${id}`}));
  const audit=createPodcastDetailAudit(fixture); await installPodcastDetailFixtureRoutes(page,fixture,audit);
  let posts=0,failed=true,limited=false,emptyMore=false,hold=false,release;const keys=[];
  await page.route('**/catalog-history',async route=>{
   if(route.request().method()==='GET')return route.fulfill({contentType:'application/json',body:JSON.stringify({status:'unknown',has_more:true})});
   posts++; keys.push(route.request().postDataJSON().request_key);
   if(hold)await new Promise(resolve=>release=resolve);
   await new Promise(r=>setTimeout(r,600));
   if(failed)return route.fulfill({status:502,contentType:'application/json',body:'{"detail":"History source offline"}'});
   if(emptyMore)return route.fulfill({contentType:'application/json',body:'{"added":0,"has_more":true,"status":"more"}'});
   if(limited)return route.fulfill({contentType:'application/json',body:'{"added":0,"has_more":false,"status":"limited"}'});
   audit.episodes.push(...Array.from({length:20},(_,id)=>({...fixture.episodes[0],id:940000+id,title:`History Episode ${id}`})));
   return route.fulfill({contentType:'application/json',body:'{"added":20,"has_more":false,"status":"exhausted"}'});
  });
  await page.addInitScript(()=>{localStorage.setItem('shengzhi-locale','en');document.addEventListener('DOMContentLoaded',()=>document.documentElement.style.scrollBehavior='auto');});
  await page.goto(`http://127.0.0.1:3000/dashboard/podcasts/${fixture.detail.id}`);
  await page.waitForFunction(()=>document.querySelectorAll('.podcast-detail-episode').length===20);
  assert.equal(posts,0,'entering a podcast does not fetch all history');
  await page.evaluate(()=>{window.__first=document.querySelector('.podcast-detail-episode');scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'});});
  await page.locator('[data-catalog-footer] [role="alert"]').waitFor();
  assert.equal(posts,1);assert.equal(await page.locator('.podcast-detail-episode').count(),20);
  await page.waitForTimeout(700);assert.equal(posts,1,'no retry storm');
  failed=false; await page.getByRole('button',{name:'Retry',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.podcast-detail-episode').length===40);
  assert.equal(keys[0],keys[1],'uncertain request retries use same idempotency key');
  assert.equal(await page.evaluate(()=>window.__first===document.querySelector('.podcast-detail-episode')),true);
  assert.equal(await page.locator('[data-catalog-footer]').count(),0);
  // Source limitations are terminal and visible, not an endless spinner.
  limited=true;audit.episodes=fixture.episodes.slice(0,20);
  await page.reload();await page.waitForFunction(()=>document.querySelectorAll('.podcast-detail-episode').length===20);
  await page.evaluate(()=>scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'}));
  await page.getByText('This source has no further accessible history',{exact:true}).waitFor();
  const settled=posts;await page.waitForTimeout(700);assert.equal(posts,settled);
  // A bounded scan with no results offers a deliberate continuation.
  limited=false;emptyMore=true;await page.reload();await page.waitForFunction(()=>document.querySelectorAll('.podcast-detail-episode').length===20);
  await page.evaluate(()=>scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'}));
  await page.getByRole('button',{name:'Load more',exact:true}).waitFor();
  const paused=posts;await page.waitForTimeout(700);assert.equal(posts,paused);
  // A remote response arriving after a sort change cannot append stale rows.
  hold=true;
  await page.getByRole('button',{name:'Load more',exact:true}).click();
  await page.locator('[data-catalog-footer][aria-busy="true"]').waitFor();
  for(let wait=0;!release && wait<100;wait++)await page.waitForTimeout(25);
  assert.ok(release,'remote request must start before testing cancellation');
  await page.evaluate(()=>scrollTo({top:0,behavior:'instant'}));
  if(width<1024)await page.getByRole('button',{name:/Filter|筛选节目/,exact:false}).first().click();
  await page.getByRole('combobox',{name:'Episode sort order',exact:true}).click();
  await page.getByRole('option',{name:'Oldest',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.podcast-detail-episode').length===20 && !document.querySelector('[data-catalog-footer][aria-busy="true"]'));
  const sorted=await page.locator('.podcast-detail-episode h2').allTextContents();
  hold=false;release();await page.waitForTimeout(800);
  assert.deepEqual(await page.locator('.podcast-detail-episode h2').allTextContents(),sorted);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),0);
  results.push({width,posts,passed:true});console.log('passed',width);await context.close();
 }
}finally{await browser.close();writeFileSync(new URL('matrix.json',output),JSON.stringify(results,null,2));}
