import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const base='http://127.0.0.1:3000';
const out=resolve('experiments/ui-reference-lab/artifacts/20260918-import-flow-refresh');
mkdirSync(out,{recursive:true});
const browser=await chromium.launch({channel:'chrome',headless:true});
const reports=[];
try {
 for(const [width,height] of [[320,720],[390,844],[768,900],[1024,900],[1440,900]]) {
  const context=await browser.newContext({viewport:{width,height},deviceScaleFactor:1,isMobile:width<1024,hasTouch:width<1024});
  await context.addInitScript(()=>localStorage.setItem('shengzhi-locale','en'));
  const page=await context.newPage(); const writes=[],errors=[];let mode='success',polls=0;
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**', async route=> {
   const request=route.request(),path=new URL(request.url()).pathname;
   const json=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
   if(request.method()!=='GET') {
    assert.equal(path,'/api/podcasts/import'); writes.push(request.postDataJSON()); polls=0;
    await new Promise(r=>setTimeout(r,200));return json({job_id:'fixture',status:'PENDING'});
   }
   if(path==='/api/jobs/fixture') { polls++;
    if(mode==='poll-error' && polls===1)return json({detail:'Temporary connection failure'},503);
    if(mode==='job-error')return json({job_id:'fixture',status:'FAILED',error_message:'Source unavailable'});
    if(polls<2) return json({job_id:'fixture',status:'RUNNING'});
    return json({job_id:'fixture',status:'SUCCEEDED',result_episode_id:647});
   }
   if(path==='/api/podcasts')return json([]);
   if(path==='/api/episodes')return json([]);
   if(path==='/api/discovery/home')return json({collections:[],for_you:[],popular_episodes:[],popular_podcasts:[],latest:[]});
   return route.continue();
  });
  await page.goto(base+'/dashboard/import');
  const input=page.getByRole('textbox',{name:'URL to import'});
  await input.fill('not-a-url');await page.getByRole('button',{name:'Review import',exact:true}).click();
  await page.getByText('Enter a complete HTTP or HTTPS URL.').waitFor();assert.equal(writes.length,0);
  const url='https://www.youtube.com/watch?v=cB_X6AlmPiQ';await input.fill(url);
  const review=page.getByRole('button',{name:'Review import',exact:true});
  await review.click();const dialog=page.locator('.import-flow-dialog.is-visibility');await dialog.waitFor();await page.waitForTimeout(250);
  const measured=await dialog.evaluate(d=>({rect:d.getBoundingClientRect().toJSON(),title:getComputedStyle(d.querySelector('h2')).textAlign,urlWhite:getComputedStyle(d.querySelector('.import-flow-url')).whiteSpace,buttons:[...d.querySelectorAll('button')].map(e=>e.getBoundingClientRect().toJSON()),width:visualViewport.width,scroll:document.documentElement.scrollWidth}));
  const raw=readFileSync(resolve(out,`reference-visibility-${width}.json`),'utf8');const ref=JSON.parse(raw.split('```json\n')[1].split('```')[0]).dialogs[0].nodes[0].rect;
  assert.equal(measured.rect.width,ref.width);assert(Math.abs(measured.rect.height-ref.height)<2,`height ${width}: ${measured.rect.height} vs ${ref.height}`);
  assert.equal(measured.rect.y,(height-measured.rect.height)/2);
  assert.equal(measured.title,width<640?'center':'left');assert.equal(measured.urlWhite,'normal');assert.equal(measured.scroll,width);
  assert(measured.buttons.every(b=>b.height===40));
  await page.screenshot({path:resolve(out,`local-visibility-${width}.png`)});
  // Public/private both require explicit confirmation. Cancel preserves chosen visibility.
  await page.getByRole('radio',{name:'Private: Only you can access'}).click();
  await dialog.getByRole('button',{name:'Import',exact:true}).click();
  let confirm=page.getByRole('alertdialog');await confirm.waitFor();await page.waitForTimeout(250);assert.equal(writes.length,0);
  if(width===390)assert.equal(await confirm.evaluate(e=>e.getBoundingClientRect().height),306);
  await confirm.getByRole('button',{name:'Cancel',exact:true}).click();await confirm.waitFor({state:'detached'});
  assert.equal(await page.getByRole('radio',{name:'Private: Only you can access'}).getAttribute('aria-checked'),'true');
  assert.equal(await page.evaluate(()=>document.activeElement?.textContent),'Import');
  await dialog.getByRole('button',{name:'Import',exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'Import as Private'}).dblclick();
  await page.locator('.import-flow-dialog.is-progress').waitFor();await page.keyboard.press('Escape');assert.equal(await page.locator('.is-progress.import-flow-dialog').count(),1);
  assert.equal(writes.length,1);assert.equal(writes[0].visibility,'private');
  await page.evaluate(()=>getSelection()?.removeAllRanges());
  if(width===390)assert.equal(await page.locator('.import-flow-dialog.is-progress').evaluate(e=>e.getBoundingClientRect().height),172);
  await page.screenshot({path:resolve(out,`local-progress-${width}.png`)});
  await page.getByRole('heading',{name:'Import Successful'}).waitFor();assert.equal(await page.getByRole('link',{name:'View Episode'}).getAttribute('href'),'/dashboard/episodes/647');assert.equal(await page.getByRole('link',{name:'Go to Library'}).getAttribute('href'),'/dashboard/episodes');
  if(width===390){assert.equal(await page.locator('.import-flow-dialog.is-success').evaluate(e=>e.getBoundingClientRect().height),388);await page.screenshot({path:resolve(out,'local-success-390.png')});}
  await page.getByRole('button',{name:'Close',exact:true}).click();await page.locator('.import-flow-root').waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>document.body.style.overflow),'');
  // Poll errors resume the known job and cannot submit a second import.
  mode='poll-error';await review.click();await dialog.getByRole('button',{name:'Import',exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'Import as Public'}).click();
  await page.getByText('Temporary connection failure').waitFor();const count=writes.length;
  await page.getByRole('button',{name:'Try Again'}).click();await page.getByRole('heading',{name:'Import Successful'}).waitFor();assert.equal(writes.length,count);
  await page.getByRole('button',{name:'Close',exact:true}).click();await page.locator('.import-flow-root').waitFor({state:'detached'});
  // Source failures close the dialog and report an actual error; the URL remains for correction.
  mode='job-error';await review.click();await dialog.getByRole('button',{name:'Import',exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'Import as Public'}).click();
  await page.locator('.action-notice').filter({hasText:'Source unavailable'}).waitFor();await page.locator('.import-flow-root').waitFor({state:'detached'});assert.equal(await input.inputValue(),url);
  // Very long URLs, keyboard focus trapping, Escape, reduced motion, Chinese.
  await input.fill(url+'&list='+ 'a'.repeat(160));await review.click();await page.waitForTimeout(250);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
  await page.keyboard.press('Shift+Tab');assert.equal(await page.evaluate(()=>document.activeElement?.textContent),'Cancel');
  await page.keyboard.press('Tab');assert.equal(await page.evaluate(()=>document.activeElement?.textContent),'Public: Visible to everyone');
  await page.keyboard.press('Escape');await page.locator('.import-flow-root').waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>document.activeElement?.textContent?.includes('Review import')),true);
  if(width===390) {
   await page.emulateMedia({reducedMotion:'reduce'});await review.click();assert.equal(await dialog.evaluate(e=>getComputedStyle(e).animationName),'none');await page.keyboard.press('Escape');await page.locator('.import-flow-root').waitFor({state:'detached'});
   await page.addInitScript(()=>localStorage.setItem('shengzhi-locale','zh'));await page.reload();await page.getByRole('textbox',{name:'导入 URL'}).fill(url);await page.getByRole('button',{name:'检查导入'}).click();await page.waitForTimeout(250);await page.screenshot({path:resolve(out,'local-visibility-390-zh.png')});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
  }
  assert.deepEqual(errors,[]);reports.push({width,measured,writes:writes.length,errors});console.log('passed',width);await context.close();
 }
 writeFileSync(resolve(out,'local-matrix.json'),JSON.stringify(reports,null,2));console.log('Import flow 5/5 widths passed');
} finally {await browser.close();}
