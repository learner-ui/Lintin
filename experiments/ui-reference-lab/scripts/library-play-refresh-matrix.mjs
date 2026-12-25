#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";

const base = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
if (!["localhost", "127.0.0.1"].includes(new URL(base).hostname)) throw new Error("Local-only test");
const out = resolve("experiments/ui-reference-lab/artifacts", `${Date.now()}-library-play-refresh`);
mkdirSync(out, { recursive: true });
const library = await (await fetch(`${base}/api/episodes?state=all&limit=300`)).json();
const source = [4259, 4260].map(id => {
  const item = library.find(e => e.id === id && e.audio_status === "succeeded");
  if (!item) throw new Error(`Existing real audio fixture ${id} unavailable; no downloads or generated replacements`);
  return item;
});
const media = new Map();
for (const item of source) {
  const response = await fetch(`${base}/api/episodes/${item.id}/audio`);
  assert.equal(response.status, 200);
  const type = response.headers.get("content-type"), body = Buffer.from(await response.arrayBuffer());
  assert.match(type, /^audio\//); assert.ok(body.length > 1000);
  media.set(item.id, { contentType: type, body });
}
const browser = await chromium.launch({ channel: "chrome", headless: true });
const results = [];
try {
  for (const width of (process.env.UI_LAB_WIDTHS || "320,390,768,1024,1440").split(",").map(Number)) {
    const context = await browser.newContext({ viewport:{width,height:width<640?844:900}, hasTouch:width<640,isMobile:width<640,deviceScaleFactor:1 });
    const page = await context.newPage(), writes=[], reads=[], errors=[], unexpected=[];
    const episodes = source.map(e=>({...e, completed:0,starred:0,queued:0,play_position_seconds:0}));
    let queue=[],history=null,delay=120,fail=false;
    await page.addInitScript(()=>localStorage.setItem("shengzhi-locale","en"));
    page.on("pageerror",e=>errors.push(e.message));
    await page.route("**/api/**",async route=>{
      const req=route.request(),url=new URL(req.url()),method=req.method();
      if(url.pathname==="/api/episodes"&&method==="GET"){
        const state=url.searchParams.get("state");
        if(state==="queued") return route.fulfill({json:queue.map(id=>episodes.find(e=>e.id===id))});
        if(state==="history"&&url.searchParams.get("limit")==="1") return route.fulfill({json:history?[episodes.find(e=>e.id===history)]:[]});
        reads.push(state); const shouldFail=fail; fail=false;
        await new Promise(r=>setTimeout(r,delay));
        return route.fulfill(shouldFail?{status:503,json:{detail:"Fixture list unavailable"}}:{json:episodes});
      }
      const state=url.pathname.match(/^\/api\/episodes\/(\d+)\/state$/);
      if(state&&method==="PUT"){
        const id=Number(state[1]),patch=req.postDataJSON(),item=episodes.find(e=>e.id===id);
        writes.push({id,...patch}); Object.assign(item,patch);
        if(patch.played) history=id;
        if(patch.queued===false) queue=queue.filter(e=>e!==id);
        if(patch.queued===true) queue=patch.queue_action==="next"?[id,...queue.filter(e=>e!==id)]:[...queue.filter(e=>e!==id),id];
        return route.fulfill({json:{ok:true}});
      }
      const audio=url.pathname.match(/^\/api\/episodes\/(\d+)\/audio$/);
      if(audio&&method==="GET"&&media.has(Number(audio[1]))) {
        const data=media.get(Number(audio[1])),range=await req.headerValue("range");
        const bounds=range?.match(/^bytes=(\d+)-(\d*)$/);
        if(bounds){const start=Number(bounds[1]),end=Math.min(bounds[2]?Number(bounds[2]):data.body.length-1,data.body.length-1);
          return route.fulfill({status:206,contentType:data.contentType,headers:{"accept-ranges":"bytes","content-range":`bytes ${start}-${end}/${data.body.length}`},body:data.body.subarray(start,end+1)});
        }
        return route.fulfill({...data,headers:{"accept-ranges":"bytes"}});
      }
      if(/\/export\/vtt$/.test(url.pathname)&&method==="GET") return route.fulfill({contentType:"text/vtt",body:"WEBVTT\n\n"});
      if(["/api/lists","/api/clips"].includes(url.pathname)&&method==="GET") return route.fulfill({json:[]});
      unexpected.push(`${method} ${url.pathname}`); return route.fulfill({status:409,json:{detail:"Blocked by isolated fixture"}});
    });
    try {
      await page.goto(`${base}/dashboard/episodes?view=updates`);
      const rows=page.locator(".library-episode-row"),refresh=page.getByRole("button",{name:"Refresh current episode list"});
      await rows.first().waitFor();
      assert.equal(await rows.count(),2);
      const metrics=await refresh.evaluate(b=>{const r=b.getBoundingClientRect(),s=b.querySelector("svg").getBoundingClientRect();return {button:[r.width,r.height],icon:[s.width,s.height],name:b.querySelector("svg").getAttribute("class")};});
      assert.deepEqual(metrics.button,[36,32]);assert.deepEqual(metrics.icon,[16,16]);assert.match(metrics.name,/lucide-refresh-ccw/);
      delay=1200; const count=reads.length;
      await refresh.click();
      assert.equal(await refresh.isDisabled(),true);
      await refresh.evaluate(b=>b.click());
      assert.equal(await rows.count(),2);
      const animation=await refresh.evaluate(b=>({opacity:getComputedStyle(b).opacity,animation:getComputedStyle(b.querySelector("svg")).animation,transform:getComputedStyle(b.querySelector("svg")).transform}));
      assert.equal(animation.opacity,"0.5");assert.match(animation.animation,/1s linear.*infinite.*library-refresh-spin/);
      await page.waitForTimeout(180);
      assert.notEqual(await refresh.locator("svg").evaluate(s=>getComputedStyle(s).transform),animation.transform);
      await page.waitForFunction(()=>!document.querySelector(".library-refresh").disabled);
      assert.equal(reads.length,count+1);assert.equal(writes.length,0);
      fail=true;await refresh.click();await page.getByRole("alert").filter({hasText:"Fixture list unavailable"}).waitFor();
      assert.equal(await rows.count(),2);assert.equal(await refresh.isDisabled(),false);
      episodes[0].completed=1;await refresh.click();await page.waitForFunction(()=>!document.querySelector(".library-refresh").disabled);
      await rows.first().locator('[data-episode-status="read"]').waitFor();
      assert.equal(await page.getByRole("alert").filter({hasText:"Fixture list unavailable"}).count(),0);
      delay=250;await page.getByRole("tab",{name:"Stars",exact:true}).click();
      await page.waitForFunction(()=>!document.querySelector(".library-refresh").disabled);
      const cachedCount=reads.length;
      await page.getByRole("tab",{name:"Updates",exact:true}).click();await page.waitForTimeout(350);
      assert.equal(reads.length,cachedCount);
      delay=700;await refresh.click();await page.getByRole("tab",{name:"Read",exact:true}).click();
      await page.waitForFunction(()=>!document.querySelector(".library-refresh").disabled);
      await page.getByRole("tab",{name:"Updates",exact:true}).click();
      await page.waitForFunction(()=>!document.querySelector(".library-refresh").disabled);
      assert.equal(await rows.count(),2,"cancelled partition must load on reentry");
      await page.emulateMedia({reducedMotion:"reduce"});await refresh.click();
      assert.equal(await refresh.isDisabled(),true);
      assert.equal(await refresh.locator("svg").evaluate(s=>getComputedStyle(s).animationName),"none");
      await page.waitForFunction(()=>!document.querySelector(".library-refresh").disabled);
      await page.emulateMedia({reducedMotion:"no-preference"});
      async function play(index){await rows.nth(index).getByRole("button",{name:/More actions/}).click();await page.getByRole("button",{name:"Play Now",exact:true}).click();}
      async function playing(id){await page.waitForFunction(id=>{const a=document.querySelector("audio");return a?.src.includes(`/${id}/audio`)&&!a.paused&&a.readyState>=2&&Number.isFinite(a.duration)&&a.duration>0&&a.currentTime>0;},id);}
      await play(0);await rows.first().locator('[data-episode-status="queued"]').waitFor();await playing(4259);
      await rows.first().locator('[data-episode-status="listening"]').waitFor();
      await page.locator(".compact-player-cover").click();await page.waitForFunction(()=>document.querySelector("audio").paused);
      assert.equal(await rows.first().locator('[data-episode-status="queued"]').count(),1);
      await page.screenshot({path:resolve(out,`played-paused-${width}.png`)});
      await play(1);await playing(4260);
      await page.waitForTimeout(400);
      assert.deepEqual(queue,[4260,4259]);assert.equal(await rows.locator('[data-episode-status="queued"]').count(),2);
      await page.getByRole("button",{name:"Show queue",exact:true}).click();
      assert.ok((await page.locator('[role="dialog"]').innerText()).includes(episodes[0].title));
      await page.getByRole("button",{name:"Close play queue",exact:true}).click();
      const queueWrites=writes.filter(w=>w.queued).length;
      // A real media ended event, not a fake play() result; only seek the isolated playback.
      await page.evaluate(()=>{const a=document.querySelector("audio");a.currentTime=a.duration-.35;});
      await playing(4259);
      assert.equal(writes.filter(w=>w.queued).length,queueWrites,"automatic advance must not prepend/reorder");
      await Promise.all([
        page.waitForResponse(r=>r.url().endsWith('/4259/state')&&r.request().method()==='PUT'&&'play_position_seconds' in r.request().postDataJSON()&&!r.request().postDataJSON().played),
        page.locator(".compact-player-cover").click(),
      ]);
      await page.waitForFunction(()=>document.querySelector("audio").paused);
      queue=[];episodes.forEach(e=>e.queued=0);
      const beforeReload=writes.length;
      await page.reload();await rows.first().locator('[data-episode-status="queued"]').waitFor();
      await page.waitForFunction(()=>{const a=document.querySelector("audio");return a&&a.readyState>=1;});
      assert.equal(await page.evaluate(()=>document.querySelector("audio").paused),true);
      assert.equal(writes.length,beforeReload,"restoration must not play or mutate queue");
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
      assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[]);
      results.push({width,passed:true,metrics,animation,reads,queueWrites,media:[...media].map(([id,m])=>({id,type:m.contentType,bytes:m.body.length}))});
    }catch(error){results.push({width,passed:false,error:String(error),stack:error.stack,mediaState:await page.locator('audio').first().evaluate(a=>({src:a.currentSrc,time:a.currentTime,duration:a.duration,ready:a.readyState,paused:a.paused,error:a.error?.message})),errors,unexpected,reads,writes});await page.screenshot({path:resolve(out,`failure-${width}.png`)});}
    await context.close();console.log(JSON.stringify(results.at(-1)));
  }
}finally{await browser.close();}
writeFileSync(resolve(out,"report.json"),JSON.stringify(results,null,2));console.log(out);
if(results.some(r=>!r.passed))process.exitCode=1;
