import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {createPersonalListDetailFixture,createPersonalListDetailAudit,installPersonalListDetailFixtureRoutes} from './personal-list-detail-fixture.mjs';
const base='http://127.0.0.1:3000';
const output=new URL('../artifacts/'+new Date().toISOString().replace(/[:.]/g,'-')+'-clip-list-ui-corrections/',import.meta.url);
mkdirSync(output,{recursive:true});
const ids=['fbd84ce7f8904f9d84a89e888fe75f81','b285fa2285a34f7a8f9daa8765e7d39e'];
const browser=await chromium.launch({channel:'chrome',headless:true});
const results=[];
try { for(const width of [320,390,768,1024,1440]) {
 const context=await browser.newContext({viewport:{width,height:900},isMobile:width<1024,hasTouch:width<1024,reducedMotion:'reduce'});
 const page=await context.newPage();page.setDefaultTimeout(12000);const blocked=[],posts=[];
 try {
 const fixture=createPersonalListDetailFixture(),audit=createPersonalListDetailAudit();
 fixture.collection.description='';
 const seed=fixture.collection.clips[0];
 fixture.collection.clips=[{...seed,id:ids[0],episode_id:4402,title:'Alpha clip',episode_title:'Alpha episode',excerpt:'Alpha-only evidence',created_at:'2026-09-25T00:00:00Z',added_at:'2026-09-26T00:00:00Z',start_seconds:30.3,end_seconds:33.6},{...seed,id:ids[1],episode_id:4402,title:'Beta clip',episode_title:'Beta episode',excerpt:'Beta-only evidence',created_at:'2026-09-26T00:00:00Z',added_at:'2026-09-25T00:00:00Z',start_seconds:127,end_seconds:131}];
 await installPersonalListDetailFixtureRoutes(page,fixture,audit,base);
 await page.route('**/api/**',route=>{
  const req=route.request(),p=new URL(req.url()).pathname;
  if(req.method()==='GET'&&(p.startsWith('/api/clips/')||p.startsWith('/api/episodes/4402'))) return route.continue();
  return route.fallback();
 });
 await page.goto(base+'/dashboard/lists/'+fixture.collection.id+'?kind=clips');
 const cards=page.locator('.episode-clip-card');await cards.first().waitFor();
 assert.equal(await cards.count(),2);assert.equal(await page.locator('.collection-share').count(),0);
 const names=()=>cards.locator('h3').allTextContents();assert.deepEqual(await names(),['Alpha clip','Beta clip']);
 const sortControl=page.getByRole('combobox',{name:'排序'});assert.equal(await sortControl.locator('svg').count(),2);
 assert.equal(await sortControl.locator('span').evaluate(e=>e.scrollWidth<=e.clientWidth),true,'Selected sort text is clipped');
 await page.getByRole('combobox',{name:'排序'}).click();await page.getByRole('option',{name:'片段日期',exact:true}).click();
 assert.deepEqual(await names(),['Beta clip','Alpha clip']);
 await page.getByRole('combobox',{name:'排序'}).click();await page.getByRole('option',{name:'节目',exact:true}).click();
 assert.deepEqual(await names(),['Alpha clip','Beta clip']);
 const search=page.locator('.collection-detail-search input');await search.fill('Beta-only');await search.press('Enter');assert.deepEqual(await names(),['Beta clip']);
 await search.fill('no-match');await search.press('Enter');await page.locator('.collection-detail-empty').waitFor();assert.equal(await page.getByRole('button',{name:'全部回顾'}).isDisabled(),true);
 await search.fill('');await search.press('Enter');await cards.first().waitFor();
 assert.equal(await cards.first().locator('svg.lucide-scissors').count(),1);assert.equal(await cards.first().locator('svg.lucide-calendar').count(),1);
 await page.getByRole('button',{name:'全部回顾'}).click();const review=page.getByRole('region',{name:'片段复习',exact:true});await review.waitFor();
 await page.waitForFunction(id=>[...document.querySelectorAll('audio')].some(a=>(a.currentSrc||a.src).includes(id)&&a.readyState>=2&&!a.paused&&a.duration>0),ids[0]);
 assert.match(await review.innerText(),/1\s*\/\s*2|1\s*of\s*2/);
 await review.getByRole('button',{name:/下一个片段|下一片段|Next Clip/}).click();
 await page.waitForFunction(id=>[...document.querySelectorAll('audio')].some(a=>(a.currentSrc||a.src).includes(id)&&a.readyState>=2&&a.duration>0),ids[1]);
 await review.getByRole('button',{name:'结束片段复习'}).click();
 const geometry=await page.evaluate(()=>({client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,visual:visualViewport.width}));assert.equal(geometry.client,geometry.scroll);assert.equal(Math.round(geometry.visual),width);
 await page.screenshot({path:new URL(width+'-clips.png',output).pathname});
 await page.goto(base+'/dashboard/lists/'+fixture.collection.id+'?kind=podcasts');const row=page.locator('.library-podcast-row');await row.waitFor();await page.mouse.move(0,0);
 const rest=await row.evaluate(e=>{const s=getComputedStyle(e);return {shadow:s.boxShadow,border:s.borderTopColor,bg:s.backgroundColor}});assert.equal(rest.shadow,'none');assert.equal(rest.border,'rgba(0, 0, 0, 0)');
 if(width>=1024){await row.hover();await page.waitForTimeout(160);assert.notEqual(await row.evaluate(e=>getComputedStyle(e).backgroundColor),rest.bg);await page.mouse.move(0,0);}
 await row.locator('a').first().focus();assert.notEqual(await row.evaluate(e=>getComputedStyle(e).backgroundColor),rest.bg);
 await page.screenshot({path:new URL(width+'-podcast-focus.png',output).pathname});
 // Read-only local content. Every POST below is intercepted; no clip is created in the user's library.
 await page.unrouteAll({behavior:'wait'});
 let failCreate=false;
 await page.route('**/api/**',route=>{
  const req=route.request(),p=new URL(req.url()).pathname;
  if(req.method()==='GET')return route.continue();
  if(req.method()==='POST'&&p==='/api/clips'){posts.push(req.postDataJSON());return route.fulfill({status:failCreate?422:200,json:failCreate?{detail:'Isolated clip failure'}:{id:ids[0],...req.postDataJSON(),created_at:'2026-09-26T00:00:00Z',status:'SUCCEEDED'}});}
  if(req.method()==='PUT'&&/^\/api\/episodes\/\d+\/state$/.test(p))return route.fulfill({json:{is_read:true}});
  blocked.push(req.method()+' '+p);return route.abort();
 });
 async function cut(){await page.goto(base+'/dashboard/episodes/4402?tab=transcript');const sentence=page.locator('[data-transcript-id]').first();await sentence.waitFor();await sentence.click();const cut=page.locator('.transcript-sentence-actions button').filter({hasText:'片段'});await cut.click();}
 await cut();const notice=page.locator('.episode-action-notice');await notice.waitFor();assert.match(await notice.innerText(),/片段已创建/);assert.match(await notice.innerText(),/已生成/);assert.equal(await notice.locator('svg circle').count(),1);
 const view=notice.getByRole('link',{name:'查看'});assert.equal(await view.getAttribute('href'),'/dashboard/clips/'+ids[0]);
 const box=await notice.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width+.5);assert.ok(Math.abs(box.x+box.width/2-width/2)<1);
 await page.screenshot({path:new URL(width+'-toast.png',output).pathname});await view.click();await page.waitForURL('**/dashboard/clips/'+ids[0]);
 failCreate=true;await cut();await page.locator('.episode-action-notice.is-error').waitFor();assert.equal(await page.locator('.episode-action-notice a').count(),0);assert.equal(posts.length,2);assert.deepEqual(blocked,[]);
 results.push({width,passed:true,geometry,rest,toast:box,isolatedPosts:posts.length});console.log('PASS',width);
 }catch(e){results.push({width,passed:false,error:String(e),stack:e.stack});console.log('FAIL',width,e.stack);await page.screenshot({path:new URL(width+'-failure.png',output).pathname}).catch(()=>{});}
 finally {await context.close();writeFileSync(new URL('report.json',output),JSON.stringify({results},null,2));}
 }}finally{await browser.close();}
console.log(output.pathname);if(results.some(r=>!r.passed))process.exitCode=1;
