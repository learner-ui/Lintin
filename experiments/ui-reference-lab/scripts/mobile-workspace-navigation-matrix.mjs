import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
const root=fileURLToPath(new URL('../../../',import.meta.url));
const baseline=resolve(root,'experiments/ui-reference-lab/artifacts/2026-09-27-p2-workspace-navigation');
const out=resolve(root,'experiments/ui-reference-lab/artifacts/'+new Date().toISOString().replaceAll(':','-')+'-workspace-navigation');
mkdirSync(out,{recursive:true});
const fixtures=resolve(root,'apps/mobile/tests/fixtures'),sourceDir=resolve(root,'web/app/dashboard/episodes/[id]');
const ts=createRequire(resolve(root,'apps/mobile/package.json'))('typescript');
let source=readFileSync(resolve(baseline,'use-workspace-navigation.before.ts'),'utf8');
source=source.replace(/from "(\.[^"]+)"/g,(_m,p)=>`from "${relative(fixtures,resolve(sourceDir,p))}"`).replace('from "next/navigation"','from "./workspace-navigation-route"');
writeFileSync(resolve(fixtures,'generated-workspace-navigation-before.jsx'),ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText);
const browser=await chromium.launch({channel:'chrome',headless:true}),reports=[];
try {for(const width of [320,390,768,1024,1440]) {
 const variants={};
 for(const mode of ['before','after','native']) {
  const context=await browser.newContext({viewport:{width,height:900},isMobile:width<768,hasTouch:width<=768});const page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
  const query='tab=transcript&locate=42&t=12&from=player';
  await page.goto(`http://127.0.0.1:5174/tests/fixtures/workspace-navigation.html?fixture=${mode}${mode==='native'?'#/dashboard/episodes/1?':'&'}${query}`);
  await page.waitForFunction(()=>window.navTest?.transcriptLocateTarget?.seconds===42);
  const capture=()=>page.evaluate(()=>{const nav=window.navTest,url=location.hash?new URL(location.hash.slice(1),location.href):new URL(location.href);url.searchParams.delete('fixture');url.searchParams.sort();return {state:JSON.parse(document.querySelector('output').textContent),query:url.search,writes:window.navWrites.map(w=>{const u=new URL(w.href,location.href);u.searchParams.delete('fixture');u.searchParams.sort();return {query:u.search,options:w.options};}),scroll:window.navScroll,tabs:window.navTabs};});
  const states=[await capture()];
  for(const [method,arg] of [['consumeTranscriptLocate',99],['consumeTranscriptLocate',1],['selectWorkspaceTab','clips'],['selectWorkspaceTab','shownotes'],['selectWorkspaceMode','transcript'],['selectWorkspaceTab','transcript'],['closeSplitWorkspace',null],['togglePanesReversed',null],['requestTranscriptLocate',84],['consumeTranscriptLocate',1]]) {
   await page.evaluate(([method,arg])=>window.navTest[method](arg),[method,arg]);await page.waitForTimeout(80);states.push(await capture());
  }
  assert.equal(states[0].state.time,12);assert.equal(states[1].state.locate.seconds,42);assert.equal(states[2].state.locate,null);
  assert.equal(states.at(-1).state.locate.seconds,84);assert.ok(states[3].query.includes('t=12'));assert.ok(!states[4].query.includes('from=')&&!states[4].query.includes('t='));
  assert.ok(states.at(-1).writes.every(w=>w.options.scroll===false));
  if(mode==='native') assert.ok(await page.evaluate(()=>window.navWrites.every(w=>w.href.startsWith('/dashboard/episodes/1'))));
  variants[mode]=states;
  if(mode!=='before') {
   await page.evaluate(()=>{window.navTest.consumeTranscriptLocate(window.navTest.transcriptLocateTarget.requestId);window.repeatLocate();});
   await page.waitForFunction(()=>window.navTest.transcriptLocateTarget?.seconds===42);
   assert.ok((await capture()).state.locate.requestId>2);
  }
  assert.deepEqual(errors,[]);await context.close();
 }
 assert.deepEqual(variants.after,variants.before,`${width}: Web behavior preserved`);
 assert.deepEqual(variants.native,variants.before,`${width}: Hash route behavior preserved`);
 reports.push({width,variants});writeFileSync(resolve(out,'report.json'),JSON.stringify(reports,null,2));console.log(`PASS ${width}`);
}}finally{await browser.close();}
console.log('PASS shared workspace state: Web before/after + Hash routes, tabs/layout/locate/scroll intent');
