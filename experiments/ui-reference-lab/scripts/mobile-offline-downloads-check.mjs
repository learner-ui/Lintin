import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright';
import { nativeFixture } from './mobile-episode-fixture.mjs';
import { createEpisodeRouteCssFixture, createEpisodeRouteCssAudit, installEpisodeRouteCssFixtureRoutes } from './episode-route-css-fixture.mjs';
import { contextOptions, MOBILE, startIsolatedWeb, WEB, widths } from './mobile-parity-helpers.mjs';

const fixture = createEpisodeRouteCssFixture(), id = fixture.ids.processed;
fixture.processed.episode.description='<p style="color:red">Download description without HTML markup.</p>';
fixture.processed.sentences[0].start_seconds=0;
fixture.processed.quality.can_stream=true;fixture.processed.quality.audio_source='local';
fixture.processed.episode.episode_url='https://example.com/publisher/episode#notes';
const engine = process.env.LINTIN_UI_ENGINE === 'webkit' ? 'webkit' : 'chromium';
const folder = new URL(`../artifacts/${new Date().toISOString().replaceAll(':','-')}-offline-${engine}/`, import.meta.url);
mkdirSync(folder,{recursive:true});
// Existing 3.3s clip from episode-clip-journey; real decoded media, never a full-episode substitute.
const audioFixture=readFileSync(new URL('../artifacts/2026-09-25T17-46-17.725Z-episode-clip-journey/390.m4a',import.meta.url));
const report = [], server = startIsolatedWeb({ preview: process.env.LINTIN_UI_BUILD !== 'live' });
let currentPage, currentContext;
const profiles=[];
const browser = engine === 'webkit' ? null : await chromium.launch({channel:'chrome'});
const makeRun = native => ({ language_code:'en',language_label:'English',short_code:'EN',status:'SUCCEEDED',run_id:'saved-en',
  output:{ language_code:'en',language_label:'English',summary:'Saved English summary',takeaways:[],outline:[],mindmap:{name:'Translated map',children:[]},keywords:[],highlights:[],qa:[],
    transcript:fixture.processed.sentences.map((s,index)=>({sentence_id:String(native?index:s.id),text:`English sentence ${index}.`})) } });

