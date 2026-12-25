import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
const root=fileURLToPath(new URL('../../../',import.meta.url)),out=resolve(root,'experiments/ui-reference-lab/artifacts/2026-09-27-p2-workspace-split');
const fixtures=resolve(root,'apps/mobile/tests/fixtures'),sourceDir=resolve(root,'web/app/dashboard/episodes/[id]');
const ts=createRequire(resolve(root,'apps/mobile/package.json'))('typescript');
// Fixture-only adapters replace platform hooks equally on both sides; no production Next shims.
for(const mode of ['before','after']) {
 let source=readFileSync(mode==='before'?resolve(out,'episode-workspace-side-panels.before.tsx'):resolve(sourceDir,'episode-workspace-side-panels.tsx'),'utf8');
 source=source.replace(/import Link from "next\/link";/,'import {Link} from "./episode-split-provider";')
   .replace(/import \{ usePlayer, type PlayerEpisode \} from "[^"]+";/,'import {usePlayer} from "./episode-split-provider";');
 source=source.replace(/from "(\.[^"]+)"/g,(_m,p)=>p==='./episode-split-provider'?`from "${p}"`:`from "${relative(fixtures,resolve(sourceDir,p))}"`);
 writeFileSync(resolve(fixtures,`generated-episode-panels-${mode}.jsx`),ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText);
}
writeFileSync(resolve(fixtures,'episode-split-provider.jsx'),`const noop=()=>{};const player={current:null,settingsOpen:false,registerWorkspaceTranscriptHandler:()=>noop,openQueue:noop,openSettings:noop,playEpisode:noop};export const usePlayer=()=>player;export const Link=({href,...props})=><a href={href} {...props}/>;`);
writeFileSync(resolve(fixtures,'episode-panels.html'),`<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"/><title>Shared workspace panels</title></head><body><div id="root"></div><script type="module" src="./episode-panels.jsx"></script></body></html>`);
writeFileSync(resolve(fixtures,'episode-panels.jsx'),`import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import * as before from './generated-episode-panels-before';import * as after from './generated-episode-panels-after';
import {EpisodeWorkspaceFrame} from '../../../../web/app/dashboard/episodes/[id]/episode-workspace-frame';
import {LanguageProvider} from '../../../../web/components/LanguageProvider';
import '../../src/navigation/web-shell-styles';import '../../../../web/app/episode-transcript.css';
const query=new URLSearchParams(location.search),panels=query.get('variant')==='before'?before:after;
const sentences=Array.from({length:30},(_,id)=>({id,start_seconds:id*2,end_seconds:id*2+2,text:'原逐字稿分栏与滚动表面 '+id,speaker:'A',kind:'sentence',source:'transcript_raw'}));
const detail={title:'原播放中心',episode:{id:1,title:'原播放中心',podcast_title:'测试播客',duration_seconds:120},media:{kind:'audio'}};
function Fixture(){const [mode,setMode]=useState(query.get('panel')),[reversed,setReversed]=useState(false);window.reversePane=()=>setReversed(v=>!v);return <LanguageProvider><EpisodeWorkspaceFrame mode={mode} reversed={reversed} ready><div className="episode-workspace"><header className="episode-hero"><h1>原单集工作区</h1></header><section className="workspace-content"><p>现有正文表面。</p></section></div>{mode==='transcript'?<panels.WorkspaceTranscriptPanel sentences={sentences} activeTime={0} playing={false} episodeTitle="原播放中心" podcastTitle="测试播客" seek={()=>{}} createClip={async()=>{}} onMessage={()=>{}} followPlayback={false} onFollowPlaybackChange={()=>{}} onLocateConsumed={()=>{}} close={()=>setMode('content')} swap={window.reversePane}/>:mode==='player'?<panels.WorkspacePlayerPanel detail={detail} activeTime={30} openTranscript={()=>setMode('transcript')} swap={window.reversePane}/>:null}</EpisodeWorkspaceFrame></LanguageProvider>;}
createRoot(document.getElementById('root')).render(<Fixture/>);`);
const browser=await chromium.launch({channel:'chrome',headless:true}),reports=[];
try {for(const width of [320,390,768,1024,1440]) {
 const cases={};
 for(const panel of ['transcript','player']) {
  const variants={};
  for(const variant of ['before','after']) {
   const context=await browser.newContext({viewport:{width,height:900},isMobile:width<768,hasTouch:width<=768});context.setDefaultTimeout(20000);
   const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(String(e)));
   await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
   await page.goto(`http://127.0.0.1:5174/tests/fixtures/episode-panels.html?variant=${variant}&panel=${panel}`);
   await page.locator('.workspace-side-panel').waitFor({state:'attached'});await page.evaluate(()=>document.fonts.ready);
   const states=[];
   for(const swapped of [false,true]) {
    if(swapped) await page.evaluate(()=>window.reversePane());
    await page.evaluate(async()=>{await new Promise(requestAnimationFrame);await Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})));});
    states.push(await page.evaluate(()=>[...document.querySelectorAll('.workspace-side-panel,.workspace-side-panel *')].map(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return {tag:e.tagName,cls:e.getAttribute('class'),text:e.childElementCount?null:e.textContent,x:r.x,y:r.y,w:r.width,h:r.height,font:s.font,color:s.color,background:s.backgroundColor,padding:s.padding,border:s.border,transform:s.transform,transition:s.transition,animation:s.animation,overflow:s.overflow};})));
   }
   assert.deepEqual(errors,[]);variants[variant]=states;await page.screenshot({path:resolve(out,`${width}-${panel}-${variant}.png`)});await context.close();
  }
  assert.deepEqual(variants.after,variants.before,`${width}/${panel}`);cases[panel]={states:variants.before.length,nodes:variants.before[0].length,maxDelta:0};
 }
 reports.push({width,cases});writeFileSync(resolve(out,'surface-report.json'),JSON.stringify(reports,null,2));console.log(`PASS ${width}`);
}}finally{await browser.close();}
console.log('PASS original panel surfaces: two modes/two orders/five widths');
