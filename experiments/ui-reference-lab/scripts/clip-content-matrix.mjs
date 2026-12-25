import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync} from 'node:fs';
import {chromium} from 'playwright';

const directory = new URL(`../artifacts/${new Date().toISOString().replaceAll(':','-')}-clip-content/`, import.meta.url);
mkdirSync(directory, {recursive:true});
const browser = await chromium.launch({channel:'chrome',headless:true});
const report=[];
try { for (const width of [320,390,768,1024,1440]) {
  const context=await browser.newContext({viewport:{width,height:900},isMobile:width<768,hasTouch:width<=768,permissions:['clipboard-read','clipboard-write']});
  const page=await context.newPage(); const writes=[];
  const clip={id:'paragraph-fixture',episode_id:1,podcast_id:1,title:'分段片段',episode_title:'源稿分段回归',podcast_title:'测试播客',start_seconds:10,end_seconds:40,created_at:'2026-09-26T00:00:00Z',summary:null,
    paragraph_ids:['0:0','0:0','0:1','1:0'],sentences:[
      {text:'第一句。',speaker:'A',start_seconds:10,end_seconds:15},
      {text:'第二句。',speaker:'A',start_seconds:15,end_seconds:20},
      {text:'这是同一说话人的新段落。',speaker:'A',start_seconds:20,end_seconds:30},
      {text:'This is another section.',speaker:'A',start_seconds:30,end_seconds:40},
    ]};
  await page.route('**/api/**',async route=>{
    const {pathname}=new URL(route.request().url());
    if(route.request().method()!=='GET'){writes.push(pathname);return route.abort();}
    if(pathname==='/api/clips/paragraph-fixture')return route.fulfill({json:clip});
    if(pathname==='/api/clips/paragraph-fixture/summary')return route.fulfill({json:{status:'NOT_STARTED',summary:null}});
    return route.continue();
  });
  try {
    await page.goto('http://127.0.0.1:3000/dashboard/clips/paragraph-fixture');
    await page.getByRole('heading',{name:clip.episode_title,exact:true}).waitFor();
    const anatomy=await page.locator('header').filter({has:page.getByRole('heading',{name:clip.episode_title,exact:true})}).evaluate(e=>{const badge=e.querySelector('i'),icon=badge.querySelector('svg');return {badge:badge.getBoundingClientRect().width,icon:icon.getBoundingClientRect().width,calendar:e.querySelectorAll('.lucide-calendar').length,scissors:e.querySelectorAll('.lucide-scissors').length};});
    assert.deepEqual(anatomy,{badge:32,icon:16,calendar:1,scissors:2});
    assert.equal(await page.getByRole('button',{name:'播放',exact:true}).locator('.lucide-circle-play').count(),1);
    assert.equal(await page.getByRole('button',{name:'导出',exact:true}).locator('.lucide-send').count(),1);
    const section=page.locator('section').filter({has:page.getByRole('heading',{name:'内容',exact:true})});
    await section.getByText('第一句。第二句。',{exact:true}).waitFor();
    assert.deepEqual(await section.locator('p').allTextContents(),['第一句。第二句。','这是同一说话人的新段落。','This is another section.']);
    const geometry=await section.evaluate(e=>{
      const ps=[...e.querySelectorAll('p')],s=getComputedStyle(ps[0]);
      return {font:s.fontSize,line:s.lineHeight,gap:ps[1].getBoundingClientRect().top-ps[0].getBoundingClientRect().bottom,overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth};
    });
    assert.equal(geometry.font,'16px');assert.equal(geometry.line,'28px');assert.equal(geometry.gap,16);assert.equal(geometry.overflow,false);
    await page.getByRole('button',{name:'导出',exact:true}).click();
    await page.getByRole('menuitem',{name:'Markdown',exact:true}).click();
    await page.getByRole('status').filter({hasText:'已复制'}).waitFor();
    assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'# 分段片段\n\n源稿分段回归\n\n第一句。第二句。\n\n这是同一说话人的新段落。\n\nThis is another section.');
    await page.reload();await section.getByText('第一句。第二句。',{exact:true}).waitFor();assert.equal(await section.locator('p').count(),3);
    await page.screenshot({path:new URL(`${width}.png`,directory).pathname});
    assert.deepEqual(writes,[]);report.push({width,geometry,passed:true});
  } catch(error){report.push({width,passed:false,error:String(error)});}
  await context.close();
}} finally {await browser.close();writeFileSync(new URL('report.json',directory),JSON.stringify(report,null,2));}
console.log(directory.pathname,report);if(report.some(item=>!item.passed))process.exitCode=1;
