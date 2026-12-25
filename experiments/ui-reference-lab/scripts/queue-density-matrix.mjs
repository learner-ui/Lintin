import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const base = process.env.UI_LAB_BASE_URL || 'http://127.0.0.1:3000';
if (!['127.0.0.1', 'localhost'].includes(new URL(base).hostname)) throw new Error('Local only');
const out = resolve('experiments/ui-reference-lab/artifacts', `${Date.now()}-queue-density`);
mkdirSync(out, {recursive:true});
const sources = await (await fetch(`${base}/api/episodes?limit=100`)).json();
assert.ok(sources.length >= 5);
const browser = await chromium.launch({channel:'chrome',headless:true});
const results=[];
try {
  for (const width of [320,390,639,640,768,1023,1024,1440]) {
    const context=await browser.newContext({viewport:{width,height:844},hasTouch:width<640,isMobile:width<640,deviceScaleFactor:1});
    const page=await context.newPage();
    const episodes=sources.slice(0,5).map((e,i)=>({...e,queued:true,play_position_seconds:[0,82,0,32,663][i],duration_seconds:i===0?8858:1090}));
    const errors=[]; let writes=0;
    page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(()=>localStorage.setItem('shengzhi-locale','en'));
    await page.route('**/api/**',async route=>{
      const req=route.request(),u=new URL(req.url());
      if(req.method()!=='GET'){writes++;return route.fulfill({json:{ok:true}});}
      if(u.pathname==='/api/episodes') return route.fulfill({json:u.searchParams.get('state')==='history'?episodes.slice(0,1):episodes});
      if(/\/audio$/.test(u.pathname)) return route.abort(); // Never play or fabricate media in a layout test.
      return route.fulfill({json:[]});
    });
    try {
      await page.goto(`${base}/dashboard/episodes?view=updates`);
      const trigger=page.getByRole('button',{name:'Show queue',exact:true});
      await trigger.click();
      await page.locator('.queue-episode-copy').first().waitFor();
      await page.waitForTimeout(220);
      const read=()=>page.evaluate(()=>{
        const rect=e=>{const r=e.getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height};};
        const $=s=>document.querySelector(s);
        const title=$('.queue-episode-copy strong'),scroll=$('.queue-drawer-scroll');
        return {cover:rect($('.queue-episode-cover')),title:{font:getComputedStyle(title).fontSize,line:getComputedStyle(title).lineHeight,clamp:getComputedStyle(title).webkitLineClamp},time:$('.queue-episode-copy small').textContent,save:rect($('.queue-footer-save')),label:getComputedStyle($('.queue-footer-save span')).display,count:rect($('.queue-count')),close:rect($('.queue-footer-close')),icon:rect($('.queue-footer-icon svg')),footer:rect($('.queue-drawer-footer')),drawer:rect($('.queue-drawer')),scroll:{h:scroll.clientHeight,sh:scroll.scrollHeight,max:getComputedStyle(scroll).maxHeight},fill:getComputedStyle($('.queue-row-play svg')).fill,overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth};
      });
      const m=await read();
      assert.equal(m.cover.w,width<1024?44:48);assert.equal(m.cover.h,m.cover.w);
      assert.equal(m.title.font,width<1024?'12px':'14px');assert.equal(m.title.clamp,'2');
      assert.equal(m.time,'01:22/18:10');assert.notEqual(m.label,'none');assert.equal(m.save.h,32);
      assert.deepEqual([m.icon.w,m.icon.h],[16,16]);assert.equal(m.overflow,0);
      assert.ok(m.drawer.w<=Math.min(width,576));assert.ok(m.save.x+m.save.w<=m.close.x);
      assert.equal(m.footer.h,width<640?85:49);
      assert.equal(m.fill,'none');
      if(width<640)assert.ok(m.save.y>m.count.y+16);else assert.ok(Math.abs(m.save.y-m.count.y)<16);
      await page.screenshot({path:resolve(out,`${width}.png`)});
      await page.keyboard.press('Escape');await page.locator('.queue-drawer').waitFor({state:'detached'});
      await trigger.click();await page.getByRole('button',{name:'Close play queue',exact:true}).click();
      await page.locator('.queue-drawer').waitFor({state:'detached'});
      assert.equal(writes,0);assert.deepEqual(errors,[]);
      results.push({width,passed:true,metrics:m});
    }catch(e){results.push({width,passed:false,error:String(e)});}
    await context.close();
  }
}finally{await browser.close();}
writeFileSync(resolve(out,'report.json'),JSON.stringify(results,null,2));
console.log(JSON.stringify({out,passed:results.filter(r=>r.passed).length,total:results.length,failures:results.filter(r=>!r.passed)}));
if(results.some(r=>!r.passed))process.exitCode=1;
