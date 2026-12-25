import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {chromium} from 'playwright';
const base='http://127.0.0.1:3000';
const out=new URL('../artifacts/'+new Date().toISOString().replaceAll(':','-')+'-library-activity/',import.meta.url);mkdirSync(out,{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true});const results=[];
const routes=[['/dashboard/episodes?view=read','/api/episodes'],['/dashboard/podcasts','/api/podcasts'],['/dashboard/clips','/api/clips'],['/dashboard/lists','/api/lists'],['/dashboard/lists/2?kind=clips','/api/lists/2'],['/dashboard/podcasts/1','/api/episodes']];
try {for(const width of [320,390,768,1024,1440]){
 const context=await browser.newContext({viewport:{width,height:900},isMobile:width<768,hasTouch:width<=768});const page=await context.newPage();page.setDefaultTimeout(10000);
 let hold=false,fail=false;const held=[],writes=[];let target='';let reads=0;
 await page.route('**/api/**',async route=>{const req=route.request(),p=new URL(req.url()).pathname;
  if(req.method()!=='GET'){writes.push(req.method()+' '+p);return route.abort();}
  if(p==='/api/podcasts/1/catalog-history')return route.fulfill({json:{status:'complete',has_more:false}});
  if(p===target){reads++;if(hold){held.push(route);return;}if(fail)return route.fulfill({status:503,json:{detail:'Isolated read failure'}});}
  if(p==='/api/episodes'&&new URL(req.url()).searchParams.get('scope')==='catalog')return route.fulfill({json:[]});
  return route.continue();
 });
 for(const [path,api] of routes){try{
  target=api;hold=false;fail=false;await page.goto(base+path);const search=page.getByRole('button',{name:'提交搜索',exact:true});if(path.includes('/podcasts/1')&&width<1024)await page.getByRole('button',{name:'筛选节目',exact:true}).click();await search.waitFor();
  await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(e=>e.getAttribute('aria-label')==='提交搜索'&&!e.disabled));
  const input=path.includes('/podcasts/1')?page.locator('.podcast-detail-search input'):page.locator('form input').first();
  const before=reads;await input.fill('');await page.waitForTimeout(120);assert.equal(reads,before,'typing must not request automatically');
  hold=true;await search.click();await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(e=>e.getAttribute('aria-label')==='提交搜索'&&e.disabled&&e.getAttribute('aria-busy')==='true'));
  const svg=search.locator('svg').first();const first=await svg.evaluate(e=>({name:getComputedStyle(e).animationName,duration:getComputedStyle(e).animationDuration,transform:getComputedStyle(e).transform}));
  let second=first.transform;for(let frame=0;frame<25&&second===first.transform;frame++){await page.waitForTimeout(60);second=await svg.evaluate(e=>getComputedStyle(e).transform);}assert.equal(first.duration,'1s');assert.notEqual(first.transform,second,'the live animation must advance within 1.5 seconds');assert.equal(await search.locator('svg.lucide-search').count(),0);
  const refresh=page.locator('.library-refresh');if(await refresh.count()){assert.equal(await refresh.isDisabled(),true);assert.equal(await refresh.getAttribute('aria-busy'),'true');}
  const geometry=await page.evaluate(()=>({client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,visual:visualViewport.width}));assert.equal(geometry.client,geometry.scroll);assert.equal(Math.round(geometry.visual),width);
  await page.screenshot({path:new URL(width+'-'+path.split('?')[0].replaceAll('/','_')+'-busy.png',out).pathname,timeout:10000});
  hold=false;for(const r of held.splice(0))await (new URL(r.request().url()).searchParams.get('scope')==='catalog'?r.fulfill({json:[]}):r.continue());await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(e=>e.getAttribute('aria-label')==='提交搜索'&&!e.disabled));
  // Enter is the same request boundary, including an unchanged query.
  const prior=reads;await input.press('Enter');await page.waitForTimeout(700);assert.ok(reads>prior,'Enter must revalidate');
  if(await refresh.count()){const old=reads;await refresh.click();await page.waitForTimeout(600);assert.ok(reads>old,'manual refresh must read');}
  if(!path.includes('/podcasts/1')){fail=true;await search.click();await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(e=>e.getAttribute('aria-label')==='提交搜索'&&!e.disabled));await page.getByText('Isolated read failure',{exact:true}).waitFor();fail=false;await search.click();await page.getByText('Isolated read failure',{exact:true}).waitFor({state:'hidden'});}
  if(width===390){await page.emulateMedia({reducedMotion:'reduce'});hold=true;await search.click();await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(e=>e.getAttribute('aria-label')==='提交搜索'&&e.disabled));assert.equal(await search.locator('svg').first().evaluate(e=>getComputedStyle(e).animationName),'none');hold=false;for(const r of held.splice(0))await (new URL(r.request().url()).searchParams.get('scope')==='catalog'?r.fulfill({json:[]}):r.continue());await page.emulateMedia({reducedMotion:'no-preference'});}
  results.push({width,path,passed:true,geometry,animation:first});console.log('PASS',width,path);
 }catch(e){results.push({width,path,passed:false,error:String(e),stack:e.stack});console.log('FAIL',width,path,e.stack);hold=false;for(const r of held.splice(0))await r.abort().catch(()=>{});}
 writeFileSync(new URL('report.json',out),JSON.stringify({results,writes},null,2));}
 assert.deepEqual(writes,[]);await context.close();}
}finally{writeFileSync(new URL('report.json',out),JSON.stringify({results,assertionsComplete:true,cleanupComplete:false},null,2));await browser.close();}
writeFileSync(new URL('report.json',out),JSON.stringify({results,assertionsComplete:true,cleanupComplete:true},null,2));console.log(out.pathname);if(results.some(x=>!x.passed))process.exitCode=1;
