import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';

// Real, traceable local podcast recording; no production credentials or writes.
const origin='http://127.0.0.1:3444';
const out=new URL('../artifacts/2026-11-05-system-media/',import.meta.url);
await mkdir(out,{recursive:true});
const results=[];
for(const engine of ['chromium','webkit']){
 const browser=engine==='chromium'?await chromium.launch({channel:'chrome',headless:true}):await webkit.launch({headless:true});
 try{
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await context.route('**/*',r=>['127.0.0.1','localhost'].includes(new URL(r.request().url()).hostname)?r.continue():r.abort());
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`${origin}/dashboard/episodes/102`);
  assert.equal(await page.evaluate(()=>navigator.mediaSession.metadata),null);
  await page.getByRole('button',{name:'播放',exact:true}).first().click();
  await page.waitForFunction(()=>[...document.querySelectorAll('audio')].some(a=>!a.paused&&a.readyState>=2&&Number.isFinite(a.duration)&&a.duration>0));
  await page.waitForFunction(()=>navigator.mediaSession.metadata?.artwork.length>0);
  const current=await page.locator('.global-player img').first().getAttribute('src');
  const metadata=await page.evaluate(()=>({title:navigator.mediaSession.metadata.title,artist:navigator.mediaSession.metadata.artist,artwork:navigator.mediaSession.metadata.artwork.map(a=>a.src)}));
  assert.equal(metadata.artwork[0],new URL(current,origin).href);
  assert.ok(metadata.title.includes('蓝箭航天'));assert.equal(metadata.artist,'声动早咖啡');
  const decoded=await page.evaluate(async()=>{const img=new Image();img.src=navigator.mediaSession.metadata.artwork[0].src;await img.decode();return {width:img.naturalWidth,height:img.naturalHeight};});
  assert.ok(decoded.width>0&&decoded.height>0);
  await page.evaluate(()=>{window.acceptanceMetadata=navigator.mediaSession.metadata;});
  await page.locator('.global-player').getByRole('button',{name:'暂停',exact:true}).click();
  assert.equal(await page.evaluate(()=>navigator.mediaSession.metadata===window.acceptanceMetadata),true);
  await page.locator('.global-player').getByRole('button',{name:'播放',exact:true}).click();
  await page.locator('.mobile-nav a[href="/dashboard/home"]').click();
  await page.waitForURL('**/dashboard/home');
  assert.equal(await page.evaluate(()=>navigator.mediaSession.metadata===window.acceptanceMetadata),true,'browsing must not replace the currently playing cover');
  await page.locator('.global-player').getByRole('button',{name:'暂停',exact:true}).click();
  await page.locator('.mobile-nav a[href^="/login"]').click();
  await page.waitForURL('**/login?**');
  await page.waitForFunction(()=>navigator.mediaSession.metadata===null);
  assert.deepEqual(errors,[]);
  results.push({engine,metadata,decoded,pauseResume:'passed',navigation:'passed',cleanup:'passed'});
  console.log(`PASS ${engine}: real playback, decoded programme cover, pause/navigation/cleanup`);
  await context.close();
 }finally{await browser.close();}
}
await writeFile(new URL('report.json',out),JSON.stringify(results,null,2));
