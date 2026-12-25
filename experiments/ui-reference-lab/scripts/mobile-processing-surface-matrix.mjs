import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';

const root=new URL('../../../',import.meta.url),out=new URL('../artifacts/2026-09-27-p2-processing-surface/',import.meta.url);
mkdirSync(out,{recursive:true});
const require=createRequire(new URL('apps/mobile/package.json',root)),ts=require('typescript');
for(const mode of ['before','after']) {
  const source=readFileSync(mode==='before'?new URL('episode-unprocessed-state.before.tsx',out):new URL('web/app/dashboard/episodes/[id]/episode-unprocessed-state.tsx',root),'utf8');
  const prefix=['import {AppIcon} from "../../../../web/components/AppIcon";',
    'import {ProcessingOrbit} from "../../../../web/components/ProcessingOrbit";',
    'import {EpisodeShownotes} from "../../../../web/app/dashboard/episodes/[id]/episode-shownotes";',
    'import {presentProcessingError} from "../../../../web/app/dashboard/episodes/[id]/episode-processing-errors";',
    'import {EpisodeProcessingSurface} from "../../../../web/app/dashboard/episodes/[id]/episode-processing-surface";'].join('\n');
  const code=prefix+'\n'+source.slice(source.indexOf('type Props ='),source.indexOf('export function TranscriptGeneration'));
  writeFileSync(new URL(`apps/mobile/tests/fixtures/generated-processing-${mode}.jsx`,root),'// Generated isolated fixture from original/current Web source; never imported by production.\n'+ts.transpileModule(code,{compilerOptions:{module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText);
}
const browser=await chromium.launch({channel:'chrome',headless:true}),results=[];
try {
  for(const width of [320,390,768,1024,1440]) {
    const context=await browser.newContext({viewport:{width,height:900},isMobile:width<768,hasTouch:width<=768});
    const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(String(e)));
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
    const states={};
    const open=async(mode,state)=>{await page.goto(`http://127.0.0.1:5174/tests/fixtures/processing-surface.html?mode=${mode}&state=${state}`);await page.locator('.episode-unprocessed-cta').waitFor();await page.evaluate(()=>document.fonts.ready);};
    const measure=()=>page.evaluate(()=>[...document.querySelectorAll('.episode-unprocessed-cta, .episode-unprocessed-cta *')].map(e=>{
      const r=e.getBoundingClientRect(),s=getComputedStyle(e);return {tag:e.tagName,class:e.getAttribute('class'),text:e.childElementCount?null:e.textContent,
        x:r.x,y:r.y,width:r.width,height:r.height,font:s.font,color:s.color,background:s.backgroundColor,border:s.border,padding:s.padding,gap:s.gap,
        display:s.display,radius:s.borderRadius,animation:s.animationName,animationDuration:s.animationDuration,transition:s.transitionDuration};}));
    for(const state of ['empty','transcript','pending','starting','running','exact','failed','completing']) {
      await open('before',state);const before=await measure();await open('after',state);const after=await measure();
      assert.deepEqual(after,before,`${width}/${state}`);states[state]={nodes:after.length,maxDelta:0};
      if(['empty','transcript','failed'].includes(state)) {await page.locator('.episode-unprocessed-cta > button').click();assert.equal(await page.evaluate(state=>state==='failed'?window.processingRetries:window.processingClicks,state),1);}
    }
    const native={};
    for(const state of ['empty','pending','submitting','remote','remoteError','failed','unknown','cancelled','completed']) {
      await open('native',state);const active=['pending','submitting','remote','remoteError'].includes(state);
      assert.equal(await page.locator('[role=progressbar]').count(),0,'Native must not invent percentage');
      assert.equal(await page.locator('.episode-ai-loading').count(),active?1:0);
      native[state]=await page.locator('.episode-unprocessed-cta').innerText();
      assert.doesNotMatch(native[state],/\d+%|AI 处理已完成/);
      const geometry=await page.evaluate(()=>({client:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,visual:visualViewport.width}));
      assert.ok(geometry.scroll<=geometry.client+1);assert.ok(Math.abs(geometry.visual-width)<1);
    }
    assert.match(native.unknown,/不会自动再次提交.*重复计费/);assert.match(native.completed,/逐字稿已经完成.*AI 处理/s);assert.doesNotMatch(native.completed,/尚未接入/);
    await open('native','remote');
    await page.emulateMedia({reducedMotion:'no-preference'});
    const motion=await page.locator('.episode-ai-loading').evaluate(async e=>{const a=getComputedStyle(e).transform;await new Promise(r=>setTimeout(r,100));return [a,getComputedStyle(e).transform,getComputedStyle(e).animationDuration];});
    assert.notEqual(motion[0],motion[1]);assert.equal(motion[2],'1s');
    await page.emulateMedia({reducedMotion:'reduce'});assert.equal(await page.locator('.episode-ai-loading').evaluate(e=>getComputedStyle(e).animationName),'none');
    await page.screenshot({path:new URL(`${width}-native-remote.png`,out).pathname});
    assert.deepEqual(errors,[]);results.push({width,states,native,motion});
    writeFileSync(new URL('report.json',out),JSON.stringify(results,null,2));console.log(`PASS ${width}`);await context.close();
  }
} finally {const timer=setTimeout(()=>{console.error('Browser shutdown timeout');process.exit(1);},15000);await browser.close();clearTimeout(timer);}
console.log('PASS processing surfaces: 5 widths, 8 Web states, 9 Native states, real/reduced motion');
