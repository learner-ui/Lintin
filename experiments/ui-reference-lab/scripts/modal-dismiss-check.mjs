import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';
const folder = new URL('../artifacts/20261006-overlay-dismiss/', import.meta.url);
const env=Object.fromEntries(['PATH','HOME','TMPDIR','LANG'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
const report=[];
for(const engine of [chromium,webkit].filter(e=>!process.env.TEST_ENGINE||e.name()===process.env.TEST_ENGINE)) {
 const browser=await engine.launch({env,...(engine===chromium?{channel:'chrome'}:{})});
 try {
  for(const width of (process.env.TEST_WIDTH ? [Number(process.env.TEST_WIDTH)] : [320,390,768,1024,1440])) for(const reduced of (width===390?[false,true]:[false])) {
   const page=await browser.newPage({viewport:{width,height:900},isMobile:width<768,hasTouch:true,reducedMotion:reduced?'reduce':'no-preference'});
   const errors=[];page.on('pageerror',e=>errors.push(String(e)));
   await page.goto('http://127.0.0.1:5174/tests/fixtures/modal-dismiss.html');
   // Exercise a pointer drag, not desktop HTML link/image drag-and-drop. WebKit's
   // native DnD otherwise retains the mouse session across the next touch opener.
   await page.evaluate(()=>document.addEventListener('dragstart',event=>event.preventDefault()));
   await page.evaluate(()=>{window.modalEvents=[];for(const type of ['pointerdown','pointerup','click'])document.addEventListener(type,e=>{window.modalEvents.push({type,target:e.target.tagName,cls:e.target.className,x:e.clientX,y:e.clientY,button:e.button,primary:e.isPrimary});window.modalEvents=window.modalEvents.slice(-12);},true);});
   for(const mode of (process.env.TEST_MODE ? [process.env.TEST_MODE] : ['membership','actions','editor','time','settings','podcast','control','queue'])) {
    const open=async()=>{await page.getByRole('button',{name:`Open ${mode}`,exact:true}).tap();await page.locator('[role="dialog"],dialog[open]').first().waitFor();await page.evaluate(async()=>{await Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})));});};
    const visible=()=>page.locator('dialog[open], [role="dialog"]:not([aria-hidden="true"])').count();
    const zero=async()=>assert.equal(await page.evaluate(()=>window.modalTest.backgroundClicks),0,`${engine.name()} ${width} ${mode} click-through`);
    await open();
    if(mode==='membership') {
     const combo=page.getByRole('combobox');
     assert.equal(await combo.evaluate(n=>document.activeElement===n),false,'No initial forced combobox focus');
     assert.equal(await combo.evaluate(n=>getComputedStyle(n).outlineStyle),'none');
     await page.keyboard.press('Tab');assert.equal(await combo.evaluate(n=>document.activeElement===n),true);
     assert.notEqual(await combo.evaluate(n=>getComputedStyle(n).outlineStyle),'none','keyboard focus remains visible');
     await page.keyboard.press('ArrowDown');await page.getByRole('option').first().waitFor();await page.keyboard.press('Escape');
     await combo.tap();await page.getByRole('option',{name:'Orange',exact:true}).tap();
     assert.equal(await combo.evaluate(n=>getComputedStyle(n).outlineStyle),'none','touch selection has no keyboard ring');
    }
    if(width===390&&!reduced&&['membership','actions'].includes(mode)) await page.screenshot({path:new URL(`${engine.name()}-${mode}.png`,folder).pathname});
    // Holding longer than any exit animation must not dismiss until the actual click.
    await page.mouse.move(2,3);await page.mouse.down();await page.waitForTimeout(650);assert.ok(await visible(),`${mode} closed on press`);
    await page.mouse.up();
    try {await page.waitForFunction(()=>!document.querySelector('dialog[open], [role="dialog"]'),null,{timeout:3000});}
    catch(error){console.log(JSON.stringify({engine:engine.name(),width,mode,state:await page.evaluate(()=>({events:window.modalEvents,dialogs:[...document.querySelectorAll('dialog[open],[role="dialog"]')].map(n=>({tag:n.tagName,rect:n.getBoundingClientRect().toJSON(),classes:n.className})),hit:document.elementFromPoint(2,3)?.outerHTML.slice(0,300),bodyPointer:getComputedStyle(document.body).pointerEvents}))},null,2));throw error;}
    await page.waitForTimeout(60);await zero();assert.equal(await visible(),0,`${mode} not dismissed`);
    await open();await page.touchscreen.tap(2,3);await page.waitForFunction(()=>!document.querySelector('dialog[open], [role="dialog"]'));await page.waitForTimeout(60);await zero();assert.equal(await visible(),0,`${mode} touch dismissal`);
    if(mode!=='control') {
     await open();const dialog=page.locator('dialog[open], [role="dialog"]:not([aria-hidden="true"])').first();const box=await dialog.boundingBox();
     await page.mouse.move(box.x+box.width/2,box.y+Math.min(12,box.height/2));await page.mouse.down();await page.mouse.move(2,3);await page.mouse.up();await page.waitForTimeout(100);assert.ok(await visible(),`${mode} inner drag closed backdrop`);await zero();
     // Queue Escape belongs to the player host; this isolated surface closes via its own backdrop.
     if(mode==='queue') await page.touchscreen.tap(2,3); else await page.keyboard.press('Escape');
     await page.waitForFunction(()=>!document.querySelector('dialog[open], [role="dialog"]'));await page.waitForTimeout(60);
    }
    report.push({engine:engine.name(),width,reduced,mode,passed:true});
    writeFileSync(new URL('report.json',folder),JSON.stringify(report,null,2));
   }
   await page.waitForTimeout(3000);assert.deepEqual(errors,[]);await page.close();
  }
 } finally {await browser.close();}
}
console.log(`${report.length} modal cases passed`);
