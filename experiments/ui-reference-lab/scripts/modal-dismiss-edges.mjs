import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';
const results = [];
const env = Object.fromEntries(['PATH','HOME','TMPDIR','LANG'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
for (const engine of [chromium, webkit]) {
 const browser = await engine.launch({env,...(engine===chromium?{channel:'chrome'}:{})});
 try {
  const page = await browser.newPage({viewport:{width:390,height:900},isMobile:true,hasTouch:true});
  for (const mode of ['membership','actions','editor','time','settings','podcast','control','queue']) {
   await page.goto('http://127.0.0.1:5174/tests/fixtures/modal-dismiss.html');
   await page.getByRole('button',{name:`Open ${mode}`,exact:true}).tap();
   const dialog = page.locator('dialog[open],[role="dialog"]').first();
   await dialog.waitFor();
   await page.evaluate(async()=>Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))));
   if (await dialog.evaluate(n=>n.tagName==='DIALOG')) {
    const b=await dialog.boundingBox();
    await page.touchscreen.tap(b.x+2,b.y+2);
    assert.ok(await dialog.count(), `${mode} native padding is not backdrop`);
   }
   // A cancelled gesture cannot authorize a later synthetic compatibility click.
   await page.evaluate(()=>{
    const target=document.elementFromPoint(2,3);
    target.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,isPrimary:true,button:0,clientX:2,clientY:3}));
    target.dispatchEvent(new PointerEvent('pointercancel',{bubbles:true,clientX:2,clientY:3}));
    target.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,detail:1,clientX:2,clientY:3}));
   });
   assert.ok(await dialog.count(), `${mode} pointercancel resets backdrop`);
   await page.mouse.click(2,3);
   // If exit animation is still mounted, another complete tap must be swallowed.
   const exiting=await page.locator('dialog[open],[role="dialog"]').count();
   if(exiting) await page.touchscreen.tap(2,3);
   await page.waitForFunction(()=>!document.querySelector('dialog[open],[role="dialog"]'));
   await page.waitForTimeout(100);
   assert.equal(await page.evaluate(()=>window.modalTest.backgroundClicks),0,`${mode} exit tap leaked`);
   await page.touchscreen.tap(2,3);
   assert.equal(await page.evaluate(()=>window.modalTest.backgroundClicks),1,`${mode} intentional next tap blocked`);
   results.push({engine:engine.name(),mode,padding:true,cancel:true,exitTap:!!exiting,nextTap:true});
  }
  await page.close();
 } finally { await browser.close(); }
}
writeFileSync(new URL('../artifacts/20261006-overlay-dismiss/edges.json',import.meta.url),JSON.stringify(results,null,2));
console.log(`${results.length} edge cases passed`);