async function installNative(page) {
  await nativeFixture(page,{id,title:fixture.processed.title,description:fixture.processed.episode.description});
  await page.addInitScript(({id,knowledge,sentences,run})=>{
    const bridge=window.Capacitor, original=bridge.nativePromise, test=window.episodeTest;
    bridge.PluginHeaders.push({name:'Keyboard',methods:[...['setResizeMode','setAccessoryBarVisible','removeListener'].map(name=>({name,rtype:'promise'})),{name:'addListener',rtype:'callback'}]});
    bridge.PluginHeaders.find(p=>p.name==='LintinASR').methods.push({name:'segments',rtype:'promise'});
    bridge.PluginHeaders.find(p=>p.name==='LintinKnowledge').methods.push({name:'content',rtype:'promise'});
    bridge.PluginHeaders.find(p=>p.name==='LintinLibrary').methods.push(...['startDownload','cancelDownload','removeDownload'].map(name=>({name,rtype:'promise'})));
    test.audio=JSON.parse(sessionStorage.getItem('test-audio')||'false'); test.started=0; test.failDownload=false; test.downloadCalls=[];
    const record=()=>({episodeID:id,attempt:'00000000-0000-4000-8000-000000000042',state:test.audio?'DOWNLOADED':test.failDownload?'FAILED':'DOWNLOADING',receivedBytes:test.audio?1000:400,expectedBytes:1000});
    const downloads=()=>{
      if(test.started && Date.now()-test.started>1200&&!test.failDownload) {test.audio=true;sessionStorage.setItem('test-audio','true');}
      return {revision:test.audio?3:test.started?2:1,downloads:test.started||test.audio?[record()]:[],downloadedBytes:test.audio?1000:0};
    };
    bridge.nativePromise=async(plugin,method,options)=>{
      if(plugin==='Keyboard')return {};
      if(plugin==='LintinLibrary'&&method==='getEpisode'){const r=await original(plugin,method,options);r.episode.webpageURL='https://example.com/publisher/episode#notes';r.episode.positionSeconds=0;r.episode.hasLocalAudio=test.audio;r.episode.hasTranscript=true;r.episode.workspaceReady=true;return r;}
      if(plugin==='LintinLibrary'&&['startDownload','cancelDownload','removeDownload','listDownloads'].includes(method)){
        test.downloadCalls.push(method);
        if(method==='startDownload')test.started=Date.now();
        if(method==='cancelDownload'||method==='removeDownload'){test.audio=false;test.started=0;sessionStorage.setItem('test-audio','false');if(method==='removeDownload')await original('LintinLibrary','playerCommand',{action:'pause'});}
        return downloads();
      }
      if(plugin==='LintinKnowledge'&&method==='episodeState')return {state:{episodeID:id,generation:1,bundleID:'bundle',sourceAvailable:true,sourceKind:'canonical_asr',status:'COMPLETED'}};
      if(plugin==='LintinKnowledge'&&method==='content')return {content:{episodeID:id,bundleID:'bundle',providerID:'fixture',model:'fixture',promptVersion:'fixture',inputSHA256:'fixture',publishedAt:1790467200,sourceAvailable:true,json:JSON.stringify(knowledge)}};
      if(plugin==='LintinKnowledge'&&method==='translations')return {valueJSON:JSON.stringify([run])};
      if(plugin==='LintinASR'&&method==='episodeState')return {state:{episodeID:id,transcriptRevision:1,transcript:{episodeID:id,taskID:'00000000-0000-4000-8000-000000000042',revision:1,rawSHA256:'a'.repeat(64),language:'zh',segmentCount:sentences.length,contentBytes:1000}}};
      if(plugin==='LintinASR'&&method==='segments')return {...options,segments:sentences.slice(options.offset,options.offset+options.limit).map((s,i)=>({index:options.offset+i,start:s.start_seconds,end:s.end_seconds,text:s.text,speaker:s.speaker??null}))};
      return original(plugin,method,options);
    };
  },{id,knowledge:fixture.processed.ai.knowledge.output,sentences:fixture.processed.sentences,run:makeRun(true)});
}
async function openDownload(page) {
  await page.evaluate(()=>document.fonts.ready);
  await page.waitForTimeout(400);
  await page.getByRole('button',{name:'更多操作',exact:true}).click();
  const item=page.getByRole('menuitem',{name:'下载',exact:true});
  await item.waitFor();await page.waitForTimeout(180);
  await item.evaluate(el=>{const menu=el.closest('[role="menu"]');if(el.offsetTop+el.offsetHeight>menu.scrollTop+menu.clientHeight)menu.scrollTop=el.offsetTop+el.offsetHeight-menu.clientHeight;});
  const box=await item.boundingBox();assert(box&&box.y>=0&&box.y+box.height<=page.viewportSize().height);
  // Real screen tap: locator.click's scrollIntoView can move the sticky parent itself.
  const hit=await item.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));});assert(hit);
  if(page.viewportSize().width<1024)await page.touchscreen.tap(box.x+box.width/2,box.y+box.height/2);
  else await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
  await page.getByRole('heading',{name:'下载节目',exact:true}).waitFor();
  await page.waitForTimeout(300);
}
try {
  await server.ready();
  for(const width of (process.env.LINTIN_UI_WIDTHS?.split(',').map(Number)||widths))for(const side of ['web','mobile']){
    console.log({width,side});
    // WebKit's ephemeral test sessions reject IDB Blob writes. Use an isolated persistent profile,
    // matching normal saved-download usage; never connect to or inspect a user browser profile.
    const profile=engine==='webkit'?mkdtempSync(join(tmpdir(),'lintin-offline-webkit-')):null;
    if(profile)profiles.push(profile);
    const context=profile?await webkit.launchPersistentContext(profile,contextOptions(width)):await browser.newContext(contextOptions(width));
    currentContext=context;
    const page=await context.newPage(), errors=[];currentPage=page;
    page.on('pageerror',e=>errors.push(String(e)));page.setDefaultTimeout(15000);
    await page.addInitScript(()=>{window.copiedText='';Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copiedText=text;}}});});
    await context.route('**/*',route=>{
      const url=new URL(route.request().url());
      // WebKit routes local Blob media through this guard too; a Blob is not an external request.
      const localBlob=url.protocol==='blob:'&&new URL(url.origin).hostname==='127.0.0.1';
      return url.hostname==='127.0.0.1'||localBlob?route.continue():route.abort();
    });
    if(side==='web') {
      await installEpisodeRouteCssFixtureRoutes(page,fixture,createEpisodeRouteCssAudit(),WEB);
      await page.route(`**/api/episodes/${id}/translations`,route=>route.fulfill({json:[makeRun(false)]}));
      await page.route(`**/api/episodes/${id}/audio`,route=>route.fulfill({body:audioFixture,headers:{'content-type':'audio/mp4','content-length':String(audioFixture.length)}}));
    } else await installNative(page);
    const base=side==='web'?WEB:MOBILE+'/#';
    await page.goto(`${base}/dashboard/episodes/${id}?tab=transcript`);
    await page.locator('[data-transcript-id]').first().waitFor();
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.waitForTimeout(500);
    if(side==='mobile') {
      await page.waitForFunction(()=>window.episodeTest.calls.some(call=>call.method==='setEpisodeState' && call.options.field==='isRead'));
      const reads=await page.evaluate(()=>window.episodeTest.calls.filter(call=>call.method==='setEpisodeState' && call.options.field==='isRead'));
      assert.equal(reads.length,1); assert.equal(reads[0].options.value,true);
    }
    const originalHero=await page.locator('.episode-hero').boundingBox();
    for(const theme of ['light','dark']){
      await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);
      await page.getByRole('button',{name:'更多操作',exact:true}).click();
      await page.getByRole('menuitem',{name:'原始链接',exact:true}).waitFor();
      await page.waitForTimeout(180);
      const ordinaryMenu=page.getByRole('menu');
      const ordinaryItems=await ordinaryMenu.getByRole('menuitem').allTextContents();
      assert(!ordinaryItems.some(label=>label.includes('管理本集内容')));
      assert.equal(await page.getByRole('menuitem',{name:'原始链接',exact:true}).getAttribute('href'),'https://example.com/publisher/episode#notes');
      assert.equal(await page.getByRole('menuitem',{name:'原始链接',exact:true}).getAttribute('target'),'_blank');
      assert.deepEqual(ordinaryItems.slice(-3),['分享','原始链接','下载']);
      if(width<1024)assert.deepEqual(ordinaryItems.slice(0,6),['接着播放','加入队尾',ordinaryItems[2],'标记完成','收藏','加入列表']);
      if(width===390)await page.screenshot({path:new URL(`${side}-${theme}-menu.png`,folder).pathname});
      await ordinaryMenu.press('Escape');
      await ordinaryMenu.waitFor({state:'hidden'});
      await page.waitForTimeout(180);
      if(process.env.LINTIN_UI_SCOPE!=='menus') {
      assert((await page.locator('.transcript-turn-copy>span.active,.transcript-turn-translation>span.active').count())>0);
      await page.locator('[data-transcript-id]').first().click();
      await page.locator('.transcript-sentence-actions').waitFor();
      assert.equal(await page.locator('.transcript-turn-copy>span.active').count(),0);
      assert.equal(await page.locator('.selected.active').count(),0);
      await page.getByRole('button',{name:'关闭操作',exact:true}).click();
      await page.getByRole('button',{name:'翻译',exact:true}).click();
      const english=page.getByRole('button',{name:/English/});
      if(await english.isEnabled()) await english.click();
      // The translation dialog's Use action may keep the panel open.
      await page.getByRole('button',{name:'关闭',exact:true}).click();
      await page.locator('[data-transcript-translation-id]').first().click();
      await page.locator('.transcript-sentence-actions').waitFor();
      assert.equal(await page.locator('[data-transcript-id].selected').count(),0);
      assert.equal(await page.locator('[data-transcript-translation-id].selected').count(),1);
      assert.equal(await page.locator('.transcript-turn-copy>span.active').count(),1);
      assert.equal(await page.locator('.transcript-turn-translation>span.active').count(),0);
      assert.match(await page.evaluate(()=>getSelection().toString()),/English sentence/);
      await page.locator('.transcript-sentence-actions').getByRole('button',{name:'复制',exact:true}).click();
      assert.equal(await page.evaluate(()=>window.copiedText),'English sentence 0.');
      await page.getByRole('button',{name:'关闭操作',exact:true}).click();
      // Selecting another sentence must preserve both layers of the current playback sentence.
      for(const layer of ['source','translation']) {
        const selector=layer==='source'?'[data-transcript-id]':'[data-transcript-translation-id]';
        const target=page.locator(selector).nth(1);
        const expected=(await target.textContent()).trim();
        await target.click();
        await page.locator('.transcript-sentence-actions').waitFor();
        assert.equal(await page.locator('.transcript-turn-copy>span.active').count(),1);
        assert.equal(await page.locator('.transcript-turn-translation>span.active').count(),1);
        assert.equal(await page.locator('.selected.active').count(),0);
        assert.equal(await page.evaluate(()=>getSelection().toString().trim()),expected);
        const style=await target.evaluate(el=>({color:getComputedStyle(el).color,parentColor:getComputedStyle(el.parentElement).color,background:getComputedStyle(el).backgroundColor}));
        assert.equal(style.color,style.parentColor);
        if(width<1024)assert.equal(style.background,'rgba(0, 0, 0, 0)');
        if(width===390&&theme==='dark')await page.screenshot({path:new URL(`${side}-selected-${layer}.png`,folder).pathname});
        await page.getByRole('button',{name:'关闭操作',exact:true}).click();
      }
      // Reproduce WKWebView retaining a cross-language range through a simple tap.
      // The tap must replace it with the target sentence instead of hiding the toolbar.
      await page.evaluate(()=>{
        const source=document.querySelector('[data-transcript-id]'), translated=document.querySelector('[data-transcript-translation-id]');
        const range=document.createRange();range.setStart(source.firstChild,0);range.setEnd(translated.firstChild,translated.textContent.length);
        getSelection().removeAllRanges();getSelection().addRange(range);
        const rect=translated.getBoundingClientRect();
        for(const type of ['pointerdown','pointerup'])translated.dispatchEvent(new PointerEvent(type,{bubbles:true,pointerType:'touch',clientX:rect.x+5,clientY:rect.y+5}));
        translated.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:rect.x+5,clientY:rect.y+5}));
      });
      await page.locator('.transcript-sentence-actions').waitFor();
      assert.equal(await page.evaluate(()=>getSelection().toString()),'English sentence 0.');
      assert.equal(await page.locator('[data-transcript-id].selected').count(),0);
      await page.getByRole('button',{name:'关闭操作',exact:true}).click();
      }
      await openDownload(page);
      const dialog=page.locator('dialog[open]'), boxes=dialog.getByRole('checkbox');
      const submit=dialog.getByRole('button',{name:'下载选中内容',exact:true});
      assert.equal(await submit.isDisabled(),true);
      if(side==='mobile') {assert.equal(await boxes.nth(0).isDisabled(),true);assert.equal(await boxes.nth(0).isChecked(),true);assert.equal(await boxes.nth(2).isDisabled(),true);assert.equal(await boxes.nth(2).isChecked(),true);}
      else if(theme==='light'){
        await boxes.nth(0).check();
        await dialog.getByText('English',{exact:true}).waitFor();
        await boxes.nth(2).check();
      }
      const geometry=await dialog.evaluate(el=>{const r=el.querySelector('section').getBoundingClientRect();return {left:r.left,right:r.right,width:r.width,visual:visualViewport.width,overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth};});
      assert(geometry.left>=-1&&geometry.right<=geometry.visual+1);assert.equal(geometry.overflow,0);
      if(width===390)await page.screenshot({path:new URL(`${side}-${theme}-download.png`,folder).pathname});
      await dialog.getByRole('button',{name:'取消',exact:true}).click();
      report.push({width,side,theme,geometry});
    }
    if(side==='mobile') {
      await page.evaluate(()=>{window.episodeTest.failDownload=true;});
      await openDownload(page);
      let dialog=page.locator('dialog[open]');
      await dialog.getByRole('checkbox').nth(1).check();
      await dialog.getByRole('button',{name:'下载选中内容',exact:true}).click();
      await dialog.getByRole('alert').waitFor();
      assert.equal(await dialog.getByRole('checkbox').nth(0).isChecked(),true);
      await page.evaluate(()=>{window.episodeTest.failDownload=false;});
      await dialog.getByRole('button',{name:'下载选中内容',exact:true}).click();
      await page.getByText('正在下载音频 40%',{exact:true}).waitFor();
      await dialog.getByRole('button',{name:'停止下载',exact:true}).click();
      await page.waitForFunction(()=>window.episodeTest.downloadCalls.includes('cancelDownload'));
    }
    await openDownload(page);
    const dialog=page.locator('dialog[open]');
    if(side==='web') {
      await dialog.getByRole('checkbox').nth(0).check(); await dialog.getByRole('checkbox').nth(2).check(); await dialog.getByRole('checkbox').nth(1).check();
      await dialog.getByRole('button',{name:'下载选中内容',exact:true}).click();
    } else {
      await dialog.getByRole('checkbox').nth(1).check(); await dialog.getByRole('button',{name:'下载选中内容',exact:true}).click();
      await page.getByText('正在下载音频 40%',{exact:true}).waitFor();
    }
    await page.locator('dialog[open]').waitFor({state:'detached'});
    await page.getByRole('status').filter({hasText:side==='mobile'?'音频已下载':'节目已下载'}).waitFor();
    await openDownload(page);
    assert.equal(await page.locator('dialog[open]').getByRole('checkbox').nth(1).isChecked(),true);
    assert.equal(await page.locator('dialog[open]').getByRole('checkbox').nth(1).isDisabled(),true);
    await page.locator('dialog[open]').getByRole('button',{name:'取消',exact:true}).click();
    await page.goto(`${base}/dashboard/episodes?view=downloads`);
    await page.locator('.library-episode-main').first().waitFor();
    const rowText=await page.locator('.library-episode-row').first().innerText();
    assert.match(rowText,/Download description without HTML markup\./);
    assert.doesNotMatch(rowText,/<p|style=/);
    if(width===390)await page.screenshot({path:new URL(`${side}-downloads.png`,folder).pathname});
    for(const theme of ['light','dark']) {
      await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);
      const more=page.locator('.library-row-more').first();
      await more.click();
      const menu=page.getByRole('menu');
      await menu.waitFor(); await page.waitForTimeout(180);
      assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),['删除']);
      assert.equal(await page.getByRole('alertdialog').count(),0);
      const anchor=await more.boundingBox(), box=await menu.boundingBox();
      assert.equal(anchor.height,40);
      assert(box.x>=0 && box.x+box.width<=width);
      assert(Math.abs(box.y-anchor.y-anchor.height-12)<=1);
      if(width===390)await page.screenshot({path:new URL(`${side}-${theme}-download-row-menu.png`,folder).pathname});
      await menu.getByRole('menuitem',{name:'删除',exact:true}).click();
      const confirm=page.getByRole('alertdialog',{name:'删除节目',exact:true});
      await confirm.waitFor(); await page.waitForTimeout(180);
      const style=await confirm.evaluate(el=>({rect:el.getBoundingClientRect().toJSON(),heading:getComputedStyle(el.querySelector('h2')).textAlign,cancel:getComputedStyle(el.querySelector('[data-cancel]')).borderTopWidth}));
      assert.equal(style.heading,'center'); assert.equal(style.cancel,'1px');
      if(width<640)assert.equal(style.rect.width,width);
      if(width===390)await page.screenshot({path:new URL(`${side}-${theme}-download-confirm.png`,folder).pathname});
      await confirm.getByRole('button',{name:'取消',exact:true}).click();
      await confirm.waitFor({state:'hidden'});
      assert.equal(await page.locator('.library-episode-row').count(),1);
      report.push({width,side,theme,downloadMenu:box,confirmation:style});
    }
    await page.locator('.library-episode-main').first().click();
    await page.getByText('离线模式',{exact:true}).waitFor();
    await page.locator('.episode-page-frame').waitFor();
    await page.locator('.episode-topbar .episode-topbar-back').waitFor();
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.waitForTimeout(500);
    const offlineHero=await page.locator('.episode-hero').boundingBox();
    assert(offlineHero&&originalHero);
    for(const key of ['x','y','width'])assert(Math.abs(offlineHero[key]-originalHero[key])<=1,`Offline hero ${key}: ${offlineHero[key]} vs ${originalHero[key]} must use the existing episode shell`);
    assert.equal(await page.locator('a.podcast-byline').count(),0);
    assert.equal(await page.locator('.podcast-byline svg').count(),0);
    for(const theme of ['light','dark']){
      await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);
      const modeBox=await page.getByText('离线模式',{exact:true}).boundingBox();
      const playBox=await page.locator('.episode-actions .play-button').boundingBox();
      assert(Math.abs(modeBox.y+modeBox.height/2-playBox.y-playBox.height/2)<=1,'Offline Mode must stay in the action row');
      const info=page.getByText(/^离线模式使用已保存/);
      await info.waitFor();
      if(width<768){const panelBox=await info.locator('..').boundingBox();assert.equal(panelBox.x,16);assert.equal(panelBox.width,width-32);}
      assert((await info.boundingBox()).y>playBox.y+playBox.height);
      await page.getByRole('button',{name:'更多操作',exact:true}).click();
      const offlineMenu=page.getByRole('menu');
      await offlineMenu.waitFor();await page.waitForTimeout(180);
      assert.deepEqual(await offlineMenu.getByRole('menuitem').allTextContents(),['在线节目','删除']);
      assert.equal(await offlineMenu.getByRole('separator').count(),1);
      const anchor=await page.getByRole('button',{name:'更多操作',exact:true}).boundingBox(),menuBox=await offlineMenu.boundingBox();
      assert(Math.abs(anchor.x-menuBox.x)<=1,'Offline menu must align with More');
      assert(menuBox.x>=0&&menuBox.x+menuBox.width<=width);
      report.push({width,side,theme,modeBox,playBox,menuBox});
      if(width===390)await page.screenshot({path:new URL(`${side}-${theme}-offline-menu.png`,folder).pathname});
      await page.keyboard.press('Escape');await offlineMenu.waitFor({state:'hidden'});
      await page.waitForTimeout(180);
      if(width===390)await page.screenshot({path:new URL(`${side}-${theme}-offline-header.png`,folder).pathname});
    }
    if(side==='web') {
      // Playwright WebKit's synthetic offline mode also blocks local Blob media.
      // Deny HTTP(S) at page level (above fixture routes) while retaining local Blob decoding.
      const denyNetwork=route=>/^https?:/.test(route.request().url())?route.abort():route.fallback();
      if(engine==='webkit')await page.route('**/*',denyNetwork);
      else await context.setOffline(true);
      await page.locator('.episode-actions .play-button').click();
      await page.waitForFunction(()=>[...document.querySelectorAll('audio')].some(a=>a.currentSrc.startsWith('blob:')&&!a.paused&&a.readyState>=2&&a.duration>0));
      const decoded=await page.evaluate(()=>{const a=[...document.querySelectorAll('audio')].find(a=>a.currentSrc.startsWith('blob:'));return {duration:a.duration,readyState:a.readyState,paused:a.paused};});
      assert(decoded.duration>3&&decoded.duration<4); report.push({width,side,decoded});
      if(engine==='webkit')await page.unroute('**/*',denyNetwork);
      else await context.setOffline(false);
    } else {
      await page.locator('.episode-actions .play-button').click();
      assert.equal(await page.evaluate(()=>window.episodeTest.calls.filter(c=>c.method==='playEpisode').at(-1).options.localOnly),true);
    }
    await page.getByRole('tab',{name:'逐字稿',exact:true}).click();
    await page.locator('[data-transcript-id]').first().waitFor();
    await page.getByRole('button',{name:'翻译',exact:true}).click();
    await page.getByText('已保存的翻译',{exact:true}).waitFor();
    assert.equal(await page.getByText(/翻译可能需要/).count(),0);
    await page.getByRole('button',{name:/English/}).click();
    await page.getByRole('button',{name:'关闭',exact:true}).click();
    await page.locator('[data-transcript-translation-id]').first().waitFor();
    if(width===390)await page.screenshot({path:new URL(`${side}-offline-detail.png`,folder).pathname});
    await page.getByRole('button',{name:'更多操作',exact:true}).click();
    await page.getByRole('menuitem',{name:'删除',exact:true}).click();
    if(side==='mobile')await page.getByRole('alertdialog').getByText('删除下载音频，文本和翻译仍保留。',{exact:true}).waitFor();
    await page.getByRole('alertdialog').getByRole('button',{name:'删除',exact:true}).click();
    await page.getByText('暂无下载',{exact:true}).waitFor();
    if(side==='mobile'){
      await page.goto(`${base}/dashboard/episodes/${id}?tab=transcript`);await page.locator('[data-transcript-id]').first().waitFor();
      await openDownload(page);
      assert.equal(await page.locator('dialog[open]').getByRole('checkbox').nth(0).isDisabled(),true);
      assert.equal(await page.locator('dialog[open]').getByRole('checkbox').nth(1).isEnabled(),true);
      assert.deepEqual(await page.evaluate(()=>window.episodeTest.calls.filter(c=>['start','translate','deleteTranscript','deleteContent','removeImportedAudio'].includes(c.method))),[]);
    }
    assert.deepEqual(errors,[]);
    await context.close();writeFileSync(new URL('report.json',folder),JSON.stringify(report,null,2));
  }
  console.log(JSON.stringify({folder:folder.pathname,checks:report.length}));
}catch(error){writeFileSync(new URL('failure.txt',folder),String(error.stack));if(currentPage&&!currentPage.isClosed()) {await currentPage.screenshot({path:new URL('failure.png',folder).pathname});writeFileSync(new URL('failure-body.txt',folder),await currentPage.locator('body').innerText());}throw error;}
finally{await currentContext?.close();await browser?.close();server.stop();for(const profile of profiles)rmSync(profile,{recursive:true,force:true});}
