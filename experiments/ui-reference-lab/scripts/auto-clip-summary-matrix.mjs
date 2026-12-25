import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {chromium} from 'playwright';
const base='http://127.0.0.1:3000';const out=new URL('../artifacts/'+new Date().toISOString().replaceAll(':','-')+'-auto-clip-summary/',import.meta.url);mkdirSync(out,{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true});const results=[];
const provider={id:77,provider_name:'Isolated fixture',model:'fixture-model',base_url:'http://fixture.invalid/v1',api_mode:'auto',reasoning_effort:'none',enabled:true,is_active:true,has_api_key:true};
const clip={id:'auto-summary-fixture',episode_id:4402,podcast_id:1,title:'选取片段',episode_title:'自动摘要隔离测试',podcast_title:'测试播客',start_seconds:10,end_seconds:40,created_at:'2026-09-26T00:00:00Z',status:'SUCCEEDED',summary_status:'RUNNING',sentences:[{id:1,text:'原文片段内容，必须保留。',start_seconds:10,end_seconds:40}],summary:null};
try{for(const width of [320,390,768,1024,1440]){
 const context=await browser.newContext({viewport:{width,height:900},isMobile:width<768,hasTouch:width<=768});const page=await context.newPage();page.setDefaultTimeout(10000);
 let state={status:'RUNNING',summary:null},createFail=false,noProvider=false,boundaryFail=false;let planGate=null,releasePlan=null;const posts=[],writes=[],plans=[];
 await page.route('**/api/**',async route=>{const req=route.request(),p=new URL(req.url()).pathname;
  if(p==='/api/ai/providers'&&req.method()==='GET')return route.fulfill({json:noProvider?[]:[provider]});
  if(p==='/api/episodes/4402/clip-range'&&req.method()==='POST'){plans.push(req.postDataJSON());if(planGate)await planGate;return route.fulfill({status:boundaryFail?502:200,json:boundaryFail?{detail:'Isolated boundary failure'}:{start_seconds:10,end_seconds:40,run_id:'fixture-boundary'}});}
  if(p==='/api/clips'&&req.method()==='POST'){posts.push(req.postDataJSON());return route.fulfill({status:createFail?422:200,json:createFail?{detail:'Isolated cut failure'}:clip});}
  if(p==='/api/clips/'+clip.id&&req.method()==='GET')return route.fulfill({json:{...clip,summary_status:state.status,summary:state.summary}});
  if(p==='/api/clips/'+clip.id+'/summary'&&req.method()==='GET')return route.fulfill({json:state});
  if(req.method()!=='GET'){if(req.method()==='PUT'&&/^\/api\/episodes\/\d+\/state$/.test(p))return route.fulfill({json:{is_read:true}});writes.push(req.method()+' '+p);return route.abort();}
  return route.continue();
 });
 try{
  await page.goto(base+'/dashboard/episodes/4402?tab=transcript');const sentence=page.locator('[data-transcript-id]').first();await sentence.waitFor();await sentence.click();
  const cut=page.locator('.transcript-sentence-actions button').filter({hasText:'片段'});assert.match(await cut.getAttribute('title'),/可能产生费用/);
  await cut.evaluate(e=>{e.click();e.click();});const notice=page.locator('.episode-action-notice');await notice.waitFor();assert.match(await notice.innerText(),/自动生成/);assert.equal(posts.length,1);assert.equal(plans.length,1);assert.equal(plans[0].confirmed,true);assert.equal(plans[0].provider_id,77);assert.equal(posts[0].start_seconds,10);assert.equal(posts[0].end_seconds,40);assert.equal(posts[0].auto_summary.confirmed,true);assert.equal(posts[0].auto_summary.provider_id,77);assert.match(posts[0].auto_summary.request_id,/^[0-9a-f-]{36}$/);
  await notice.getByRole('link',{name:'查看'}).click();const region=page.getByRole('region',{name:'片段摘要',exact:true});const processing=region.getByRole('status');await processing.waitFor();assert.match(await processing.innerText(),/处理中/);assert.equal(await page.getByRole('navigation',{name:'片段操作'}).getByRole('button',{name:'播放',exact:true}).count(),0);assert.equal(await page.getByRole('heading',{name:'内容',exact:true}).count(),0);
  const style=await processing.evaluate(e=>{const s=getComputedStyle(e);return {background:s.backgroundColor,border:s.borderColor,display:s.display};});assert.equal(style.background,'rgb(239, 246, 255)');assert.equal(style.display,'flex');
  const spin=processing.locator('svg');assert.equal(await spin.evaluate(e=>getComputedStyle(e).animationDuration),'1s');
  await page.screenshot({path:new URL(width+'-processing.png',out).pathname});
  if(width===390){await page.emulateMedia({reducedMotion:'reduce'});assert.equal(await spin.evaluate(e=>getComputedStyle(e).animationName),'none');await page.emulateMedia({reducedMotion:'no-preference'});}
  await page.reload();await processing.waitFor();assert.equal(posts.length,1);assert.deepEqual(writes,[]);
  state={status:'SUCCEEDED',summary:{title:'自动生成的片段主题',points:['第一条摘要','第二条摘要']}};
  await region.getByRole('heading',{name:state.summary.title}).waitFor({timeout:7000});assert.equal(await region.getByRole('listitem').count(),2);await page.getByRole('heading',{name:'内容',exact:true}).waitFor();assert.equal(await page.getByRole('navigation',{name:'片段操作'}).getByRole('button',{name:'播放',exact:true}).count(),1);
  await page.screenshot({path:new URL(width+'-complete.png',out).pathname});
  state={status:'FAILED',summary:null,error:'fixture provider failed'};await page.reload();await region.getByRole('button',{name:'重新生成',exact:true}).waitFor();assert.equal(posts.length,1);assert.deepEqual(writes,[]);
  // Missing model does not create an unrequested audio-only fallback.
  noProvider=true;await page.goto(base+'/dashboard/episodes/4402?tab=transcript');await sentence.waitFor();await sentence.click();await cut.click();await page.locator('.episode-action-notice.is-error').waitFor();assert.equal(posts.length,1);
  noProvider=false;boundaryFail=true;await sentence.click();await cut.click();await page.locator('.episode-action-notice.is-error').filter({hasText:'Isolated boundary failure'}).waitFor();assert.equal(posts.length,1);boundaryFail=false;createFail=true;await sentence.click();await cut.click();await page.locator('.episode-action-notice.is-error').filter({hasText:'Isolated cut failure'}).waitFor();assert.equal(posts.length,2);assert.equal(await page.locator('.episode-action-notice.is-error a').count(),0);
  if(width===390){
   createFail=false;planGate=new Promise(resolve=>{releasePlan=resolve});const priorPlans=plans.length,priorPosts=posts.length;
   await sentence.click();await cut.click();await page.waitForFunction(()=>true);while(plans.length===priorPlans)await page.waitForTimeout(20);
   await page.goto(base+'/dashboard/lists');releasePlan();planGate=null;await page.waitForTimeout(300);
   assert.equal(posts.length,priorPosts,'Navigating away during model planning must not create a clip');
  }
  const geo=await page.evaluate(()=>({client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth}));assert.equal(geo.client,geo.scroll);
  results.push({width,passed:true,style,posts:posts.length,plans:plans.length,unauthorizedWrites:writes});console.log('PASS',width);
 }catch(e){results.push({width,passed:false,error:String(e),stack:e.stack});console.log('FAIL',width,e.stack);await page.screenshot({path:new URL(width+'-failure.png',out).pathname}).catch(()=>{});}
 await context.close();writeFileSync(new URL('report.json',out),JSON.stringify({results},null,2));
}}finally{writeFileSync(new URL('report.json',out),JSON.stringify({results,assertionsComplete:true,cleanupComplete:false},null,2));await browser.close();}
writeFileSync(new URL('report.json',out),JSON.stringify({results,assertionsComplete:true,cleanupComplete:true},null,2));console.log(out.pathname);if(results.some(x=>!x.passed))process.exitCode=1;
