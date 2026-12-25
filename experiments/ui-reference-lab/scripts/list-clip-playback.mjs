import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdirSync,writeFileSync } from 'node:fs';
const base='http://127.0.0.1:3000',id='b285fa2285a34f7a8f9daa8765e7d39e';
const output=new URL('../artifacts/'+new Date().toISOString().replace(/[:.]/g,'-')+'-list-clip-playback/',import.meta.url);mkdirSync(output,{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true}),report=[];
try{for(const width of [390,1440]){
 const context=await browser.newContext({viewport:{width,height:900},isMobile:width<1024,hasTouch:width<1024});const page=await context.newPage();page.setDefaultTimeout(12000);
 await page.route('**/*',route=>{const r=route.request(),u=new URL(r.url());return u.origin===base&&r.method()==='GET'?route.continue():route.abort();});
 const responses=[];page.on('response',r=>{if(r.url().includes(id))responses.push(r)});
 await page.goto(base+'/dashboard/lists/2?kind=clips');
 const card=page.locator('.episode-clip-card').filter({has:page.locator('a[href="/dashboard/clips/'+id+'"]')});
 await card.locator('.episode-clip-more').click();
 await page.getByRole('dialog').getByRole('button',{name:/^播放$|^Play$|^立即播放$|^Play Now$/}).click();
 await page.waitForFunction(id=>[...document.querySelectorAll('audio')].some(a=>a.src.includes(id)&&a.readyState>=2&&Number.isFinite(a.duration)&&a.duration>0&&!a.paused),id,{timeout:12000});
 const media=await page.evaluate(id=>{const a=[...document.querySelectorAll('audio')].find(a=>a.src.includes(id));return {src:a.src,readyState:a.readyState,duration:a.duration,paused:a.paused}},id);
 await page.getByRole('region',{name:'片段复习',exact:true}).getByRole('button',{name:'暂停片段',exact:true}).click();
 assert.equal(await page.evaluate(id=>[...document.querySelectorAll('audio')].find(a=>a.src.includes(id)).paused,id),true);
 const response=responses.find(r=>(r.headers()['content-type']||'').startsWith('audio/'));assert.ok(response,'No audio response');
 const bytes=(await response.body()).byteLength;assert.ok(response.status()>=200&&response.status()<300&&bytes>0);
 report.push({width,media,status:response.status(),mime:response.headers()['content-type'],bytes,pausedAfterClick:true});
 await context.close();
}}finally{await browser.close();writeFileSync(new URL('report.json',output),JSON.stringify(report,null,2));}
console.log('Real List Clip playback passed',report.length,'/2',output.pathname);
