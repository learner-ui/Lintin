import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
const base = 'http://127.0.0.1:3000';
const out = resolve(import.meta.dirname, '../artifacts', `${new Date().toISOString().replace(/[:.]/g, '-')}-loading-player-hotkeys`);
mkdirSync(out, { recursive: true });
const details = new Map(await Promise.all([4403,4404,4405].map(async id => [id, await fetch(`${base}/api/episodes/${id}?include_related=false`).then(r=>r.json())])));
const historicalJob = await fetch(`${base}/api/episodes/4404/processing`).then(r=>r.json());
assert.equal(historicalJob.status,'SUCCEEDED');
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless:true });
const report = { scope:'Local real decoded audio, isolated delayed responses/state writes; no paid processing or database mutations', cases:[] };
const pause = ms=>new Promise(r=>setTimeout(r,ms));
async function media(page) { return page.locator('audio').first().evaluate(a=>({time:a.currentTime,paused:a.paused,rate:a.playbackRate,ready:a.readyState,duration:a.duration})); }
async function trace(page) { await page.evaluate(()=>{window.__frames=[];window.__tracing=true; const sample=()=>{ const root=document.querySelector('.episode-layout'), pane=document.querySelector('.episode-workspace'), player=document.querySelector('.stable-workspace-player'); if(pane) window.__frames.push({path:location.pathname,loading:pane.classList.contains('episode-workspace-loading'),mode:root.classList.contains('mode-player')?'player':root.classList.contains('is-split')?'transcript':'content',width:pane.getBoundingClientRect().width,samePlayer:window.__stablePlayer===player,connected:window.__stablePlayer?.isConnected,playerRect:player?.getBoundingClientRect().toJSON(),lines:document.querySelectorAll('.episode-loading-lead').length,at:performance.now()}); if(window.__tracing) requestAnimationFrame(sample);};sample(); }); }
async function stopTrace(page) { return page.evaluate(()=>{window.__tracing=false;return window.__frames;}); }
try {
 for(const width of (process.env.WIDTHS||'320,390,768,1024,1440').split(',').map(Number)) {
  const context = await browser.newContext({viewport:{width,height:width===320?720:width===390?844:900},isMobile:width<1024,hasTouch:width<1024,reducedMotion:process.env.REDUCED_MOTION?'reduce':'no-preference'});
  await context.addInitScript(()=>localStorage.setItem('shengzhi-locale','en'));
  const page=await context.newPage();page.setDefaultTimeout(12000);
  const row={width,checks:[],errors:[],requests:[],mediaResponses:[]};report.cases.push(row);
  page.on('pageerror',e=>row.errors.push(e.message));
  page.on('response',r=>{if(/\/audio(?:\?|$)/.test(r.url()))row.mediaResponses.push({status:r.status(),type:r.headers()['content-type'],length:r.headers()['content-length']});});
  let revision=0, failUnprocessed=false, simulateCompletion=false;
  await page.route('**/api/**',async route=>{
   const req=route.request(),u=new URL(req.url()),p=u.pathname;
   if(!['GET','HEAD'].includes(req.method())) {
    if(/\/episodes\/\d+\/state$/.test(p))return route.fulfill({json:{...details.get(4404).state,...req.postDataJSON()}});
    row.errors.push(`Blocked mutation ${req.method()} ${p}`);return route.fulfill({status:403,json:{detail:'Isolated regression'}});
   }
   if(p==='/api/episodes'&&['history','queued'].includes(u.searchParams.get('state')))return route.fulfill({json:[]});
   if(/\/(related|translations)$/.test(p))return route.fulfill({json:[]});
   if(p.endsWith('/chat-history'))return route.fulfill({json:{episode_id:Number(p.split('/')[3]),revision:0,messages:[]}});

   if(p.endsWith('/processing'))return route.fulfill({json:{...historicalJob,episode_id:Number(p.split('/')[3]),status:simulateCompletion?'RUNNING':'SUCCEEDED'}});
   if(p===`/api/jobs/${historicalJob.job_id}`)return route.fulfill({json:{...historicalJob,status:'SUCCEEDED'}});
   const m=p.match(/^\/api\/episodes\/(4403|4404|4405)$/);
   if(m){const id=Number(m[1]);const d=structuredClone(details.get(id));row.requests.push({id,revision,at:Date.now()});if(id===4403)d.title=`${d.title} [revision ${revision}]`;if(id===4405){d.quality.workspace_ready=false;d.quality.has_corrected=false;d.sentences=[];d.ai.knowledge=null;}const fail=id===4405&&failUnprocessed;await pause(1200);if(fail)return route.fulfill({status:503,json:{detail:'Isolated load failure'}});return route.fulfill({json:d});}
   return route.continue();
  });
  try {
   await page.goto(`${base}/dashboard/episodes/4404?layout=player`,{waitUntil:'domcontentloaded'});
   await page.locator('.play-button').waitFor();await page.locator('.play-button').click();
   await page.waitForFunction(()=>{const a=document.querySelector('audio');return a.readyState>=2&&a.duration>0&&!a.paused});
   row.media=await media(page);assert.ok(row.mediaResponses.some(r=>[200,206].includes(r.status)&&/audio/.test(r.type)&&Number(r.length)>0));
   await page.evaluate(()=>{window.__audio=document.querySelector('audio');window.__stablePlayer=document.querySelector('.stable-workspace-player');});
   const mode=width>=1024?'player':'content';
   await trace(page);const coldStart=Date.now();
   await page.locator('.episode-navigation a').first().click();
   await page.locator('.episode-workspace-loading').waitFor();
   assert.equal(await page.locator('.episode-loading-lead').count(),4);
   assert.ok(await page.getByRole('tab',{name:'Summary',exact:true}).isVisible());
   const skeleton=await page.locator('.episode-loading-lead').evaluateAll(es=>es.map(e=>({rect:e.getBoundingClientRect().toJSON(),animation:getComputedStyle(e).animationName})));
   assert.equal(skeleton[0].rect.height,width>=1024?18:16);assert.equal(skeleton[3].rect.width,skeleton[0].rect.width/2);
   assert.equal(skeleton[0].rect.y,width<640?282:width<1024?330:367);
   const loadingGeometry=await page.evaluate(()=>{
    window.__routeFrame=document.querySelector('.episode-layout');
    const r=s=>document.querySelector(s).getBoundingClientRect().toJSON();
    return {cover:r('.episode-loading-cover'),meta:r('.episode-loading-meta'),title:r('.episode-loading-title'),slot:r('.episode-loading-title-slot'),byline:r('.episode-loading-byline')};
   });
   row.loadingGeometry=loadingGeometry;
   assert.equal(loadingGeometry.cover.width,width<640?80:width<1024?112:144);
   assert.equal(loadingGeometry.cover.height,loadingGeometry.cover.width);
   assert.equal(loadingGeometry.meta.height,width<640?16:width<1024?20:24);
   assert.equal(loadingGeometry.title.y,loadingGeometry.slot.y,'title skeleton must start at actual title baseline');
   assert.equal(loadingGeometry.title.height,width<640?24:28);
   assert.equal(loadingGeometry.byline.height,width<640?24:28);
   assert.equal(loadingGeometry.title.y,width<640?68:width<1024?88:96);
   assert.equal(loadingGeometry.byline.y,width<640?136:width<1024?148:184);
   if(process.env.REDUCED_MOTION)assert.equal(skeleton[0].animation,'none');
   await page.screenshot({path:resolve(out,`${width}-loading.png`)});
   await page.locator('.play-button').waitFor();row.coldMs=Date.now()-coldStart;
   assert.ok(await page.evaluate(()=>window.__routeFrame===document.querySelector('.episode-layout')),'loading → ready remounted the route frame');
   assert.equal(await page.locator('.episode-workspace').evaluate(e=>getComputedStyle(e).animationName),'none','metadata must not fade out again after loading');
   row.coldFrames=await stopTrace(page);
   const target=row.coldFrames.filter(f=>f.path.endsWith('/4403'));
   assert.ok(target.some(f=>f.loading));assert.ok(target.every(f=>f.mode===mode));
   if(width>=1024){assert.ok(row.coldFrames.every(f=>f.samePlayer&&f.connected),'current player remounted');const rects=row.coldFrames.map(f=>f.playerRect);assert.ok(rects.every(r=>r.x===rects[0].x&&r.y===rects[0].y&&r.width===rects[0].width&&r.height===rects[0].height),'player geometry changed');assert.equal(await page.locator('.stable-workspace-player').evaluate(e=>getComputedStyle(e).animationName),'none');}
   if(width>=1024){
    const requestsBefore=row.requests.length;
    for(const name of ['Transcript split view','Single column','Player split view']){
     await page.getByRole('button',{name,exact:true}).click();
     assert.equal(await page.locator('.episode-workspace-loading').count(),0);
     assert.ok(await page.evaluate(()=>window.__routeFrame===document.querySelector('.episode-layout')),'mode switch remounted frame');
    }
    assert.equal(row.requests.length,requestsBefore,'layout change fetched detail again');
   }
   assert.ok(await page.evaluate(()=>window.__audio===document.querySelector('audio')));
   row.checks.push('cold skeleton, mode continuity, same decoded audio/player owner');
   await page.locator('.episode-navigation a').last().click();await page.waitForURL('**/episodes/4404');await page.locator('.play-button').waitFor();
   revision=1;await trace(page);const warmStart=Date.now();await page.locator('.episode-navigation a').first().click();await page.waitForURL('**/episodes/4403');await page.locator('.play-button').waitFor();row.warmMs=Date.now()-warmStart;
   row.warmFrames=await stopTrace(page);assert.ok(row.warmFrames.filter(f=>f.path.endsWith('/4403')).every(f=>!f.loading));
   await page.waitForFunction(()=>document.querySelector('h1')?.textContent.includes('[revision 1]'));
   assert.equal(row.requests.filter(r=>r.id===4403).length,2);row.checks.push('warm return renders without skeleton and revalidates fresh content');
   assert.equal((await media(page)).paused,false);assert.ok((await media(page)).time>row.media.time);
   await page.keyboard.press('k');await page.waitForFunction(()=>document.querySelector('audio').paused);
   // Direct application commands and negative combinations, after a real control click.
   if(width>=1024) await page.getByRole('button',{name:'Player split view',exact:true}).click();
   const before=await media(page);
   for(const key of ['Enter','Space','/','Control+k','Alt+j','Shift+k','Meta+j','x']){await page.keyboard.press(key);const after=await media(page);assert.equal(after.paused,before.paused,key);assert.equal(after.time,before.time,key);assert.ok(page.url().includes('/episodes/4403'),key);}
   await page.keyboard.press('l');assert.ok(Math.abs((await media(page)).time-before.time-10)<.1);
   await page.keyboard.press('j');assert.ok(Math.abs((await media(page)).time-before.time)<.1);
   await page.keyboard.press('Shift+>');assert.equal((await media(page)).rate,1.25);
   await page.keyboard.press('Shift+<');assert.equal((await media(page)).rate,1);
   const unsupported=await page.evaluate(()=>{const time=document.querySelector('audio').currentTime;for(const props of [{repeat:true},{isComposing:true},{ctrlKey:true},{metaKey:true}])window.dispatchEvent(new KeyboardEvent('keydown',{key:'l',bubbles:true,cancelable:true,...props}));return time;});assert.equal((await media(page)).time,unsupported);
   const focused=await page.evaluate(()=>({tag:document.activeElement.tagName,outline:getComputedStyle(document.activeElement).outlineStyle}));assert.equal(focused.tag,'BODY');
   await page.keyboard.press('Shift+?');await page.locator('dialog.hotkeys-dialog[open]').waitFor();await page.keyboard.press('k');assert.equal((await media(page)).paused,true);await page.keyboard.press('Escape');
   await page.getByRole('tab',{name:'Transcript',exact:true}).click();
   await page.locator('.sentence-transcript').waitFor();
   const sync=page.locator('.transcript-follow-locator');
   assert.equal(await sync.count(),0);
   await page.keyboard.press('s');await sync.waitFor();await page.keyboard.press('s');await sync.waitFor({state:'detached'});
   await page.keyboard.press('Space');assert.equal(await sync.count(),0);
   await page.evaluate(async()=>{for(let i=0;i<2;i++)window.dispatchEvent(new KeyboardEvent('keydown',{key:'s',bubbles:true,cancelable:true}));await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});assert.equal(await sync.count(),0,'rapid sync toggles must compose');
   // Text entry is intentionally preserved, including Enter/newline and spaces.
   await page.evaluate(()=>{const box=document.createElement('textarea');box.id='isolated-editor';document.body.append(box);box.focus();});
   await page.keyboard.type('k l /');await page.keyboard.press('Enter');assert.equal(await page.locator('#isolated-editor').inputValue(),'k l /\n');assert.equal((await media(page)).paused,true);await page.locator('#isolated-editor').evaluate(e=>e.remove());
   await page.keyboard.press('Shift+C');await page.waitForURL('**/episodes/4404?tab=clips&t=*');assert.ok(await page.evaluate(()=>window.__audio===document.querySelector('audio')),'clip hotkey reloaded document');
   row.checks.push('exact hotkeys, Enter/Space ignored, no focus outline, modal/editing guards, S and SPA Clip');
   await page.locator('.play-button').waitFor();
   failUnprocessed=true;await page.locator('.episode-navigation a').last().click();await page.locator('.episode-loading-status[role=alert]').waitFor();assert.equal(await page.locator('.workspace-side-panel').count(),0);
   await page.goBack();await page.locator('.play-button').waitFor();failUnprocessed=false;
   await page.locator('.episode-navigation a').last().click();await page.locator('.episode-workspace-loading').waitFor();await page.goBack();await page.locator('.play-button').waitFor();await pause(1400);assert.ok(page.url().includes('/4404'));assert.equal(await page.locator('.episode-layout.is-split').count(),width>=1024?1:0);
   row.checks.push('failed cold load and aborted late response preserve current episode/audio');
   await page.locator('.episode-navigation a').last().click();await page.waitForURL('**/episodes/4405');await page.locator('.play-button').waitFor();assert.equal(await page.locator('.episode-layout.is-split').count(),0);assert.equal(await page.locator('.stable-workspace-player').count(),0);row.checks.push('known unprocessed content exits split without changing current audio');
   assert.ok(await page.evaluate(()=>window.__audio===document.querySelector('audio')));
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),0);
   await page.screenshot({path:resolve(out,`${width}-settled.png`)});
   if(width===1440){
    simulateCompletion=true;const beforeRequests=row.requests.filter(r=>r.id===4404).length;
    const completed=[];const record=r=>{const u=new URL(r.url());if(u.pathname==='/api/episodes/4404')completed.push(r);};page.on('response',record);
    await page.goto(`${base}/dashboard/episodes/4404?layout=player`,{waitUntil:'domcontentloaded'});await page.locator('.play-button').waitFor();
    for(let retry=0;completed.length<2&&retry<30;retry++)await pause(100);
    assert.equal(completed.length,2,'newly completed job must refresh detail exactly once');await pause(1700);
    assert.equal(row.requests.filter(r=>r.id===4404).length-beforeRequests,2);page.off('response',record);
    row.checks.push('historic completion has no duplicate detail; observed RUNNING→SUCCEEDED refreshes once');
    simulateCompletion=false;
    await page.getByRole('button',{name:'Transcript split view',exact:true}).click();
    await page.locator('.episode-navigation a').first().click();await page.locator('.episode-workspace-loading').waitFor();
    assert.equal(await page.getByRole('tab',{name:'Transcript',exact:true}).count(),0);
    assert.equal(await page.locator('.episode-loading-lead').count(),4);assert.equal(await page.locator('.workspace-pane-card').count(),0);
    await page.screenshot({path:resolve(out,`${width}-transcript-loading.png`)});await page.locator('.workspace-pane-card').waitFor();
    row.checks.push('transcript loading keeps six tabs, four lines and an empty reader pane');

   }

  }catch(e){row.errors.push(e.stack);await page.screenshot({path:resolve(out,`${width}-failure.png`)});}
  await context.close();writeFileSync(resolve(out,'report.json'),JSON.stringify(report,null,2));
 }
}finally{await browser.close();}
console.log(JSON.stringify({out,cases:report.cases.map(({width,checks,errors,coldMs,warmMs})=>({width,checks,errors,coldMs,warmMs}))},null,2));
if(report.cases.some(r=>r.errors.length))process.exitCode=1;
