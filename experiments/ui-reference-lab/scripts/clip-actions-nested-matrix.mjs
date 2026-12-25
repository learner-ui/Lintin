import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {chromium} from 'playwright';
const base='http://127.0.0.1:3000';
const directory=new URL(`../artifacts/${new Date().toISOString().replaceAll(':','-')}-clip-actions-nested/`,import.meta.url);mkdirSync(directory,{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true});const report=[];
try { for(const width of [320,390,768,1024,1440]) {
 const context=await browser.newContext({viewport:{width,height:width===320?720:width===390?844:900},isMobile:width<768,hasTouch:width<1024});const page=await context.newPage();
 let lists=[],writes=[],assigned=0,fail=true;
 await page.route('**/api/**',async route=>{const url=new URL(route.request().url()),method=route.request().method();
 if(url.pathname==='/api/clips')return route.fulfill({json:[{id:'test-clip',episode_id:1,title:'片段标题',episode_title:'来源节目标题',podcast_title:'测试',start_seconds:10,end_seconds:20,created_at:'2026-09-25T00:00:00Z',excerpt:'片段正文'}]});
 if(url.pathname==='/api/clips/test-clip') return route.fulfill({json:{id:'test-clip',episode_id:1,podcast_id:1,title:'片段标题',episode_title:'来源节目标题',podcast_title:'测试',start_seconds:10,end_seconds:20,created_at:'2026-09-25T00:00:00Z',sentences:[],summary:null}});
 if(url.pathname==='/api/lists') {if(method==='GET')return route.fulfill({json:lists}); const draft=route.request().postDataJSON();writes.push(draft);if(fail)return route.fulfill({status:409,json:{detail:'名称冲突'}});const item={...draft,id:42};lists.push(item);return route.fulfill({json:item});}
 if(url.pathname==='/api/lists/42/clips/test-clip'){assigned++;return route.fulfill({json:{ok:true}});}
 if(method!=='GET')return route.abort();return route.continue();});
 try {
 await page.goto(`${base}/dashboard/clips`);await page.locator('.episode-clip-more').click();await page.getByRole('dialog',{name:'片段操作'}).getByRole('button',{name:'加入列表',exact:true}).click();
 const parent=page.locator('dialog.episode-list-dialog');await parent.waitFor();await parent.evaluate(async e=>Promise.all(e.getAnimations().map(a=>a.finished)));const rect=await parent.boundingBox();assert.equal(rect.width,width<=600?width:512);assert.ok(rect.x>=0);const triggerRect=await parent.getByRole('combobox').boundingBox();assert.equal(triggerRect.width,rect.width-50);
 assert.equal(await parent.locator('strong').textContent(),'片段标题');
 await parent.getByRole('combobox').click();await page.getByRole('listbox').waitFor();await page.keyboard.press('Escape');await page.getByRole('listbox').waitFor({state:'hidden'});assert.equal(await parent.isVisible(),true);
 await parent.getByRole('button',{name:'新建列表'}).click();const editor=page.locator('dialog.library-list-dialog');await editor.waitFor();await editor.locator('input').fill('新片段列表');
 assert.equal(await editor.locator('.library-list-type-buttons button:disabled').count(),0);
 await editor.getByRole('button',{name:'列表图标'}).click();const icons=page.getByRole('dialog',{name:'选择图标'});await icons.waitFor();await page.keyboard.press('Escape');await icons.waitFor({state:'detached'});assert.equal(await editor.locator('input').inputValue(),'新片段列表');
 await editor.getByRole('button',{name:'列表图标'}).click();await icons.getByRole('button',{name:'coffee',exact:true}).click();
 await editor.locator('button[type="submit"]').click();await editor.getByRole('alert').waitFor();assert.equal(assigned,0);fail=false;
 await editor.locator('button[type="submit"]').click();await editor.waitFor({state:'detached'});assert.ok((await parent.getByRole('combobox').textContent()).includes('新片段列表'));assert.equal(writes.at(-1).icon,'coffee');assert.equal(writes.at(-1).kind,'clips');
 await parent.getByRole('button',{name:'新建列表'}).click();await editor.waitFor();await page.keyboard.press('Escape');await editor.waitFor({state:'detached'});assert.ok((await parent.getByRole('combobox').textContent()).includes('新片段列表'));assert.equal(await parent.getByRole('button',{name:'新建列表'}).evaluate(e=>document.activeElement===e),true);
 await parent.getByRole('combobox').click();const option=page.getByRole('option',{name:'新片段列表',exact:true});await option.waitFor();await page.getByRole('listbox').evaluate(async e=>Promise.all(e.getAnimations().map(a=>a.finished)));assert.equal((await option.boundingBox()).height,44);const menuRect=await page.getByRole('listbox').boundingBox();assert.equal(menuRect.width,triggerRect.width+2);const optionRect=await option.boundingBox();assert.ok(optionRect.x+optionRect.width<=menuRect.x+menuRect.width);await option.click();assert.equal(assigned,0);
 await parent.getByRole('button',{name:'添加',exact:true}).click();await parent.waitFor({state:'detached'});assert.equal(assigned,1);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth),false);
 report.push({width,rect,passed:true});
 } catch(error){report.push({width,passed:false,error:String(error)});}await context.close();
 }} finally {await browser.close();writeFileSync(new URL('report.json',directory),JSON.stringify(report,null,2));}
console.log(directory.pathname,report);if(report.some(r=>!r.passed))process.exitCode=1;
