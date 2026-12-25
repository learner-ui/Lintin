import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createPersonalListDetailFixture, createPersonalListDetailAudit, installPersonalListDetailFixtureRoutes } from './personal-list-detail-fixture.mjs';
const base = 'http://127.0.0.1:3000';
const output = new URL('../artifacts/' + new Date().toISOString().replace(/[:.]/g, '-') + '-list-member-actions/', import.meta.url);
mkdirSync(output, {recursive:true});
const browser = await chromium.launch({channel:'chrome',headless:true});
const results=[];
try {
  for(const width of [390,1440]) for(const kind of ['episode','podcast','clip']) {
    const ctx=await browser.newContext({viewport:{width,height:900},hasTouch:width<1024,isMobile:width<1024});
    const page=await ctx.newPage();
    page.setDefaultTimeout(10000); page.setDefaultNavigationTimeout(20000);
    console.log("Start",width,kind);
    const fixture=createPersonalListDetailFixture(), audit=createPersonalListDetailAudit();
    const original=structuredClone(fixture.collection);
    await installPersonalListDetailFixtureRoutes(page,fixture,audit,base);
    let attempts=0; const mutations=[];
    const endpoint=kind==='episode' ? '/api/lists/'+fixture.collection.id+'/episodes/'+fixture.collection.episodes[0].id : kind==='podcast' ? '/api/podcasts/'+fixture.collection.podcasts[0].id+'/list' : '/api/clips/fixture-clip/list';
    await page.route('**/api/**',async route=>{
      const r=route.request(),p=new URL(r.url()).pathname;
      if(r.method()==='GET'&&p==='/api/lists') return route.fulfill({json:[{...fixture.collection,kind:null}]});
      if(r.method()==='DELETE'&&p===endpoint){
        mutations.push(p); attempts++;
        if(attempts===1)return route.fulfill({status:503,json:{detail:'Controlled failure; retry remains available'}});
        const key=kind==='episode'?'episodes':kind==='podcast'?'podcasts':'clips';
        fixture.collection[key]=fixture.collection[key].slice(1);
        fixture.collection[kind+'_count']=fixture.collection[key].length;
        return route.fulfill({json:fixture.collection});
      }
      return route.fallback();
    });
    const selector=kind==='episode'?'.collection-episode-list .library-episode-row':kind==='podcast'?'.collection-podcast-list .library-podcast-row':'.episode-clip-card';
    const trigger=kind==='episode'?'.collection-episode-list .library-row-more':kind==='podcast'?'.collection-podcast-list .library-row-more':'.episode-clip-more';
    await page.goto(base+'/dashboard/lists/'+fixture.collection.id+'?kind='+({episode:'episodes',podcast:'podcasts',clip:'clips'}[kind]));
    await page.locator(selector).first().waitFor();
    const count=await page.locator(selector).count();
    await page.locator(trigger).first().click();
    if(kind!=='episode') {
      await page.getByRole('dialog').getByRole('button',{name:kind==='clip'?fixture.collection.name:/加入列表|Add to List/,exact:kind==='clip'}).click();
      await page.getByRole('combobox').click();
      await page.getByRole('option',{name:/不属于任何列表|No list/}).click();
    }
    const confirm=kind==='episode'?page.getByRole('button',{name:/移出列表|Remove from List/,exact:true}):page.getByRole('button',{name:/^添加$|^Add$/});
    await confirm.click();
    await page.getByText('Controlled failure; retry remains available').waitFor();
    assert.equal(await page.locator(selector).count(),count,'Failed request removed a row');
    await confirm.click();
    await page.waitForTimeout(500);
    console.log('After retry',width,kind,'rows',await page.locator(selector).count(),'requests',mutations,'text',(await page.locator('body').innerText()).slice(-500));
    await page.screenshot({path:new URL(width+'-'+kind+'.png',output).pathname,timeout:10000});
    await page.waitForFunction(({s,n})=>document.querySelectorAll(s).length===n,{s:selector,n:count-1},{timeout:10000});
    await page.reload();
    console.log('Reloaded',width,kind);
    await page.locator('.collection-detail-page').waitFor();
    assert.equal(await page.locator(selector).count(),count-1,'Reload resurrected removed membership');
    assert.equal(mutations.length,2);
    assert.equal(audit.forbiddenRequests.length,0,JSON.stringify(audit.forbiddenRequests));
    assert.equal(audit.externalRequests.length,0);
    assert.equal(audit.mutations.length,0,'A non-fixture mutation escaped');
    results.push({width,kind,passed:true,attempts,endpoint,preservedSource:original[kind==='episode'?'episodes':kind==='podcast'?'podcasts':'clips'].length});
    writeFileSync(new URL('report.json',output),JSON.stringify({complete:false,results},null,2));
    console.log('Assertions passed',width,kind);
    await ctx.close();
    console.log('Context closed',width,kind);
  }
} finally {await browser.close();writeFileSync(new URL('report.json',output),JSON.stringify(results,null,2));}
console.log('List membership actions passed',results.length,'/6');
console.log(output.pathname);
