import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
const base = 'http://127.0.0.1:3000';
const output = resolve('experiments/ui-reference-lab/artifacts/2026-09-16-import-home/local');
mkdirSync(output,{recursive:true});
const browser = await chromium.launch({channel:'chrome',headless:true});
const reports=[];
const opml = (n=2) => `<opml version="2.0"><body><outline text="Podcasts">${Array.from({length:n},(_,i)=>`<outline text="Feed ${i}" type="rss" xmlUrl="https://example.org/${i}.xml"/>`).join('')}</outline></body></opml>`;
try {
 for(const [width,height] of [[320,720],[390,844],[768,900],[1024,900],[1440,900]]) {
  const context=await browser.newContext({viewport:{width,height},deviceScaleFactor:1,isMobile:width<1024,hasTouch:width<1024});
  await context.addInitScript(()=>localStorage.setItem('shengzhi-locale','en'));
  const page=await context.newPage();
  const writes=[],errors=[],requests=[];
  let job=0,podcastsFail=false;
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/api/**',async route=>{
   const req=route.request(),u=new URL(req.url()),p=u.pathname;
   requests.push(p+u.search);
   const json=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
   if(req.method()!=='GET') writes.push({path:p,body:req.postDataJSON()});
   if(p==='/api/podcasts/import-preview') return json({title:'Preview '+req.postDataJSON().url.split('/').at(-1),image_url:null,url:req.postDataJSON().url});
   if(p==='/api/podcasts/import') return json({job_id:'fixture-'+(++job),status:'PENDING'});
   if(p.startsWith('/api/jobs/')) return json({status:'SUCCEEDED',job_id:p.split('/').at(-1),result_podcast_id:77});
   if(p==='/api/podcasts/77/state') return json({notifications_enabled:true});
   if(req.method()!=='GET') throw new Error('Forbidden mutation '+p);
   if(p==='/api/podcasts') return podcastsFail ? json({detail:'Service unavailable'},503) : json([{id:77,title:'Followed show',following:1},{id:78,title:'Unfollowed show',following:0},{id:79,title:'Missing follow state'}]);
   if(p==='/api/discovery/home') return json({collections:[],for_you:[],popular_episodes:[],popular_podcasts:[],latest:[]});
   if(p==='/api/episodes') return json(u.searchParams.get('state')==='updates' ? [{id:101,podcast_id:77,title:'Followed update',podcast_title:'Followed show'}] : []);
   if(['/api/player/queue','/api/jobs','/api/lists','/api/player/history'].includes(p)) return json([]);
   return json({});
  });
  await page.goto(base+'/dashboard/import');
  await page.getByRole('heading',{name:'Import content',exact:true}).waitFor();
  await page.evaluate(()=>document.fonts.ready);
  const geometry=await page.evaluate(()=>{
   const rect=s=>{const e=document.querySelector(s),r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height];};
   return {page:rect('.content-import-page'),url:rect('.content-import-url'),opml:rect('.content-import-opml'),form:rect('.content-import-url form'),input:rect('.content-import-url input'),viewport:visualViewport.width,scroll:document.documentElement.scrollWidth};
  });
  assert.equal(geometry.scroll,width,'base overflow');
  assert.equal(geometry.page[1],width<640?48:64,'heading top');
  await page.getByRole('button',{name:'Back',exact:true}).waitFor();
  assert.equal(geometry.opml[3],width<640?154:82,'OPML card height');
  await page.screenshot({path:resolve(output,`base-${width}.png`)});
  await page.getByRole('button',{name:'Show supported import sources'}).click();
  const source=page.getByRole('dialog',{name:'Supported Import Sources'});
  await source.waitFor();
  assert.equal(await source.evaluate(e=>Math.round(e.getBoundingClientRect().width)),width<=600?width:512);
  await page.keyboard.press('Escape');
  assert.equal(await source.count(),0);
  await page.getByRole('textbox',{name:'URL to import'}).fill('https:');
  await page.getByRole('button',{name:'Review import'}).click();
  await page.getByRole('alert').filter({hasText:'complete HTTP'}).waitFor();
  await page.getByRole('textbox',{name:'URL to import'}).fill('https://example.org/feed.xml');
  await page.getByRole('button',{name:'Review import'}).click();
  await page.getByRole('dialog',{name:'Import Podcast'}).waitFor();
  await page.getByRole('button',{name:'Cancel',exact:true}).click();
  assert.equal(writes.length,0,'preview/cancel must not import');
  if(width===390){
   for(const [data,error] of [['not XML','valid OPML'],['<opml><body/></opml>','No RSS feeds'],[opml(501),'up to 500'],['<!DOCTYPE opml [<!ENTITY x "x">]><opml><body/></opml>','valid OPML']]){
    await page.locator('input[type=file]').setInputFiles({name:'invalid.opml',mimeType:'text/xml',buffer:Buffer.from(data)});
    await page.getByRole('alert').filter({hasText:error}).waitFor();
   }
   assert.equal(writes.length,0,'invalid files must never preview/import');
  }
  await page.locator('input[type=file]').setInputFiles({name:'test.opml',mimeType:'text/xml',buffer:Buffer.from(opml())});
  await page.getByRole('button',{name:'Import 2 podcasts'}).waitFor();
  await page.waitForFunction(()=>document.querySelector('.opml-primary')?.disabled===false);
  const dialogRect=await page.locator('.opml-dialog').boundingBox();
  assert.equal(dialogRect.height,width<640?height:588,'OPML workspace height');
  await page.screenshot({path:resolve(output,`opml-${width}.png`)});
  assert.equal(await page.locator('.opml-feed').count(),2);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width,'dialog document overflow');
  await page.getByRole('button',{name:'Edit selected (2)'}).click();
  await page.getByRole('menuitem',{name:'Set Private',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'Private',exact:true,pressed:true}).count(),2);
  await page.getByRole('button',{name:'Edit selected (2)'}).click();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('menu').count(),0);
  await page.getByRole('button',{name:'Save',exact:true}).click();
  await page.locator('.opml-close').click();
  if(width===390) {await page.reload(); await page.getByRole('heading',{name:'Import content',exact:true}).waitFor();}
  await page.getByRole('button',{name:'Continue OPML import'}).click();
  await page.getByRole('button',{name:'Cancel import',exact:true}).click();
  await page.locator('.opml-dialog').getByRole('button',{name:'Back',exact:true}).click();
  if(width===390){
   await page.getByRole('switch',{name:'Notification for Preview 0.xml'}).check();
   await page.getByRole('button',{name:'Import 2 podcasts'}).dblclick();
   await page.waitForFunction(()=>[...document.querySelectorAll('.opml-status')].every(e=>e.textContent==='Imported'));
   assert.equal(writes.filter(x=>x.path==='/api/podcasts/import').length,2,'one import per feed');
   assert.deepEqual(writes.filter(x=>x.path==='/api/podcasts/import').map(x=>x.body.visibility),['private','private']);
   assert.equal(writes.filter(x=>x.path.endsWith('/state')).length,1);
  }
  await page.getByRole('button',{name:'Cancel import',exact:true}).click();
  await page.getByRole('button',{name:'Cancel import',exact:true}).click();
  await page.getByRole('button',{name:'Choose OPML'}).waitFor();
  // Independent Updates, missing/false follow state, genuine empty public rails.
  await page.goto(base+'/dashboard/home');
  await page.getByText('Followed update',{exact:true}).waitFor();
  assert.equal(await page.locator('.podwise-home-podcast-rail a').count(),1);
  assert.equal(await page.getByText('Missing follow state',{exact:true}).count(),0);
  assert.equal(await page.locator('.podwise-home-recommendation-rail a').count(),0);
  assert(requests.includes('/api/episodes?state=updates&sort=newest&limit=12'));
  await page.screenshot({path:resolve(output,`home-${width}.png`)});
  if(width===390){
   podcastsFail=true;
   await page.reload();
   await page.getByText('Followed update',{exact:true}).waitFor();
   await page.getByText('Some Home content is temporarily unavailable; available content is still shown.').waitFor();
  }
  assert.deepEqual(errors,[]);
  reports.push({width,geometry,writes: writes.map(x=>x.path),errors});
  await context.close();
 }
 writeFileSync(resolve(output,'report.json'),JSON.stringify(reports,null,2));
 console.log('Import/Home five-width matrix passed',reports.length);
} finally {await browser.close();}
