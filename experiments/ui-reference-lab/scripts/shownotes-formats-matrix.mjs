import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {chromium} from 'playwright';
const out=new URL('../artifacts/20260918-shownotes-formats/',import.meta.url);mkdirSync(out,{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true});const results=[];
try {
 for(const width of [320,390,768,1024,1440]) {
  const context=await browser.newContext({viewport:{width,height:900},isMobile:width<768,hasTouch:width<768});
  const page=await context.newPage();
  for(const id of [4413,655,130,4644]) {
   await page.goto(`http://127.0.0.1:3000/dashboard/episodes/${id}?tab=shownotes`);
   await page.locator('.shownotes-prose').waitFor();
   if(id!==4644)await page.locator('.shownotes-timestamp').first().waitFor();
   const data=await page.locator('.shownotes-prose').evaluate(e=>({cues:[...e.querySelectorAll('.shownotes-timestamp')].map(b=>({label:b.textContent,seconds:Number(b.dataset.shownotesSeconds)})),links:[...e.querySelectorAll('a[href]')].filter(a=>/^\d+:\d+$/.test(a.textContent)).map(a=>({text:a.textContent,href:a.getAttribute('href'),target:a.target})),nested:e.querySelectorAll('a button,button button').length}));
   assert.equal(data.nested,0);
   if(id===4413){assert.equal(data.cues.length,11);assert.equal(data.cues.find(x=>x.label==='01:04:13').seconds,3853)}
   if(id===655)assert.equal(data.cues.find(x=>x.label==='01：25').seconds,85);
   if(id===130)assert(data.cues.some(x=>x.label==='00:15'&&x.seconds===15));
   if(id===4644){assert.equal(data.links.length,2);assert(data.links.every(x=>x.href.includes('youtube.com/watch?v=auZrugeQ5Qc')&&x.target==='_blank'));assert(!data.cues.some(x=>['19:00','17:00'].includes(x.label)))}
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1));
   results.push({width,id,...data,passed:true});
  }
  await context.close();console.log(width,'passed');
 }
 writeFileSync(new URL('matrix.json',out),JSON.stringify(results,null,2));
}finally{await browser.close()}
