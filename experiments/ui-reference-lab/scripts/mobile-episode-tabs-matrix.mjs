import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
const root=fileURLToPath(new URL('../../../',import.meta.url)),out=resolve(root,'experiments/ui-reference-lab/artifacts/2026-09-27-p2-episode-tabs');
const fixtures=resolve(root,'apps/mobile/tests/fixtures'),sourceDir=resolve(root,'web/app/dashboard/episodes/[id]');
const ts=createRequire(resolve(root,'apps/mobile/package.json'))('typescript');
const original=readFileSync(resolve(out,'episode-workspace-content.before.tsx'),'utf8');
let source=`import {AppIcon} from "../../../../components/AppIcon";\nimport {useLanguage} from "../../../../components/LanguageProvider";\n${original.slice(original.indexOf('export function EpisodeWorkspaceNavigation'))}`;
source=source.replace(/from "(\.[^"]+)"/g,(_m,p)=>`from "${relative(fixtures,resolve(sourceDir,p))}"`);
writeFileSync(resolve(fixtures,'generated-episode-tabs-before.jsx'),ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText);
const browser=await chromium.launch({channel:'chrome',headless:true}),reports=[];
try {for(const width of [320,390,768,1024,1440]) {
 const variants={};
 for(const mode of ['before','after']) {
  const context=await browser.newContext({viewport:{width,height:900},isMobile:width<768,hasTouch:width<=768});const page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
  await page.goto(`http://127.0.0.1:5174/tests/fixtures/episode-tabs.html?mode=${mode}`);
  await page.getByRole('tab',{name:'摘要',exact:true}).waitFor();await page.evaluate(()=>document.fonts.ready);
  const states=[];
  for(const tab of ['摘要','思维导图','逐字稿','片段','关键词','高亮','节目说明']) {
   await page.getByRole('tab',{name:tab,exact:true}).click();
   await page.evaluate(async()=>{await new Promise(requestAnimationFrame);await Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{})));});
   states.push(await page.evaluate(()=>[...document.querySelectorAll('.episode-sticky-nav,.episode-sticky-nav *')].map(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return {tag:e.tagName,cls:e.getAttribute('class'),label:e.getAttribute('aria-label'),selected:e.getAttribute('aria-selected'),text:e.childElementCount?null:e.textContent,x:r.x,y:r.y,w:r.width,h:r.height,font:s.font,color:s.color,background:s.backgroundColor,padding:s.padding,border:s.border,transform:s.transform,transition:s.transition,animation:s.animation};})));
  }
  assert.equal(await page.getByRole('tab').count(),7);assert.deepEqual(errors,[]);variants[mode]=states;
  await page.screenshot({path:resolve(out,`${width}-${mode}.png`)});await context.close();
 }
 assert.deepEqual(variants.after,variants.before,`${width}: original tab DOM/geometry/styles preserved`);
 reports.push({width,variants});writeFileSync(resolve(out,'surface-report.json'),JSON.stringify(reports,null,2));console.log(`PASS ${width}`);
}}finally{await browser.close();}
console.log('PASS original episode tabs: seven states at five widths');
