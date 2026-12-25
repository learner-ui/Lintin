import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {chromium} from 'playwright';
const fixtures=new URL('../../../apps/mobile/tests/fixtures/',import.meta.url);
const evidence=new URL('../artifacts/2026-09-27-p4-content-management/',import.meta.url);
const original=readFileSync(new URL('settings-info-dialog.before.tsx',evidence),'utf8').replaceAll('../../../components/','../../../../web/components/');
writeFileSync(new URL('generated-content-dialog-before.tsx',fixtures),original);
function measure(selector){return [...document.querySelectorAll(selector)].flatMap(root=>[root,...root.querySelectorAll('*')]).map(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return {tag:e.tagName,text:e.children.length?null:e.textContent,class:e.getAttribute('class'),x:r.x,y:r.y,width:r.width,height:r.height,font:s.font,padding:s.padding,gap:s.gap,border:s.border,color:s.color,background:s.backgroundColor,radius:s.borderRadius,animation:s.animation,transform:s.transform,boxSizing:s.boxSizing};});}
const browser=await chromium.launch({channel:'chrome',headless:true}),results=[];
try{
  for(const width of [320,390,768,1024,1440]){
    const context=await browser.newContext({viewport:{width,height:900},isMobile:width<768,hasTouch:width<=768});
    const snapshots=[];
    for(const mode of ['before','after']){
      const page=await context.newPage();
      await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
      await page.goto('http://127.0.0.1:5174/tests/fixtures/content-surfaces.html?mode='+mode);
      await page.evaluate(()=>document.fonts.ready);
      const row=await page.evaluate(measure,'.settings-control-row');
      // Programmatic click below records the first animation frame; focus the
      // trigger first, matching the actual keyboard/pointer entry being tested.
      await page.locator('#trigger').focus();
      const frames=await page.evaluate(async()=>{document.querySelector('#trigger').click();const out=[],start=performance.now();while(performance.now()-start<450){await new Promise(requestAnimationFrame);const e=document.querySelector('.settings-info-dialog');if(e){const s=getComputedStyle(e);out.push({ms:performance.now()-start,opacity:Number(s.opacity),transform:s.transform});}}return out;});
      const dialog=await page.evaluate(measure,'.settings-info-dialog');
      assert.ok(frames.length>1);assert.ok(frames[0].opacity<1);assert.equal(frames.at(-1).opacity,1);
      await page.screenshot({path:new URL(width+'-'+mode+'.png',evidence).pathname});
      await page.keyboard.press('Escape');
      await page.locator('.settings-info-dialog').waitFor({state:'detached'});
      assert.equal(await page.locator('#trigger').evaluate(e=>e===document.activeElement),true);
      await page.emulateMedia({reducedMotion:'reduce'});await page.locator('#trigger').click();
      assert.equal(await page.locator('.settings-info-dialog').evaluate(e=>getComputedStyle(e).animationDuration),'1e-05s');
      snapshots.push({row,dialog,frames});await page.close();
    }
    assert.deepEqual(snapshots[1].row,snapshots[0].row);assert.deepEqual(snapshots[1].dialog,snapshots[0].dialog);
    results.push({width,passed:true,nodes:snapshots[1].row.length+snapshots[1].dialog.length,snapshots});
    writeFileSync(new URL('surface-report.json',evidence),JSON.stringify(results,null,2));
    console.log('PASS',width);await context.close();
  }
}finally{await browser.close();}
