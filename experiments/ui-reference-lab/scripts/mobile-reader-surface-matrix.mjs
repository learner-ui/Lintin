import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
const root=fileURLToPath(new URL('../../../',import.meta.url));
const out=resolve(root,'experiments/ui-reference-lab/artifacts/2026-09-27-p2-reader');
const sourceDir=resolve(root,'web/app/dashboard/episodes/[id]'),fixtureDir=resolve(root,'apps/mobile/tests/fixtures');
const ts=createRequire(resolve(root,'apps/mobile/package.json'))('typescript');
let source=readFileSync(resolve(out,'transcript-reader.before.tsx'),'utf8');
source=source.replace(/from "(\.[^"]+)"/g,(_match,path)=>`from "${relative(fixtureDir,resolve(sourceDir,path))}"`);
// Formatting is the same pure function re-exported by Web API; keep this fixture independent of HTTP modules.
source=source.replace('from "../../../../web/lib/api"','from "../../../../packages/podcast-domain/src/time-label"');
writeFileSync(resolve(fixtureDir,'generated-reader-before.jsx'),ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText);
const browser=await chromium.launch({channel:'chrome',headless:true}),results=[];
try {for(const width of [320,390,768,1024,1440]) {
 const context=await browser.newContext({viewport:{width,height:900},isMobile:width<768,hasTouch:width<=768});
 const page=await context.newPage(); const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 await page.emulateMedia({reducedMotion:'reduce'});
 const cases={};
 for(const state of ['default','search','more','highlight']) {
  const samples=[];
  for(const mode of ['before','after']) {
   await page.goto(`http://127.0.0.1:5174/tests/fixtures/reader-surface.html?mode=${mode}`);
   await page.locator('#transcript-sentence-24').waitFor();await page.evaluate(()=>document.fonts.ready);
   if(state==='search'){await page.getByRole('button',{name:'搜索逐字稿',exact:true}).click();await page.getByRole('textbox',{name:'搜索内容'}).fill('第24段');await page.getByRole('button',{name:'开始搜索'}).click();}
   if(state==='more') await page.getByRole('button',{name:'更多逐字稿操作',exact:true}).click();
   if(state==='highlight'){await page.locator('#transcript-sentence-0').click();await page.locator('.transcript-sentence-actions').getByRole('button',{name:'分享',exact:true}).click();await page.getByRole('dialog').waitFor();}
   // Selection clearing starts the original finite color transition even with reduced motion.
   // Compare its settled state, not two different moments in the same unchanged transition.
   await page.evaluate(async()=>{await new Promise(requestAnimationFrame);await Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})));});
   const nodes=await page.evaluate(()=>[...document.querySelectorAll('.sentence-transcript, .sentence-transcript *, .transcript-search-panel, .transcript-search-panel *, .transcript-highlight-dialog, .transcript-highlight-dialog *')].map(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return {tag:e.tagName,cls:e.getAttribute('class'),text:e.childElementCount?null:e.textContent,x:r.x,y:r.y,w:r.width,h:r.height,font:s.font,color:s.color,background:s.backgroundColor,padding:s.padding,border:s.border,transform:s.transform,animation:s.animationName};}));
   samples.push(nodes);
  }
  assert.deepEqual(samples[1],samples[0],`${width}/${state}`);cases[state]={nodes:samples[0].length,maxDelta:0};
 }
 assert.deepEqual(errors,[]);await page.screenshot({path:resolve(out,`${width}-highlight.png`)});results.push({width,cases});
 writeFileSync(resolve(out,'surface-report.json'),JSON.stringify(results,null,2));await context.close();console.log(`PASS ${width}`);
}}finally{await browser.close();}
console.log('PASS Reader before/after DOM, geometry and computed styles across five widths/four states');
