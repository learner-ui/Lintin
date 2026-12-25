import assert from 'node:assert/strict';
import { chromium } from 'playwright';

// Local fixture regression: delayed identity, sample access, and real source audio.
const origin = 'http://127.0.0.1:3444';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const delay = () => { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; };
async function setup() {
  const ctx = await browser.newContext({ viewport: { width:390,height:844 }, hasTouch:true,isMobile:true });
  await ctx.route('**/*', route => ['127.0.0.1','localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
  return { ctx, page: await ctx.newPage() };
}
try {
  {
    const {ctx,page} = await setup(), auth=delay(), samples=delay();
    await ctx.addCookies([{name:'lintin_session',value:'expired-acceptance-fixture',url:origin}]);
    await ctx.route('**/api/auth/me', async route => { await auth.promise; await route.fulfill({ status:401,json:{user:null} }); });
    await ctx.route('**/api/public/samples', async route => { await samples.promise; await route.fulfill({json:[{id:102}]}); });
    await page.goto(`${origin}/dashboard/podcasts/1`);
    await page.locator('a[href="/dashboard/episodes/101"]').first().click();
    auth.release(); await page.waitForTimeout(350); samples.release();
    await page.getByRole('alertdialog').waitFor();
    assert.equal(new URL(page.url()).pathname,'/dashboard/podcasts/1');
    await ctx.close();
    console.log('PASS pending guest click survives identity resolution');
  }
  {
    const {ctx,page}=await setup(), samples=delay();
    await ctx.route('**/api/public/samples', async route => { await samples.promise; await route.fulfill({json:[{id:102}]}); });
    await page.goto(`${origin}/dashboard/podcasts/1`);
    const row=page.locator('a[href="/dashboard/episodes/102"]').first().locator('xpath=ancestor::article');
    await row.getByRole('button',{name:/更多|More/}).click();
    const dialog=page.getByRole('dialog',{name:/节目控制/});
    await dialog.locator('a[href="/dashboard/episodes/102"]').click();
    await page.waitForTimeout(650); samples.release();
    await page.waitForURL('**/dashboard/episodes/102');
    await ctx.close();
    console.log('PASS sample navigation survives closing the originating menu');
  }
  {
    const {ctx,page}=await setup(), writes=[];
    page.on('request',req=>{if(new URL(req.url()).pathname.startsWith('/api/') && !['GET','HEAD'].includes(req.method()))writes.push(req.url());});
    await page.goto(`${origin}/dashboard/podcasts/1`);
    // Sample 102 points to the traceable, decodable podcast recording served by
    // the local media fixture; 101 is intentionally metadata-only.
    const row=page.locator('a[href="/dashboard/episodes/102"]').first().locator('xpath=ancestor::article');
    await row.getByRole('button',{name:/更多|More/}).click();
    await page.getByRole('dialog',{name:/节目控制/}).getByRole('button',{name:'立即播放',exact:true}).click();
    await page.waitForFunction(()=>[...document.querySelectorAll('audio')].some(a=>!a.paused && a.readyState>=2 && Number.isFinite(a.duration) && a.duration>0));
    const audio=await page.evaluate(()=>[...document.querySelectorAll('audio')].filter(a=>!a.paused).map(a=>({duration:a.duration,readyState:a.readyState,paused:a.paused})));
    assert.deepEqual(writes,[]);
    await ctx.close();
    console.log('PASS guest source audio plays without personal writes',JSON.stringify(audio));
  }
} finally {await browser.close();}
