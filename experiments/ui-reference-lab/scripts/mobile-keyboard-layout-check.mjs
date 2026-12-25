import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {discoveryNativeFixture} from './mobile-discovery-fixture.mjs';
import {contextOptions} from './mobile-parity-helpers.mjs';
const out=new URL('../artifacts/2026-09-29-ai-pipeline/',import.meta.url);mkdirSync(out,{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true}),results=[];
try{for(const width of [320,390,768]){
 const context=await browser.newContext(contextOptions(width)),page=await context.newPage();
 await context.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 await discoveryNativeFixture(page);
 await page.goto('http://127.0.0.1:5174/#/dashboard/new');
 await page.locator('.add-content-input-row input').waitFor();
 await page.evaluate(()=>{document.documentElement.style.setProperty('--app-safe-top','62px');document.documentElement.style.setProperty('--app-safe-bottom','34px');});
 await page.waitForTimeout(300);
 const rect=()=>page.locator('.add-content-input-row input').evaluate(e=>({y:e.getBoundingClientRect().y,height:e.getBoundingClientRect().height}));
 const before=await rect();const height=page.viewportSize().height;
 await page.evaluate(()=>{document.documentElement.style.setProperty('--native-layout-height',`${innerHeight}px`);document.documentElement.dataset.nativeKeyboard='open';});
 await page.setViewportSize({width,height:height-300});
 await page.locator('.add-content-input-row input').focus();await page.waitForTimeout(300);
 const after=await rect();assert.ok(Math.abs(before.y-after.y)<1,JSON.stringify({width,before,after}));assert.equal(before.height,after.height);
 await page.setViewportSize({width,height});await page.evaluate(()=>delete document.documentElement.dataset.nativeKeyboard);
 const restored=await rect();assert.ok(Math.abs(restored.y-before.y)<1);
 results.push({width,before,after,restored});console.log('PASS',width);await context.close();
}}finally{await browser.close();writeFileSync(new URL('keyboard-report.json',out),JSON.stringify(results,null,2));}
