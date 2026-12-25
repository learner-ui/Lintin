import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync} from 'node:fs';
import {chromium} from 'playwright';

const directory = new URL(`../artifacts/${new Date().toISOString().replaceAll(':','-')}-clip-summary/`, import.meta.url);
mkdirSync(directory, {recursive:true});
const base = 'http://127.0.0.1:3000';
const clip = {id:'summary-fixture',episode_id:1,podcast_id:1,title:'片段标题',episode_title:'片段摘要测试',podcast_title:'测试播客',start_seconds:50,end_seconds:117,created_at:'2026-09-25T00:00:00Z',sentences:[{text:'学习可以先拆成小步骤，然后复盘。',speaker:'讲者一',start_seconds:50,end_seconds:70},{text:'复盘时需要检验自己的理解。',speaker:'讲者二',start_seconds:70,end_seconds:117}],summary:null};
const complete = {status:'SUCCEEDED',summary:{title:'小步骤与复盘',points:['先将学习任务拆成小步骤。','通过复盘检验学习效果。']}};
const provider = {id:77,provider_name:'隔离测试服务',model:'fixture-model',base_url:'http://fixture.invalid/v1',api_mode:'auto',reasoning_effort:'none',enabled:true,is_active:true,has_api_key:true};
const browser = await chromium.launch({channel:'chrome',headless:true});
const report = [];
try { for (const [width,height] of [[320,720],[390,844],[768,900],[1024,900],[1440,900]]) {
  const context = await browser.newContext({viewport:{width,height},isMobile:width<768,hasTouch:width<=768});
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  let state={status:'NOT_STARTED',summary:null}, failRead=true, malformed=false, providers=[provider], sentences=clip.sentences;
  let postMode='hold', heldPost=null; const submissions=[], unexpected=[];
  await page.route('**/api/**', async route => {
    const request=route.request(), {pathname}=new URL(request.url()), method=request.method();
    if(pathname==='/api/clips/summary-fixture/summary') {
      if(method==='POST') {
        submissions.push(request.postDataJSON()); state={status:'RUNNING',summary:null};
        if(postMode==='hold') {heldPost=route; return;}
        if(postMode==='lost') return route.abort('failed');
        if(postMode==='accepted') return route.fulfill({json:state});
        state={status:'FAILED',summary:null,error:'fixture failure'};
        return route.fulfill({status:502,json:{detail:'fixture provider failure'}});
      }
      if(failRead) return route.fulfill({status:503,json:{detail:'fixture status unavailable'}});
      if(malformed) return route.fulfill({json:{status:'SUCCEEDED',summary:null}});
      return route.fulfill({json:state});
    }
    if(pathname==='/api/clips/summary-fixture' && method==='GET') return route.fulfill({json:{...clip,sentences}});
    if(pathname==='/api/clips/summary-fixture/share' && method==='GET') return route.fulfill({json:{enabled:false,url:null}});
    if(pathname==='/api/ai/providers' && method==='GET') return route.fulfill({json:providers});
    if(pathname==='/api/lists' && method==='GET') return route.fulfill({json:[]});
    if(method!=='GET') {unexpected.push({pathname,method});return route.abort();}
    return route.continue();
  });
  const section=page.getByRole('region',{name:'片段摘要',exact:true});
  const dialog=page.getByRole('alertdialog',{name:'生成片段摘要',exact:true});
  const open=async()=>{await section.getByRole('button',{name:/生成摘要|重新生成/}).click();await dialog.waitFor();};
  const confirm=async()=>{await open();await dialog.getByRole('button',{name:'生成',exact:true}).click();await dialog.waitFor({state:'detached'});};
  const checkSuccess=async()=>{await section.getByRole('heading',{name:complete.summary.title}).waitFor();assert.equal(await section.getByRole('listitem').count(),2);};
  try {
    await page.goto(`${base}/dashboard/clips/summary-fixture`);
    await section.getByRole('alert').waitFor();
    assert.equal(await section.getByRole('button',{name:'生成摘要',exact:true}).isDisabled(),true);
    assert.equal(submissions.length,0);
    failRead=false;await section.getByRole('button',{name:'检查状态'}).click();
    await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(e=>e.textContent==='生成摘要'&&!e.disabled));
    await open();assert.ok((await dialog.textContent()).includes('隔离测试服务（fixture-model）'));
    assert.equal(await dialog.getByRole('button',{name:'取消'}).evaluate(e=>document.activeElement===e),true);
    await page.waitForTimeout(170);const modal=await dialog.boundingBox();
    assert.equal(modal.width,Math.min(width,512));assert.ok(modal.x>=0&&modal.x+modal.width<=width);
    await dialog.getByRole('button',{name:'取消'}).click();assert.equal(submissions.length,0);
    assert.equal(await section.getByRole('button',{name:'生成摘要',exact:true}).evaluate(e=>document.activeElement===e),true);
    await open();await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});assert.equal(submissions.length,0);
    await open();await dialog.getByRole('button',{name:'生成',exact:true}).evaluate(e=>{e.click();e.click();});
    await dialog.waitFor({state:'detached'});
    const status=section.getByRole('status');const orbit=status.locator('svg');await orbit.waitFor();
    await page.waitForFunction(()=>document.body.style.overflow!=='hidden');
    const animation=await orbit.evaluate(e=>{const s=getComputedStyle(e);return {width:s.width,height:s.height,duration:s.animationDuration,iterations:s.animationIterationCount};});
    assert.equal(animation.width,'20px');assert.equal(animation.height,'20px');
    assert.equal(animation.duration,'1s');assert.equal(animation.iterations,'infinite');
    assert.equal(await status.evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(239, 246, 255)');
    assert.equal(submissions.length,1);assert.equal(submissions[0].provider_id,77);assert.equal(submissions[0].confirmed,true);
    assert.match(submissions[0].request_id,/^[0-9a-f-]{36}$/);
    await page.emulateMedia({reducedMotion:'reduce'});assert.equal(await orbit.evaluate(e=>getComputedStyle(e).animationName),'none');await page.emulateMedia({reducedMotion:'no-preference'});
    await page.screenshot({path:new URL(`${width}-running.png`,directory).pathname});
    state=complete;await heldPost.fulfill({json:complete});heldPost=null;await checkSuccess();
    const geometry=await section.evaluate(e=>{
      const summary=e.querySelector('ol').parentElement, contentSection=e.nextElementSibling, content=contentSection.querySelector('div');
      const s=getComputedStyle(summary),c=getComputedStyle(content),item=getComputedStyle(e.querySelector('li'));
      const ps=[...content.querySelectorAll('p')].map(p=>p.getBoundingClientRect());
      return {padding:s.padding,contentPadding:c.padding,border:c.borderTopWidth,radius:c.borderRadius,contentFont:c.fontSize,contentLine:c.lineHeight,itemFont:item.fontSize,itemLine:item.lineHeight,itemGap:item.columnGap,sectionGap:contentSection.getBoundingClientRect().top-e.getBoundingClientRect().bottom,paragraphGap:ps[1].top-ps[0].bottom};
    });
    assert.equal(geometry.padding,width<640?'12px':'20px');assert.equal(geometry.contentPadding,geometry.padding);
    assert.equal(geometry.border,'1px');assert.equal(geometry.radius,'8px');assert.equal(geometry.contentFont,'16px');assert.equal(geometry.contentLine,'28px');
    assert.equal(geometry.itemFont,'14px');assert.equal(geometry.itemLine,'24px');assert.equal(geometry.itemGap,'8px');assert.equal(geometry.sectionGap,24);assert.equal(geometry.paragraphGap,16);
    assert.equal(await section.locator('li > span').first().evaluate(e=>getComputedStyle(e).color),'rgb(114, 87, 232)');
    assert.equal(await section.locator('li').first().evaluate(e=>getComputedStyle(e).color),'rgb(104, 100, 114)');
    await page.screenshot({path:new URL(`${width}-complete.png`,directory).pathname});
    await page.reload();await checkSuccess();assert.equal(submissions.length,1);
    // Failure needs a new explicit confirmation and request ID.
    state={status:'STALE',summary:null};await page.reload();await section.getByText('片段内容已更新，请重新生成摘要。').waitFor();postMode='failure';await confirm();
    await section.getByText('摘要未完成，请确认后重试。').waitFor();assert.equal(submissions.length,2);
    postMode='lost';await confirm();await orbit.waitFor();assert.equal(submissions.length,3);
    assert.notEqual(submissions[1].request_id,submissions[2].request_id);
    state=complete;await checkSuccess();assert.equal(submissions.length,3);
    // Reloading and an accepted RUNNING response both resume read-only polling.
    state={status:'RUNNING',summary:null};await page.reload();await orbit.waitFor();state=complete;await checkSuccess();assert.equal(submissions.length,3);
    state={status:'NOT_STARTED',summary:null};await page.reload();postMode='accepted';await confirm();await orbit.waitFor();state=complete;await checkSuccess();assert.equal(submissions.length,4);
    // Configuration, unavailable transcript and malformed status never create a task.
    providers=[];state={status:'NOT_STARTED',summary:null};await page.reload();await section.getByRole('button',{name:'生成摘要',exact:true}).click();
    await section.getByRole('link',{name:'打开设置'}).waitFor();assert.equal(await dialog.count(),0);
    providers=[provider];sentences=[];await page.reload();await section.getByText('该时间范围暂无逐字稿').waitFor();assert.equal(await section.getByRole('button',{name:'生成摘要',exact:true}).isDisabled(),true);
    malformed=true;await page.reload();await section.getByRole('alert').waitFor();malformed=false;await section.getByRole('button',{name:'检查状态'}).click();
    await section.getByRole('alert').waitFor({state:'detached'});
    assert.equal(submissions.length,4);assert.deepEqual(unexpected,[]);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth),false);
    report.push({width,height,passed:true,modal,animation,geometry,submissions:submissions.length});
  } catch(error) {report.push({width,height,passed:false,error:String(error),stack:error.stack});console.log(width,error.stack);await page.screenshot({path:new URL(`${width}-failure.png`,directory).pathname}).catch(()=>{});}
  finally {await context.close();}
}} finally {await browser.close();writeFileSync(new URL('report.json',directory),JSON.stringify(report,null,2));}
console.log(directory.pathname,JSON.stringify(report,null,2));if(report.some(item=>!item.passed))process.exitCode=1;
