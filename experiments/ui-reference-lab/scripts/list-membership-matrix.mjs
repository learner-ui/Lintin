import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
const base = 'http://127.0.0.1:3000';
const directory = new URL(`../artifacts/${new Date().toISOString().replaceAll(':','-')}-list-membership/`, import.meta.url);
mkdirSync(directory, { recursive: true });
const browser = await chromium.launch({ channel:'chrome', headless:true });
const report=[];
try {
 for (const width of [320,390,768,1024,1440]) {
  const context=await browser.newContext({viewport:{width,height:width===320?720:width===390?844:900},isMobile:width<768,hasTouch:width<1024});
  const page=await context.newPage(); let writes=0, removed=false;
  const image='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="#999"/></svg>');
  const clip={id:'fixture-member',episode_id:1,title:'片段标题',episode_title:'访谈单集',podcast_title:'访谈播客',start_seconds:12,end_seconds:20,status:'SUCCEEDED',created_at:'2026-09-25',excerpt:'片段时间区间内的真实正文。',list_id:3,list_name:'片段清单'};
  const lists=['episodes','podcasts','clips'].map((kind,i)=>({id:i+1,name:['节目清单','播客清单','片段清单'][i],kind,icon:'coffee',episode_count:kind==='episodes'?1:0,podcast_count:kind==='podcasts'?1:0,clip_count:kind==='clips'?1:0,episodes:[],podcasts:[],preview_images:[image]}));
  await page.route('**/api/**', async route=>{
   const req=route.request(),path=new URL(req.url()).pathname;
   if(req.method()==='DELETE'&&path==='/api/clips/fixture-member/list'){removed=true;writes++;return route.fulfill({json:{}});}
   if(req.method()!=='GET') throw new Error('Unexpected mutation '+path);
   if(path==='/api/lists') return route.fulfill({json:lists});
   if(path==='/api/lists/3') return route.fulfill({json:{...lists[2],clips:removed?[]:[clip]}});
   if(path==='/api/episodes'||path==='/api/jobs') return route.fulfill({json:[]});
   return route.fulfill({json:{}});
  });
  try {
   await page.goto(base+'/dashboard/lists');
   const card=page.locator('.library-list-row'); await card.waitFor(); await page.evaluate(()=>document.fonts.ready);
   const rect=await card.boundingBox();
   const expectedWidth=width>=1024?(width-240)/2:width-(width>=768?48:32);
   assert.ok(Math.abs(rect.width-expectedWidth)<1,JSON.stringify(rect));
   assert.ok(Math.abs(rect.height-(width<640?50:54))<1,JSON.stringify(rect));
   assert.ok(Math.abs(rect.y-(width<768?252:232))<1,JSON.stringify(rect));
   assert.equal(await card.locator('img').count(),1);
   await card.locator('.library-list-menu-trigger').click();
   const control=page.getByRole('dialog',{name:'列表操作',exact:true});
   await control.waitFor();
   await control.evaluate(async e=>Promise.all(e.getAnimations().map(a=>a.finished)));
   const controlRect=await control.boundingBox();
   assert.equal(controlRect.height,314);
   assert.equal(controlRect.width,width<640?width:512);
   if(width>=640)assert.equal(await control.getByRole('button',{name:'编辑',exact:true}).evaluate(e=>e===document.activeElement),true);
   else {await page.keyboard.press('Tab');await page.waitForFunction(()=>document.querySelector('[role=dialog]')?.contains(document.activeElement),null,{timeout:3000});assert.equal(await control.evaluate(e=>e.contains(document.activeElement)),true);}
   const editRect=await control.getByRole('button',{name:'编辑',exact:true}).boundingBox();
   assert.equal(editRect.y-controlRect.y,109);
   await page.keyboard.press('Shift+Tab');
   assert.equal(await control.evaluate(e=>e.contains(document.activeElement)),true);
   await page.keyboard.press('Escape'); await control.waitFor({state:'detached'});
   assert.equal(await card.locator('.library-list-menu-trigger').evaluate(e=>e===document.activeElement),true);
   assert.equal(writes,0);
   await page.getByRole('tab',{name:'片段',exact:true}).click();
   await card.locator('a').click();
   const clipCard=page.locator('.episode-clip-card'); await clipCard.waitFor();
   assert.equal(await page.locator('.collection-detail-empty').count(),0);
   await clipCard.locator('.episode-clip-more').click();
   await page.getByRole('button',{name:'片段清单',exact:true}).click();
   const select=page.getByRole('dialog',{name:'加入列表'}).getByRole('combobox');await select.click();
   const menu=page.getByRole('listbox');await menu.waitFor();
   assert.deepEqual(await menu.getByRole('option').allTextContents(),['片段清单','不属于任何列表']);
   await menu.getByRole('option',{name:'不属于任何列表',exact:true}).click();
   await page.getByRole('button',{name:'添加',exact:true}).click();
   await clipCard.waitFor({state:'detached'});
   await page.locator('.collection-detail-empty').waitFor(); assert.equal(writes,1);
   await page.reload();await page.locator('.collection-detail-empty').waitFor();
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth),false);
   await page.screenshot({path:new URL(`${width}.png`,directory).pathname});
   report.push({width,rect,passed:true});
  } catch(error) {report.push({width,passed:false,error:error.stack || String(error)});}
  await context.close();
 }
} finally {await browser.close();}
writeFileSync(new URL('report.json',directory),JSON.stringify(report,null,2));
console.log(JSON.stringify({directory:directory.pathname,report},null,2));
process.exitCode=report.every(x=>x.passed)?0:1;
