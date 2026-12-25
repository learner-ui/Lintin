import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {chromium} from 'playwright';
const out=new URL('../artifacts/20260918-shownotes-links/',import.meta.url);
const browser=await chromium.launch({channel:'chrome',headless:true});
const results=[];
try {
 for(const width of [320,390,768,1024,1440]) {
  const context=await browser.newContext({viewport:{width,height:900},isMobile:width<768,hasTouch:width<768});
  const page=await context.newPage();
  await page.goto('http://127.0.0.1:3000/dashboard/episodes/5039?tab=shownotes');
  const cue=page.locator('.shownotes-timestamp').filter({hasText:'05:58'});
  await cue.waitFor();
  assert.equal(await cue.getAttribute('data-shownotes-seconds'),'358');
  assert.equal(await page.locator('.shownotes a[href="https://sourl.co/6wDGWR"]').innerText(),'就酱创造');
  await cue.scrollIntoViewIfNeeded();
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));
  await page.screenshot({path:new URL(`width-${width}.png`,out).pathname});
  results.push({width,timestamps:await page.locator('.shownotes-timestamp').allTextContents(),passed:true});
  await context.close();console.log(width,'passed');
 }
 const context=await browser.newContext();const page=await context.newPage();
 for(const sample of JSON.parse(readFileSync(new URL('samples.json',out),'utf8'))) {
  await page.goto(`http://127.0.0.1:3000/dashboard/episodes/${sample.id}?tab=shownotes`);
  await page.locator('.shownotes-timestamp').first().waitFor();
  const times=await page.locator('.shownotes-timestamp').allTextContents();
  assert(times.length>0);assert.equal(await page.locator('a .shownotes-timestamp,button .shownotes-timestamp').count(),0);
  results.push({...sample,times,passed:true});console.log(sample.id,'passed');
 }
 await page.goto('http://127.0.0.1:3000/dashboard/episodes/5039?tab=shownotes');
 const first=page.locator('[data-shownotes-seconds="96"]');
 await first.click();
 await page.waitForFunction(()=>[...document.querySelectorAll('audio')].some(a=>a.currentSrc.includes('/5039/audio')&&a.readyState>=2&&!a.paused&&Number.isFinite(a.duration)),{},{timeout:30000});
 const second=page.locator('[data-shownotes-seconds="358"]');
 await second.focus();
 await second.evaluate(e=>window.__focusedCue=e);
 await page.waitForTimeout(1500);
 assert(await second.evaluate(e=>e===window.__focusedCue&&e===document.activeElement),'player ticks preserve cue DOM and focus');
 await page.keyboard.press('Enter');
 await page.waitForFunction(()=>[...document.querySelectorAll('audio')].some(a=>a.currentSrc.includes('/5039/audio')&&a.currentTime>=358&&a.currentTime<365&&!a.paused));
 const playback=await page.evaluate(()=>{const a=[...document.querySelectorAll('audio')].find(a=>a.currentSrc.includes('/5039/audio'));const value={src:a.currentSrc,time:a.currentTime,duration:a.duration,ready:a.readyState,paused:a.paused};a.pause();return value});
 results.push({playback,keyboard:true,focusStable:true,passed:true});console.log('real playback and keyboard passed');
 await context.close();
 writeFileSync(new URL('matrix.json',out),JSON.stringify(results,null,2));
}finally{await browser.close()}
