import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {chromium} from 'playwright';

const base='http://127.0.0.1:3000', clipId='fbd84ce7f8904f9d84a89e888fe75f81';
const directory=new URL(`../artifacts/${new Date().toISOString().replaceAll(':','-')}-episode-clip-journey/`,import.meta.url);
mkdirSync(directory,{recursive:true});
const response=await fetch(`${base}/api/clips/${clipId}`);assert.ok(response.ok);const clip=await response.json();
assert.equal(clip.episode_id,4402);assert.equal(clip.start_seconds,30.3);assert.equal(clip.end_seconds,33.6);
const audioResponse=await fetch(`${base}/api/clips/${clipId}/audio`);
const bytes=Buffer.from(await audioResponse.arrayBuffer());assert.ok(audioResponse.ok);assert.match(audioResponse.headers.get('content-type'),/^audio\//);assert.ok(bytes.length>0);
const browser=await chromium.launch({channel:'chrome',headless:true});const report=[];
try {for(const [width,height] of [[320,720],[390,844],[768,900],[1024,900],[1440,900]]) {
 const context=await browser.newContext({viewport:{width,height},isMobile:width<768,hasTouch:width<=768});
 const page=await context.newPage();page.setDefaultTimeout(10000);const unexpected=[];
 await context.route('**/api/**',route=>{
  const request=route.request(),{pathname}=new URL(request.url());
  if(request.method()==='GET')return route.continue();
  // Keep navigation/player preference writes inside this browser, never in the real library.
  if(request.method()==='PUT'&&/^\/api\/episodes\/\d+\/state$/.test(pathname))return route.fulfill({json:{is_read:true}});
  unexpected.push({pathname,method:request.method()});return route.abort();
 });
 try {
  await page.goto(`${base}/dashboard/episodes/4402?tab=clips`);
  const card=page.locator('.episode-clip-card').filter({has:page.locator(`a[href="/dashboard/clips/${clipId}"]`)});
  await card.waitFor();await card.scrollIntoViewIfNeeded();
  const cardRect=await card.boundingBox();assert.ok(cardRect.x>=0&&cardRect.x+cardRect.width<=width);
  const more=card.getByRole('button',{name:/更多操作/}),control=page.getByRole('dialog',{name:'片段操作',exact:true});
  await more.click();await control.waitFor();await control.getByRole('button',{name:'播放',exact:true}).click();
  const review=page.getByRole('region',{name:'片段复习',exact:true});await review.waitFor();
  await page.waitForFunction(id=>[...document.querySelectorAll('audio')].some(a=>(a.currentSrc||a.src).includes(`/clips/${id}/audio`)&&a.readyState>=2&&!a.paused&&a.duration>0),clipId);
  const media=await page.evaluate(id=>{const a=[...document.querySelectorAll('audio')].find(a=>(a.currentSrc||a.src).includes(`/clips/${id}/audio`));return {duration:a.duration,readyState:a.readyState,paused:a.paused,time:a.currentTime};},clipId);
  assert.ok(Math.abs(media.duration-(clip.end_seconds-clip.start_seconds))<.1);
  await page.waitForTimeout(180);
  assert.ok(await page.evaluate(id=>[...document.querySelectorAll('audio')].find(a=>(a.currentSrc||a.src).includes(`/clips/${id}/audio`)).currentTime,clipId)>media.time);
  await review.getByRole('button',{name:'结束片段复习'}).click();await review.waitFor({state:'detached'});
  assert.equal(await page.locator('audio').nth(1).evaluate(a=>a.paused),true);
  await more.click();await control.getByRole('button',{name:clip.list_name||'加入列表',exact:true}).click();
  const add=page.getByRole('dialog',{name:'加入列表',exact:true});await add.waitFor();
  await add.getByRole('combobox').click();await page.getByRole('listbox').waitFor();await page.keyboard.press('Escape');await add.waitFor();
  await add.getByRole('button',{name:'新建列表',exact:true}).click();const create=page.getByRole('dialog',{name:'新建列表',exact:true});await create.waitFor();
  await page.keyboard.press('Escape');await create.waitFor({state:'detached'});await add.getByRole('button',{name:'取消',exact:true}).click();await add.waitFor({state:'detached'});
  await page.waitForFunction(()=>document.body.style.pointerEvents!=='none'&&document.body.style.overflow!=='hidden');
  await card.locator(`a[href="/dashboard/clips/${clipId}"]`).click();await page.waitForURL(`**/dashboard/clips/${clipId}`);
  await page.getByRole('heading',{name:clip.episode_title,exact:true}).waitFor();
  await page.getByRole('button',{name:'导出',exact:true}).click();const menu=page.getByRole('menu',{name:'导出',exact:true});await menu.waitFor();
  const downloadPromise=page.waitForEvent('download');await menu.getByRole('menuitem',{name:'下载音频',exact:true}).click();
  const download=await downloadPromise;const output=new URL(`${width}.m4a`,directory).pathname;await download.saveAs(output);assert.deepEqual(readFileSync(output),bytes);
  await page.getByRole('button',{name:'返回',exact:true}).click();await page.waitForURL('**/dashboard/episodes/4402?tab=clips');await card.waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth),false);assert.deepEqual(unexpected,[]);
  await page.screenshot({path:new URL(`${width}-returned.png`,directory).pathname});
  report.push({width,height,passed:true,cardRect,media,downloadBytes:bytes.length});
 }catch(error){report.push({width,height,passed:false,error:String(error),stack:error.stack,unexpected});console.log(width,error.stack);await page.screenshot({path:new URL(`${width}-failure.png`,directory).pathname}).catch(()=>{});}
 finally{await context.close();}
}}finally{await browser.close();writeFileSync(new URL('report.json',directory),JSON.stringify(report,null,2));}
console.log(directory.pathname,JSON.stringify(report,null,2));if(report.some(item=>!item.passed))process.exitCode=1;
