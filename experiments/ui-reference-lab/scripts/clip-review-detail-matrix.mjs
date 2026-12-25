import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {chromium} from 'playwright';
const id='fbd84ce7f8904f9d84a89e888fe75f81',base='http://127.0.0.1:3000';
const dir=new URL(`../artifacts/${new Date().toISOString().replaceAll(':','-')}-clip-review-detail/`,import.meta.url);mkdirSync(dir,{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true}),report=[];
try{for(const width of [320,390,768,1024,1440]){
 const context=await browser.newContext({viewport:{width,height:900},isMobile:width<768,hasTouch:width<1024});const page=await context.newPage();page.setDefaultTimeout(10000);
 await page.route('**/api/**',r=>r.request().method()==='GET'?r.continue():r.abort());
 try{
 await page.goto(`${base}/dashboard/clips/${id}`);await page.getByRole('navigation',{name:'片段操作'}).getByRole('button',{name:'播放',exact:true}).click();
 const panel=page.getByRole('region',{name:'片段复习',exact:true});await panel.waitFor();
 await page.waitForFunction(id=>[...document.querySelectorAll('audio')].some(a=>a.src.includes(id)&&a.readyState>=2&&!a.paused&&a.duration>0),id);
 const media=await page.evaluate(id=>{const a=[...document.querySelectorAll('audio')].find(a=>a.src.includes(id));return {duration:a.duration,readyState:a.readyState,paused:a.paused}},id);
 await panel.getByRole('button',{name:'暂停片段',exact:true}).click();
 const progress=panel.getByRole('slider',{name:'片段播放进度'});await progress.focus();await page.keyboard.press('Home');await page.keyboard.press('ArrowRight');
 assert.ok(Number(await progress.inputValue())>0);
 assert.equal(await panel.locator('.player-progress-track').evaluate(e=>getComputedStyle(e).height),'8px');
 assert.equal(await panel.locator('.clip-review-playhead').count(),0);
 await progress.click();assert.equal(await panel.locator('.player-progress-track').evaluate(e=>getComputedStyle(e).outlineStyle),'none');
 await page.mouse.move(width-1,0);await page.waitForFunction(()=>getComputedStyle(document.querySelector('.clip-review-player .player-progress-preview')).opacity==='0');
 if(width>=1024){await progress.hover();await page.waitForFunction(()=>getComputedStyle(document.querySelector('.clip-review-player .player-progress-preview')).opacity==='1');}
 await panel.getByRole('button',{name:'播放设置'}).click();const settings=page.getByRole('dialog',{name:'播放设置'});await settings.waitFor();await page.waitForTimeout(240);assert.equal((await settings.boundingBox()).width,Math.min(384,width));assert.equal((await settings.boundingBox()).height,width<1024?194:322);const marks=await settings.locator('.is-rate button').evaluateAll(es=>es.map(e=>{const r=e.getBoundingClientRect();return {center:r.x+r.width/2,tick:getComputedStyle(e,'::after').height};}));const sliderBox=await settings.getByRole('slider',{name:'播放速度',exact:true}).boundingBox();for(let i=0;i<marks.length;i++){assert.ok(Math.abs(marks[i].center-(sliderBox.x+9+(sliderBox.width-20)*i/6))<.1);assert.equal(marks[i].tick,'12px');}assert.equal(await settings.getByRole('button',{name:'0.5x',exact:true}).evaluate(e=>document.activeElement===e),true);await settings.getByRole('button',{name:'1.5x',exact:true}).click();assert.equal(await settings.getByRole('slider',{name:'播放速度',exact:true}).inputValue(),'1.5');await settings.getByRole('button',{name:'1x',exact:true}).click();await page.keyboard.press('Escape');await page.locator('.clip-review-settings').waitFor({state:'detached'});assert.equal(await panel.getByRole('button',{name:'播放设置'}).evaluate(e=>e===document.activeElement),true);
 await panel.getByRole('button',{name:'片段播放列表'}).click();const row=panel.locator('.clip-review-context-list > button').first();assert.equal((await row.boundingBox()).height,56);assert.equal(await row.locator('strong').evaluate(e=>getComputedStyle(e).fontSize),'14px');await panel.getByRole('button',{name:'返回正在播放'}).click();
 // Observe real pointer clicks, not just the eventual mini state after a timeout.
 await panel.getByRole('button',{name:'最小化播放器'}).evaluate(button=>{
   button.addEventListener('click',()=>{
     window.__clipCollapseFrames=[];
     const start=performance.now();
     const sample=()=>{
       const mini=document.querySelector('.clip-review-collapsed');
       window.__clipCollapseFrames.push({ms:performance.now()-start,mini:!!mini?.getBoundingClientRect().width,panel:!!document.querySelector('.clip-review-player')});
       if(window.__clipCollapseFrames.length<6)requestAnimationFrame(sample);
     };
     requestAnimationFrame(sample);
   },{once:true});
 });
 await panel.getByRole('button',{name:'最小化播放器'}).click();await panel.waitFor({state:'detached'});
 await page.waitForFunction(()=>window.__clipCollapseFrames?.length===6);
 const collapseFrames=await page.evaluate(()=>window.__clipCollapseFrames);
 assert.ok(collapseFrames.every(frame=>frame.mini&&!frame.panel),'collapse delayed the mini surface or left a blank frame');
 const mini=page.locator('.clip-review-collapsed'),rect=await mini.boundingBox();assert.equal(rect.width,width<1024?56:151);
 if(width>=1024){assert.equal(rect.height,138.5);await mini.locator('.clip-review-mini-copy strong').waitFor();assert.match(await mini.locator('.clip-review-mini-time').innerText(),/00:/);await mini.getByRole('button',{name:'播放片段',exact:true}).click();await page.waitForFunction(id=>[...document.querySelectorAll('audio')].some(a=>a.src.includes(id)&&!a.paused),id);await mini.getByRole('button',{name:'暂停片段',exact:true}).click();assert.equal(await panel.count(),0);}
 await page.screenshot({path:new URL(`${width}-mini.png`,dir).pathname});
 await page.getByRole('button',{name:'展开片段播放器'}).click();await panel.waitFor();await page.waitForTimeout(240);
 assert.equal(await panel.getByRole('button',{name:'最小化播放器'}).evaluate(e=>e===document.activeElement),true);
 const box=await panel.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width);
 const beforeToggle=await page.evaluate(id=>{const a=[...document.querySelectorAll('audio')].find(a=>a.src.includes(id));window.__clipMedia=a;return {time:a.currentTime,paused:a.paused}},id);
 for(let i=0;i<3;i++){
   await panel.getByRole('button',{name:'最小化播放器'}).click();
   await page.getByRole('button',{name:'展开片段播放器'}).click();
 }
 await page.waitForTimeout(250);
 assert.equal(await page.locator('.clip-review-collapsed').count(),0,'a stale minimize timer collapsed the reopened player');
 assert.deepEqual(await page.evaluate(()=>({same:[...document.querySelectorAll('audio')].includes(window.__clipMedia),time:window.__clipMedia.currentTime,paused:window.__clipMedia.paused})),{same:true,...beforeToggle});
 await page.screenshot({path:new URL(`${width}-expanded.png`,dir).pathname});
 await page.emulateMedia({reducedMotion:'reduce'});await panel.getByRole('button',{name:'最小化播放器'}).click();await panel.waitFor({state:'detached',timeout:300});await page.getByRole('button',{name:'展开片段播放器'}).click();await panel.getByRole('button',{name:'结束片段复习'}).click();await panel.waitFor({state:'detached'});
 assert.ok(await page.evaluate(id=>[...document.querySelectorAll('audio')].filter(a=>a.src.includes(id)).every(a=>a.paused),id));
 report.push({width,passed:true,rect,box,media,collapseFrames});
 }catch(e){report.push({width,passed:false,error:e.stack||String(e)});await page.screenshot({path:new URL(`${width}-failure.png`,dir).pathname});}
 await context.close();
}}finally{await browser.close();writeFileSync(new URL('report.json',dir),JSON.stringify(report,null,2));}
console.log(dir.pathname,report);if(report.some(x=>!x.passed))process.exitCode=1;
