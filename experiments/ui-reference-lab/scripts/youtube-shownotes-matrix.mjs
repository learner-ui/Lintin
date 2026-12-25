import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {chromium} from 'playwright';
const require=createRequire(new URL('../../../web/package.json',import.meta.url));
const ts=require('typescript');
const source=readFileSync(new URL('../../../web/app/dashboard/episodes/[id]/shownotes-timestamps.ts',import.meta.url),'utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const out=new URL('../artifacts/20260918-youtube-shownotes/',import.meta.url);
const browser=await chromium.launch({channel:'chrome',headless:true});const results=[];
try {
 const context=await browser.newContext();const page=await context.newPage();
 await page.goto('http://127.0.0.1:3000/dashboard/episodes/646?tab=shownotes');
 await page.locator('.shownotes-prose-plain').waitFor();
 const dom=await page.evaluate(code=>{
  const exports={};new Function('exports',code)(exports);
  const root=document.createElement('div');
  root.innerHTML='<p>[<strong>01:</strong><em>04</em>:13] first <strong>02:03</strong> second</p><p>05:</p><p>58 not joined</p><p>06:<br>59 not joined</p><p><a href="https://example.com/">07:00</a> <code>08:00</code> [00：<strong>15</strong>]</p>';
  const before=root.textContent;const cleanup=exports.enhanceShownotesTimestamps(root,9000);
  const cues=[...root.querySelectorAll('button')].map(b=>({text:b.textContent,seconds:b.dataset.shownotesSeconds,emphasis:b.querySelectorAll('strong,em').length}));
  const again=exports.enhanceShownotesTimestamps(root,9000);const count=root.querySelectorAll('button').length;again();cleanup();
  return {cues,count,textRestored:root.textContent===before,links:root.querySelectorAll('a').length,remaining:root.querySelectorAll('button').length,bold:root.querySelectorAll('strong').length};
 },js);
 assert.deepEqual(dom.cues.map(c=>Number(c.seconds)),[3853,123,15]);assert(dom.cues[0].emphasis>=1);assert.equal(dom.count,3);assert(dom.textRestored);assert.equal(dom.links,1);assert.equal(dom.remaining,0);assert(dom.bold>=2);results.push({inline:dom});await context.close();
 for(const width of [320,390,768,1024,1440]) {
  const context=await browser.newContext({viewport:{width,height:900},isMobile:width<768,hasTouch:width<768});const page=await context.newPage();
  for(const id of [646,655]) {
   const detail=await (await fetch(`http://127.0.0.1:3000/api/episodes/${id}`)).json();
   await page.goto(`http://127.0.0.1:3000/dashboard/episodes/${id}?tab=shownotes`);
   const prose=page.locator('.shownotes-prose-plain');await prose.waitFor();
   assert.equal(await prose.textContent(),detail.episode.description);
   const visual=await prose.evaluate(e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();const canvas=document.createElement('canvas');canvas.width=2;canvas.height=1;const c=canvas.getContext('2d');c.fillStyle=s.color;c.fillRect(0,0,1,1);c.fillStyle='oklch(0.373 0.034 259.733)';c.fillRect(1,0,1,1);return {color:s.color,colorPixels:[...c.getImageData(0,0,2,1).data],font:s.fontSize,line:s.lineHeight,white:s.whiteSpace,width:r.width,x:r.x}});
   assert.equal(visual.white,'pre-wrap');assert.equal(visual.font,'16px');assert.equal(visual.line,'28px');assert(visual.colorPixels.slice(0,4).every((v,i)=>Math.abs(v-visual.colorPixels[i+4])<=1),'rendered color matches reference despite CSS color-space serialization');
   if(id===646){assert(detail.episode.description.includes('\n\n\n'));assert(detail.episode.description.endsWith('https://twitter.com/RFA_Chinese'));assert.equal(detail.episode.description.length,876)}
   if(id===655)assert.equal(await page.locator('[data-shownotes-seconds="85"]').textContent(),'01：25');
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));
   await prose.scrollIntoViewIfNeeded();await page.screenshot({path:new URL(`local-${id}-${width}.png`,out).pathname});results.push({id,viewport:width,...visual,passed:true});
  }
  await context.close();console.log(width,'passed');
 }
 writeFileSync(new URL('matrix.json',out),JSON.stringify(results,null,2));
}finally{await browser.close()}
