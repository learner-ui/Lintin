import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';

const origin='http://127.0.0.1:3444';
const out=new URL(process.env.UI_ENGINE==='webkit' ? '../artifacts/2026-11-05-guest-workspace-webkit/' : '../artifacts/2026-11-05-guest-workspace/',import.meta.url);
await mkdir(out,{recursive:true});
const browser=process.env.UI_ENGINE==='webkit' ? await webkit.launch({headless:true}) : await chromium.launch({channel:'chrome',headless:true});
const report=[];
const translation={language_code:'en',language_label:'English',short_code:'EN',status:'SUCCEEDED',output:{language_code:'en',language_label:'English',summary:'Acceptance translation fixture.',takeaways:[],outline:[],mindmap:{name:'Translation fixture',children:[]},keywords:[],highlights:[],qa:[],transcript:[]}};
const member={id:999999,email:'layout-check@example.test',role:'member',status:'active'};
async function setup(width, memberMode=false){
 const ctx=await browser.newContext({viewport:{width,height:width===320?720:900},hasTouch:width<1024,isMobile:width<1024});
 await ctx.route('**/*',r=>['127.0.0.1','localhost'].includes(new URL(r.request().url()).hostname)?r.continue():r.abort());
 if(memberMode){
  await ctx.route('**/api/**',r=>{const p=new URL(r.request().url()).pathname;return !p.startsWith('/api/public/')&&!p.startsWith('/api/auth/')&&!p.startsWith('/api/apple/')?r.fulfill({json:[]}):r.fallback();});
  await ctx.route('**/api/auth/me',r=>r.fulfill({json:{user:member}}));
  await ctx.route('**/api/user/credits',r=>r.fulfill({json:{credits:{balance:200,total_earned:200,total_spent:0},recent_transactions:[]}}));
 }
 await ctx.route('**/api/public/episodes/102/translations',r=>r.fulfill({json:[translation]}));
 // The old local fixture has no episode page URL. Supply a clearly fictional
 // publisher URL only for menu geometry; the two live samples have real URLs.
 await ctx.route('**/api/public/episodes/102?include_related=false',async r=>{
  const response=await r.fetch(), data=await response.json();
  data.detail.episode.episode_url='https://publisher.example.test/episode/102';
  await r.fulfill({response,json:data});
 });
 const page=await ctx.newPage();const errors=[],writes=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('request',r=>{if(new URL(r.url()).pathname.startsWith('/api/')&&!['GET','HEAD'].includes(r.method()))writes.push(new URL(r.url()).pathname);});
 return {ctx,page,errors,writes};
}
async function ready(page){await page.goto(`${origin}/dashboard/episodes/102`);await page.locator('.episode-workspace:not(.episode-workspace-loading):visible').first().waitFor();await page.locator('.workspace-content [class*="previewBanner"]:visible').first().waitFor();}
async function activate(locator,width){if(width<1024)await locator.tap();else await locator.click();}
async function dispose(ctx){await ctx.unrouteAll({behavior:'wait'});await ctx.close();}
async function shot(page,name){await page.waitForTimeout(230);await page.screenshot({path:new URL(`${name}.png`,out).pathname});}
async function bounds(locator,width){const r=await locator.evaluate(e=>e.getBoundingClientRect().toJSON());assert.ok(r.x>=-1&&r.right<=width+1,JSON.stringify(r));return r;}
try{
for(const width of (process.env.UI_ENGINE==='webkit' ? [390] : [320,390,768,1024,1440])){
 const {ctx,page,errors,writes}=await setup(width);
 await ready(page);
 for(const label of ['摘要','思维导图','逐字稿','片段','关键词','高亮','节目说明']){
  await page.getByRole('tab',{name:label,exact:true}).click();
  const banner=page.locator('.workspace-content [class*="previewBanner"]:visible');await banner.first().waitFor();assert.equal(await banner.count(),1);await bounds(banner,width);
 }
 await page.getByRole('tab',{name:'摘要',exact:true}).click();
 const more=page.getByRole('button',{name:'更多操作',exact:true});await more.scrollIntoViewIfNeeded();
 const before=await more.evaluate(e=>({border:getComputedStyle(e).borderColor,background:getComputedStyle(e).backgroundColor}));
 await activate(more,width);const menu=page.getByRole('menu');await menu.waitFor();
 await menu.getByRole('menuitem',{name:'原始链接',exact:true}).waitFor();
 assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),['分享','原始链接']);
 const after=await more.evaluate(e=>({border:getComputedStyle(e).borderColor,background:getComputedStyle(e).backgroundColor}));
 if(width<1024)assert.deepEqual(after,before,'touch must not retain mouse hover styling');
 await shot(page,`sample-menu-${width}`);await activate(more,width);
 await page.getByRole('button',{name:'导出',exact:true}).click();
 const exported=page.getByRole('dialog',{name:'导出',exact:true});await exported.waitFor();
 assert.equal(await exported.locator('svg.lucide-lock').count(),8);
 await bounds(exported,width);await shot(page,`export-${width}`);
 await exported.getByRole('button',{name:'取消',exact:true}).click();
 await page.getByRole('button',{name:'翻译',exact:true}).click();
 let dialog=page.getByRole('dialog',{name:'翻译',exact:true});await dialog.waitFor();await bounds(dialog,width);
 await dialog.getByRole('button',{name:/English.*已完成/}).click();
 await dialog.getByRole('button',{name:'关闭',exact:true}).click();
 await page.locator('.workspace-content-summary').getByText('Acceptance translation fixture.',{exact:true}).waitFor();
 await page.getByRole('button',{name:'翻译',exact:true}).click();
 dialog=page.getByRole('dialog',{name:'翻译',exact:true});await dialog.getByRole('button',{name:/^原文/}).click();
 await dialog.getByRole('combobox',{name:'选择语言',exact:true}).click();
 await page.getByRole('option',{name:'日本語',exact:true}).click();
 await shot(page,`translation-${width}`);
 assert.equal(await dialog.locator('svg.lucide-lock').count(),1);
 await dialog.getByRole('button',{name:/^翻译/}).click();
 await page.waitForURL('**/login?**');assert.ok(new URL(page.url()).searchParams.get('next').startsWith('/dashboard/episodes/102'));
 await ready(page);await page.getByRole('button',{name:'导出',exact:true}).click();
 await page.getByRole('dialog',{name:'导出',exact:true}).getByRole('button',{name:/^Markdown/}).click();
 await page.waitForURL('**/login?**');assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
 if(width>=1024){
  await page.goto(`${origin}/dashboard/episodes/102?layout=player`);
  await page.locator('.player-workspace-panel').waitFor();assert.equal(await page.locator('.stable-workspace-player.expanded-player-surface').count(),0);
  await page.getByRole('button',{name:'播放',exact:true}).first().click();
  await page.locator('.stable-workspace-player.expanded-player-surface').waitFor();
  await page.waitForFunction(()=>[...document.querySelectorAll('audio')].some(a=>!a.paused&&a.readyState>=2&&a.duration>0));
 }
 report.push({width,guest:'passed',menuStyles:{before,after}});await dispose(ctx);console.log(`PASS guest workspace ${width}`);
}
if(process.env.VERIFY_CATALOG==='1')for(const width of [320,390,768,1024,1440]){
 const {ctx,page}=await setup(width,true);let release;const gate=new Promise(r=>{release=r;});
 await ctx.route('**/api/apple/catalog/resolve',async r=>{await gate;await r.fulfill({status:502,json:{detail:'节目来源暂时不可用，请稍后重试。'}});});
 await page.goto(`${origin}/dashboard/catalog/open?kind=episode&collection_id=123&track_id=456`);
 const loading=page.locator('.episode-workspace-loading:visible');await loading.first().waitFor();assert.equal(await loading.count(),1);
 const geometry=await page.locator('.page-frame:visible').evaluate(e=>({rect:e.getBoundingClientRect().toJSON(),padding:[getComputedStyle(e).paddingTop,getComputedStyle(e).paddingLeft,getComputedStyle(e).paddingRight]}));
 assert.deepEqual(geometry.padding,['0px','0px','0px']);assert.equal(geometry.rect.x,width>=1024?176:0);
 await shot(page,`catalog-loading-${width}`);release();await page.getByRole('heading',{name:'暂时无法打开这期节目'}).waitFor();
 await page.getByRole('button',{name:'重试',exact:true}).waitFor();await page.getByRole('button',{name:'返回搜索',exact:true}).waitFor();
 await shot(page,`catalog-error-${width}`);await dispose(ctx);console.log(`PASS catalog loading/error ${width}`);
}
{
 const {ctx,page}=await setup(390,true);await page.goto(`${origin}/dashboard/billing`);await page.getByRole('button',{name:'退出登录',exact:true}).waitFor();
 assert.equal(await page.getByText('FREE',{exact:true}).count(),0);
 const centers=await page.evaluate(()=>{const a=document.querySelector('[class*="accountAvatar"]').getBoundingClientRect(),n=document.querySelector('#billing-account-name').getBoundingClientRect();return {avatar:a.y+a.height/2,name:n.y+n.height/2};});assert.ok(Math.abs(centers.avatar-centers.name)<=1);
 await shot(page,'account-no-membership');await page.goto(`${origin}/login`);
 assert.equal(await page.getByRole('button',{name:'使用邮箱继续',exact:true}).locator('svg.lucide-mail').count(),1);
 await shot(page,'email-choice');await ctx.route('**/api/auth/password/login',r=>r.fulfill({status:401,json:{detail:'邮箱或密码不正确，或账号暂不可用。'}}));
 await page.getByRole('button',{name:'使用密码登录',exact:true}).click();await page.locator('#password-email').fill('recovery@example.test');await page.locator('#account-password').fill('Wrong-only9');await page.getByRole('button',{name:'登录',exact:true}).click();
 await page.getByRole('button',{name:'使用验证码登录',exact:true}).click();await page.getByRole('button',{name:'发送验证码',exact:true}).waitFor();await dispose(ctx);console.log('PASS auth envelope, account alignment and recovery');
}
}finally{await writeFile(new URL('report.json',out),JSON.stringify(report,null,2));await browser.close();}
