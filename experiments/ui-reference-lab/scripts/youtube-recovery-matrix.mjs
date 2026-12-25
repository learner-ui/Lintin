import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";

const base = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(base).hostname));
const output = new URL(`../artifacts/${new Date().toISOString().replace(/[:.]/g, "-")}-youtube-recovery/`, import.meta.url);
mkdirSync(output, { recursive: true });
const fixture = await (await fetch(`${base}/api/episodes/640`)).json();
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const results = [];

// The real API replaces its mount node; an append-only stub misses lifecycle bugs.
const apiFixture = `
window.YT = { PlayerState: {ENDED:0,PLAYING:1,PAUSED:2}, Player: class {
 constructor(node, options) {
  this.options=options; this.time=0; this.started=0; this.playing=false;
  this.frame=document.createElement('iframe'); this.frame.src='about:blank';
  node.replaceWith(this.frame); window.testPlayer=this;
  if (!window.suppressReady) setTimeout(()=>options.events.onReady({target:this,data:5}), 40);
 }
 getDuration(){return 1000;}
 getCurrentTime(){return this.time+(this.playing?(performance.now()-this.started)/1000:0);}
 playVideo(){
  if(window.blockPlay){this.options.events.onAutoplayBlocked();return;}
  this.time=this.getCurrentTime();this.started=performance.now();this.playing=true;
  this.options.events.onStateChange({target:this,data:1});
 }
 pauseVideo(){this.time=this.getCurrentTime();this.playing=false;this.options.events.onStateChange({target:this,data:2});}
 seekTo(time){this.time=time;this.started=performance.now();}
 destroy(){this.playing=false;this.frame.remove();}
}};
window.onYouTubeIframeAPIReady?.();`;

try {
  for (const width of process.env.UI_LAB_WIDTH ? [Number(process.env.UI_LAB_WIDTH)] : [320,390,768,1024,1440]) {
    const context = await browser.newContext({ viewport:{width,height:900}, isMobile:width<1024, hasTouch:width<1024 });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const errors=[];
    page.on("pageerror", e=>errors.push(e.message));
    let scripts=0;
    await page.addInitScript(()=>{
      localStorage.setItem("shengzhi-locale","zh");
      window.blockPlay=true;
      const original=window.setTimeout.bind(window);
      window.setTimeout=(handler,delay,...args)=>original(handler,delay===30000?300:delay,...args);
    });
    await page.route("**/*", async route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.href==="https://www.youtube.com/iframe_api") {
        scripts++;
        if(scripts===1) return route.abort("failed");
        return route.fulfill({contentType:"text/javascript",body:apiFixture});
      }
      if(url.origin!==new URL(base).origin) return route.abort();
      if(request.method()!=="GET") return route.fulfill({json:fixture.state});
      if(url.pathname==="/api/episodes/640") return route.fulfill({json:fixture});
      if(url.pathname==="/api/episodes" && ["history","queued"].includes(url.searchParams.get("state"))) return route.fulfill({json:[]});
      return route.continue();
    });
    try {
      await page.goto(`${base}/dashboard/episodes/640`);
      assert.equal(await page.locator(".episode-youtube-source").innerText(), "");
      assert.equal(await page.locator(".episode-youtube-source").getAttribute("aria-label"), "YouTube");
      await page.locator(".episode-primary-actions .play-button").click();
      const frame=page.locator(".youtube-player-frame");
      await page.getByRole("button",{name:"重试",exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('.youtube-player-frame')?.dataset.state==='ready');
      assert.equal(scripts,2,"script error must permit a new request");
      // Blocking must reflect the actual player, not the optimistic play intent.
      await page.locator(".global-player .compact-player-cover").click();
      await page.getByRole("button",{name:"点击播放视频",exact:true}).waitFor();
      await page.evaluate(()=>{window.blockPlay=false;});
      await page.getByRole("button",{name:"点击播放视频",exact:true}).click();
      await page.waitForFunction(()=>window.testPlayer.playing);
      const before=await page.evaluate(()=>window.testPlayer.getCurrentTime());
      await page.waitForTimeout(350);
      assert.ok(await page.evaluate(()=>window.testPlayer.getCurrentTime())>before);
      await page.getByRole("button",{name:"隐藏视频",exact:true}).click();
      assert.ok(await page.evaluate(()=>window.testPlayer.playing));
      await page.getByRole("button",{name:"显示视频",exact:true}).click();
      // Failed iframe readiness is distinct from a failed script download.
      await page.evaluate(()=>{window.suppressReady=true;window.testPlayer.options.events.onError();});
      await page.getByRole("button",{name:"重试",exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('.youtube-player-frame')?.dataset.state==='error');
      const old=await page.evaluate(()=>{window.retiredPlayer=window.testPlayer;window.suppressReady=false;return window.testPlayer.getCurrentTime();});
      assert.ok(Number.isFinite(old));
      await page.getByRole("button",{name:"重试",exact:true}).click();
      await page.waitForFunction(()=>document.querySelector('.youtube-player-frame')?.dataset.state==='ready');
      await page.evaluate(()=>window.retiredPlayer.options.events.onError());
      assert.equal(await frame.getAttribute("data-state"),"ready","late destroyed-player callback must be ignored");
      assert.equal(await frame.locator("iframe").count(),1);
      const geometry=await frame.boundingBox();
      assert.ok(geometry.width>0 && geometry.width<=width);
      assert.deepEqual(errors,[]);
      await page.screenshot({path:new URL(`${width}.png`,output).pathname});
      results.push({width,passed:true,scripts,geometry});
    } catch(error) { results.push({width,passed:false,error:String(error),errors}); }
    finally { console.log(JSON.stringify(results.at(-1))); await context.close(); }
  }
} finally { await browser.close(); }
writeFileSync(new URL("results.json",output),JSON.stringify(results,null,2));
console.log(JSON.stringify({output:output.pathname,results},null,2));
if(results.some(r=>!r.passed)) process.exitCode=1;
