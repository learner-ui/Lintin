import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {writeFileSync} from 'node:fs';
import {createSearchDirectoryFixture,createSearchDirectoryAudit,installSearchDirectoryFixtureRoutes} from './search-directory-fixture.mjs';
const out=new URL('../artifacts/20260918-source-search/',import.meta.url);
const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
const results=[];
try{
 for(const width of [320,390,768,1024,1440]){
  const context=await browser.newContext({viewport:{width,height:900},isMobile:width<1024,hasTouch:width<1024});
  const page=await context.newPage();const f=createSearchDirectoryFixture({includeLocalPodcast:true}),audit=createSearchDirectoryAudit();
  f.local.episodes=[{id:42,podcast_id:42,title:'半拿铁 Local Episode',podcast_title:'半拿铁',published_at:'2026-09-18',description:'Short description.',podcast_image_url:'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="96" height="96"%3E%3Crect width="96" height="96" fill="orange"/%3E%3C/svg%3E',completed:0,transcript_status:'missing'}];
  await installSearchDirectoryFixtureRoutes(page,f,audit);let local=0,directory=0,fail=false,releaseInitial;
  const initialGate=new Promise(resolve=>releaseInitial=resolve);
  await page.addInitScript(()=>localStorage.setItem('shengzhi-locale','en'));
  await page.route('**/api/search?**',async route=>{local++;if(local===1)await initialGate;await new Promise(r=>setTimeout(r,450));return route.fallback();});
  await page.route('**/api/apple/content-search?**',async route=>{directory++;await new Promise(r=>setTimeout(r,1800));if(fail)return route.fulfill({status:502,json:{detail:'Directory offline'}});return route.fallback();});
  await page.route('**/catalog-history',route=>route.fulfill({json:{status:'exhausted',has_more:false}}));
  await page.route('**/api/apple/catalog/resolve',async route=>{await new Promise(r=>setTimeout(r,1200));return route.fallback();});
  await page.goto('http://127.0.0.1:3000/dashboard/new');
  await page.locator('.add-content-form input').first().fill('半拿铁');
  await Promise.all([page.locator('.global-search-skeleton').waitFor(),page.locator('.add-content-form input').first().press('Enter')]);
  releaseInitial();
  await page.waitForURL('**/dashboard/search?**',{waitUntil:'commit'});
  await page.locator('.global-episode-results article').first().waitFor();
  assert.equal(await page.locator('.global-episode-results article').count(),1,'local appears before slow public source');
  await page.waitForFunction(()=>document.querySelectorAll('.global-episode-results article').length===10);
  const geometry=await page.locator('.global-episode-results article').first().evaluate(e=>{const cover=e.querySelector('.global-result-cover'),s=getComputedStyle(cover);return {height:e.getBoundingClientRect().height,coverOpacity:s.opacity,position:s.position,columns:getComputedStyle(e.parentElement).gridTemplateColumns.split(' ').length,padding:getComputedStyle(e).padding};});
  assert.equal(await page.locator('.global-search-header input').evaluate(e=>e.getBoundingClientRect().y),width<640?48:64);
  assert.equal(geometry.columns,width>=1280?2:1);assert.equal(geometry.coverOpacity,width<640?'0.08':'1');assert.notEqual(geometry.height,242);
  // Same-query submit completes instead of getting stuck with an unchanged effect key.
  const before=local;await page.getByRole('button',{name:'Search',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.global-search-submit')?.getAttribute('aria-busy')==='false');
  assert.ok(local>before);
  await page.getByRole('tab',{name:'Podcasts',exact:true}).click();
  await page.locator('.global-podcast-results article').waitFor();
  const podcast=await page.locator('.global-podcast-cover').evaluate(e=>({width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height}));
  assert.equal(podcast.width,width<640?64:192);
  await page.screenshot({path:new URL(`search-podcasts-${width}.png`,out).pathname});
  // Directory destination uses the same podcast skeleton as the final route.
  await page.locator('.global-directory-results a').first().click();
  await page.locator('[data-podcast-loading=metadata]').waitFor();
  await page.waitForURL('**/dashboard/podcasts/*');
  await page.goBack();
  await page.getByRole('tab',{name:'Episodes',exact:true}).click();
  await page.locator('.global-episode-results a[href*="catalog/open"]').first().click();
  await page.locator('.episode-workspace-loading').waitFor();
  await page.waitForURL('**/dashboard/episodes/*');
  await page.goBack();await page.locator('.global-search-header input').waitFor();
  // New query cancels the previous request and failures preserve local results.
  await page.locator('.global-search-header input').fill('superseded');await page.getByRole('button',{name:'Search',exact:true}).click();
  await page.waitForURL('**/search?q=superseded**');
  fail=true;await page.locator('.global-search-header input').fill('new query');await page.getByRole('button',{name:'Search',exact:true}).click();
  await page.getByRole('status').filter({hasText:'Some Apple'}).waitFor();
  assert.equal(await page.locator('.global-episode-results article').count(),1);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),0);
  results.push({width,local,directory,geometry,podcast,passed:true});console.log('passed',width);await context.close();
 }
}finally{await browser.close();writeFileSync(new URL('search-matrix.json',out),JSON.stringify(results,null,2));}
