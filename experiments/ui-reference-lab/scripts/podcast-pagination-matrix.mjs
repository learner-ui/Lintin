import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createPodcastDetailFixture, createPodcastDetailAudit, installPodcastDetailFixtureRoutes } from './podcast-detail-fixture.mjs';
const output = new URL('../artifacts/20260918-podcast-pagination-fix/', import.meta.url);
mkdirSync(output, {recursive:true});
const browser = await chromium.launch({ executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless:true });
const results=[];
try {
 for (const width of [320,390,768,1024,1440]) {
  const context=await browser.newContext({viewport:{width,height:844},isMobile:width<1024,hasTouch:width<1024});
  const page=await context.newPage();
  const fixture=createPodcastDetailFixture();
  fixture.episodes=Array.from({length:45},(_,i)=>({...fixture.episodes[0],id:920000+i,title:`Archive Episode ${i}`,transcript_status:i===44?'succeeded':'missing',published_at:new Date(Date.UTC(2026,8,18-i)).toISOString()}));
  const audit=createPodcastDetailAudit(fixture);
  await page.addInitScript(()=>{localStorage.setItem('shengzhi-locale','en'); localStorage.setItem('shengzhi-player-history','[]');});
  await installPodcastDetailFixtureRoutes(page,fixture,audit);
  const requests=[]; let fail=false; let hold=false; let release;
  await page.route('**/api/episodes?**',async route=>{
   const u=new URL(route.request().url());
   if(u.searchParams.get('podcast_id')!==String(fixture.detail.id))return route.fallback();
   const offset=Number(u.searchParams.get('offset')||0); requests.push(offset);
   if(offset>0) {
    if(hold)await new Promise(resolve=>release=resolve);
    else await new Promise(resolve=>setTimeout(resolve,650));
    if(fail)return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({detail:'Offline fixture'})});
   }
   return route.fallback();
  });
  await page.goto(`http://127.0.0.1:3000/dashboard/podcasts/${fixture.detail.id}`);
  await page.waitForFunction(()=>document.querySelectorAll('.podcast-detail-episode').length===20);
  assert.equal(await page.locator('.side-nav a.active[href="/dashboard/episodes"], .mobile-nav a.active[href="/dashboard/episodes"]').count(),0);
  await page.evaluate(()=>{window.__firstRow=document.querySelector('.podcast-detail-episode');window.scrollTo(0,document.documentElement.scrollHeight-innerHeight-150);});
  await page.waitForTimeout(450);
  assert.equal(await page.locator('.podcast-detail-episode').count(),20, '150px before bottom should not append');
  await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
  await page.locator('[data-catalog-footer][aria-busy="true"]').waitFor();
  const busy=await page.evaluate(()=>{const svg=document.querySelector('[data-catalog-footer] svg');return {rows:document.querySelectorAll('.podcast-detail-episode').length,w:parseFloat(getComputedStyle(svg).width),h:parseFloat(getComputedStyle(svg).height),animation:getComputedStyle(svg).animationDuration,scroll:scrollY,search:document.querySelector('.podcast-search-submit').disabled};});
  assert.deepEqual([busy.rows,busy.w,busy.h,busy.animation,busy.search],[20,20,20,'1s',true]);
  await page.waitForFunction(()=>document.querySelectorAll('.podcast-detail-episode').length===40);
  assert.equal(await page.evaluate(()=>window.__firstRow===document.querySelector('.podcast-detail-episode')),true);
  assert.ok(Math.abs(await page.evaluate(()=>scrollY)-busy.scroll)<2,'append keeps scroll position');
  fail=true;
  await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
  await page.locator('[data-catalog-footer] [role="alert"]').waitFor();
  assert.equal(await page.locator('.podcast-detail-episode').count(),40);
  const requestCount=requests.length;await page.waitForTimeout(500);assert.equal(requests.length,requestCount,'no retry storm');
  fail=false;
  await page.getByRole('button',{name:'Retry',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.podcast-detail-episode').length===45);
  assert.equal(await page.locator('[data-catalog-footer]').count(),0);
  assert.equal(new Set(await page.locator('.podcast-detail-episode h2').allTextContents()).size,45);
  await page.evaluate(()=>window.scrollTo(0,0));
  if(width<1024)await page.getByRole('button',{name:/Filter|筛选节目/,exact:false}).first().click();
  await page.locator('.podcast-detail-search input').fill('Episode 44');
  await page.locator('.podcast-search-submit').click();
  await page.waitForFunction(()=>document.querySelectorAll('.podcast-detail-episode').length===1);
  assert.match(await page.locator('.podcast-detail-episode').innerText(),/Episode 44/);
  await page.locator('.podcast-detail-search input').fill('absent');await page.locator('.podcast-search-submit').click();
  await page.getByText(/No matching episodes|没有匹配的节目/).waitFor();
  assert.equal(await page.locator('[data-catalog-footer]').count(),0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),0);
  await page.screenshot({path:new URL(`${width}-empty.png`,output).pathname});
  await page.locator('.podcast-detail-search input').fill('');await page.locator('.podcast-search-submit').click();
  await page.waitForFunction(()=>document.querySelectorAll('.podcast-detail-episode').length===20);
  await page.getByRole('combobox',{name:'Processing status',exact:true}).click();
  await page.getByRole('option',{name:'Ready',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.podcast-detail-episode').length===1);
  assert.match(await page.locator('.podcast-detail-episode h2').innerText(),/Episode 44/);
  await page.getByRole('combobox',{name:'Processing status',exact:true}).click();
  await page.getByRole('option',{name:'All',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.podcast-detail-episode').length===20);
  hold=true;
  await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
  await page.locator('[data-catalog-footer][aria-busy="true"]').waitFor();
  await page.screenshot({path:new URL(`${width}-loading.png`,output).pathname});
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.getByRole('combobox',{name:'Episode sort order',exact:true}).click();
  await page.getByRole('option',{name:'Oldest',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.podcast-detail-episode h2')?.textContent.includes('Episode 44'));
  hold=false; release();
  await page.waitForTimeout(250);
  assert.equal(await page.locator('.podcast-detail-episode').count(),20,'stale append cannot modify sorted results');
  assert.match(await page.locator('.podcast-detail-episode h2').first().innerText(),/Episode 44/);
  await page.route(/\/api\/(lists|podcasts|clips)(\?.*)?$/, route=>route.fulfill({contentType:'application/json',body:'[]'}));
  for (const route of ['episodes','podcasts','clips','lists']) {
    await page.goto(`http://127.0.0.1:3000/dashboard/${route}`);
    await page.locator('.side-nav a.active[href="/dashboard/episodes"]').waitFor({state:'attached'});
    assert.equal(await page.locator('.mobile-nav a.active[href="/dashboard/episodes"]').count(),1);
    for (const selector of ['.side-nav', '.mobile-nav']) assert.equal(await page.locator(`${selector} a.active[href="/dashboard/episodes"]`).evaluate(e=>getComputedStyle(e).color), 'rgb(114, 87, 232)');
  }
  results.push({width,busy,requests,status:'passed'});console.log('passed',width);
  await context.close();
 }
} finally {await browser.close();writeFileSync(new URL('matrix.json',output),JSON.stringify(results,null,2));}
console.log(JSON.stringify(results,null,2));
