import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {chromium} from 'playwright';

const base='http://127.0.0.1:3000';
const directory=new URL(`../artifacts/${new Date().toISOString().replaceAll(':','-')}-processing-orbit/`,import.meta.url);
mkdirSync(directory,{recursive:true});
const response=await fetch(`${base}/api/episodes/4402?include_related=false`);
assert.ok(response.ok);const detail=await response.json();
detail.quality={...detail.quality,workspace_ready:false,has_corrected:false,has_clean:false};
const job={job_id:'orbit-fixture',episode_id:4402,kind:'ASR_EPISODE_TRANSCRIPTION',status:'RUNNING',stage:'transcribing',progress:25,progress_is_estimate:true,activity:'transcribing',error_message:null};
const provider={id:77,provider_name:'Fixture',model:'fixture-model',base_url:'http://fixture.invalid/v1',api_mode:'auto',reasoning_effort:'none',enabled:true,is_active:true,has_api_key:true};
const report=[];const browser=await chromium.launch({channel:'chrome',headless:true});
try {for(const [width,height] of [[320,720],[390,844],[768,900],[1024,900],[1440,900]].filter(([width])=>!process.env.UI_LAB_WIDTH||width===Number(process.env.UI_LAB_WIDTH))) {
 const context=await browser.newContext({viewport:{width,height},isMobile:width<768,hasTouch:width<=768});
 const page=await context.newPage();page.setDefaultTimeout(7000);let asks=0,currentCase='';const unexpected=[];
 await context.route('**/api/**',route=>{
  const request=route.request(),{pathname}=new URL(request.url());
  if(pathname==='/api/ask'&&request.method()==='POST'){asks++;return;}
  if(request.method()!=='GET'){unexpected.push(pathname);return route.abort();}
  if(pathname==='/api/episodes/4402')return route.fulfill({json:detail});
  if(pathname==='/api/episodes/4402/processing'||pathname==='/api/jobs/orbit-fixture')return route.fulfill({json:job});
  if(pathname==='/api/ai/providers')return route.fulfill({json:[provider]});
  if(pathname.includes('/asr-runs')||pathname.includes('/ai/runs')||pathname==='/api/player/history'||pathname==='/api/lists')return route.fulfill({json:[]});
  return route.continue();
 });
 try {
  const states=[];
  for(const [name,path] of [['episode','/dashboard/episodes/4402'],['ask','/dashboard/ask']]) {
   currentCase=name;
   await page.emulateMedia({reducedMotion:'no-preference'});await page.goto(`${base}${path}`);
   if(name==='ask') {
    const input=page.getByRole('textbox',{name:/提出一个问题|Ask a question/});
    await input.fill('如何整理播客笔记');await input.press('Enter');
   }
   const orbit=page.locator('[data-processing-orbit]');await orbit.waitFor();
   const sample=()=>orbit.evaluate(e=>{const s=getComputedStyle(e);return {width:s.width,height:s.height,flex:s.flexShrink,duration:s.animationDuration,iteration:s.animationIterationCount,transform:s.transform,background:s.backgroundImage,spans:e.children.length,center:getComputedStyle(e,'::after').top};});
   const before=await sample();await page.waitForTimeout(160);const after=await sample();
   assert.equal(before.width,'50px');assert.equal(before.height,'50px');assert.equal(before.flex,'0');assert.equal(before.spans,4);assert.equal(before.center,'6px');assert.equal(before.duration,'1s');assert.equal(before.iteration,'infinite');assert.notEqual(before.transform,after.transform);
   await page.emulateMedia({reducedMotion:'reduce'});assert.equal(await orbit.evaluate(e=>getComputedStyle(e).animationName),'none');
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth),false);
   states.push({name,before,after});
  }
  assert.equal(asks,1);assert.deepEqual(unexpected,[]);report.push({width,height,passed:true,states});
 }catch(error){const text=await page.locator('main').first().innerText();report.push({width,height,currentCase,passed:false,error:String(error),stack:error.stack,text});console.log(width,currentCase,error.stack,text.slice(0,1400));}
 await context.close();
}}finally{await browser.close();writeFileSync(new URL('report.json',directory),JSON.stringify(report,null,2));}
console.log(directory.pathname,JSON.stringify(report,null,2));if(report.some(item=>!item.passed))process.exitCode=1;
