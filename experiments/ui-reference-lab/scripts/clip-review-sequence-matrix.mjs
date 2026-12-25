import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {chromium} from 'playwright';
const base='http://127.0.0.1:3000', ids=['fbd84ce7f8904f9d84a89e888fe75f81','b285fa2285a34f7a8f9daa8765e7d39e'];
const clips=await Promise.all(ids.map(async id=>{const r=await fetch(base+'/api/clips/'+id);assert.ok(r.ok);return r.json()}));
const dir=new URL(`../artifacts/${new Date().toISOString().replaceAll(':','-')}-clip-review-sequence/`,import.meta.url);mkdirSync(dir,{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true}),report=[];
try{for(const width of [320,390,768,1024,1440]){
const context=await browser.newContext({viewport:{width,height:900},isMobile:width<768,hasTouch:width<1024}),page=await context.newPage();page.setDefaultTimeout(10000);
await page.route('**/api/**',async r=>{const u=new URL(r.request().url());if(r.request().method()!=='GET')return r.abort();if(u.pathname==='/api/episodes/4402'){const upstream=await r.fetch(),json=await upstream.json();json.clips=clips;return r.fulfill({response:upstream,json});}return r.continue()});
try{
await page.goto(base+'/dashboard/episodes/4402?tab=clips');await page.getByRole('button',{name:'全部复习',exact:true}).click();
const panel=page.getByRole('region',{name:'片段复习',exact:true});
const playing=async id=>page.waitForFunction(id=>[...document.querySelectorAll('audio')].some(a=>a.src.includes(id)&&a.readyState>=2&&!a.paused&&a.duration>0),id);
await playing(ids[0]);await panel.getByRole('button',{name:'暂停片段'}).click();
assert.equal(await panel.getByRole('button',{name:'上一个片段'}).isDisabled(),true);
await panel.getByRole('button',{name:'下一个片段'}).click();await playing(ids[1]);await panel.getByRole('button',{name:'暂停片段'}).click();assert.equal(await panel.getByRole('button',{name:'下一个片段'}).isDisabled(),true);
await panel.getByRole('button',{name:'片段播放列表'}).click();assert.equal(await panel.locator('.clip-review-context-list > button').count(),2);await panel.locator('.clip-review-context-list > button').first().click();await playing(ids[0]);await panel.getByRole('button',{name:'暂停片段'}).click();
await panel.getByRole('switch').click();assert.equal(await panel.getByRole('switch').getAttribute('aria-checked'),'false');
const slider=panel.getByRole('slider',{name:'片段播放进度'});await slider.fill('3.1');await panel.getByRole('button',{name:'播放片段',exact:true}).click();
await page.waitForFunction(id=>[...document.querySelectorAll('audio')].some(a=>a.src.includes(id)&&a.ended),ids[0]);assert.match(await panel.locator('.clip-review-footer').innerText(),/1 of 2/);
await panel.getByRole('switch').click();await slider.fill('3.1');await panel.getByRole('button',{name:'播放片段',exact:true}).click();await playing(ids[1]);assert.match(await panel.locator('.clip-review-footer').innerText(),/2 of 2/);
await panel.getByRole('button',{name:'结束片段复习'}).click();await panel.waitFor({state:'detached'});report.push({width,passed:true});
}catch(e){report.push({width,passed:false,error:e.stack});}await context.close();
}}finally{await browser.close();writeFileSync(new URL('report.json',dir),JSON.stringify(report,null,2))}
console.log(dir.pathname,report);if(report.some(x=>!x.passed))process.exitCode=1;
