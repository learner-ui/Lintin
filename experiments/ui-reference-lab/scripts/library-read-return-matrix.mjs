import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { mindmapFixtureDetail } from "./mindmap-browser-fixture.mjs";

const base = process.env.UI_LAB_BASE_URL || "http://127.0.0.1:3000";
if (!["localhost", "127.0.0.1"].includes(new URL(base).hostname)) throw Error("Local fixture only");
const out = resolve("experiments/ui-reference-lab/artifacts", `${Date.now()}-library-read-return`);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const results = [];
const scrollTop = (page) => page.evaluate(() => document.querySelector(".library-scrollarea")?.scrollTop ?? window.scrollY);
const scrollTo = (page, top) => page.evaluate((nextTop) => {
  const target = document.querySelector(".library-scrollarea");
  if (target) target.scrollTo({ top: nextTop, behavior: "auto" });
  else window.scrollTo(0, nextTop);
}, top);
for (const width of [320,390,768,1024,1440]) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: width < 640, hasTouch: width < 640 });
  await context.addInitScript(() => localStorage.setItem("shengzhi-locale", "en"));
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const writes = [], errors = [], unexpected = [];
  page.on("pageerror", error => errors.push(String(error)));
  const episodes = Array.from({ length: 60 }, (_, i) => ({
    id: 98000+i, podcast_id: 1, title: `Episode ${i} reading fixture`, podcast_title: "Local reading test",
    description: "This is an isolated reading and return-position fixture. ".repeat(8),
    published_at: "2026-09-12T00:00:00Z", duration_seconds: 1200,
    transcript_status: "succeeded", workspace_ready: i % 2 === 0,
    is_read: i === 2 ? 1 : 0, completed: 1, starred: 0, queued: 0, play_position_seconds: 83,
  }));
  await page.route(url => ["http:","https:"].includes(url.protocol) && url.origin !== new URL(base).origin, route => route.abort());
  await page.route("**/api/**", async route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    const m = path.match(/^\/api\/episodes\/(\d+)(?:\/(\w+))?$/);
    const episode = m && episodes.find(e => e.id === Number(m[1]));
    if (path === "/api/episodes") {
      await new Promise(resolve => setTimeout(resolve, 250));
      const state = url.searchParams.get("state");
      return route.fulfill({ json: state === "queued" || state === "history" ? [] : state === "read" ? episodes.filter(e => e.is_read) : episodes });
    }
    if (episode && m[2] === "state" && req.method() === "PUT") {
      const payload = req.postDataJSON(); writes.push({ id: episode.id, ...payload });
      if (episode.id === 98004 && payload.is_read === true) return route.fulfill({ status: 503, json: { detail: "Read fixture failure" } });
      for (const [key,value] of Object.entries(payload)) episode[key] = typeof value === "boolean" ? Number(value) : value;
      return route.fulfill({ json: { ...episode } });
    }
    if (episode && !m[2]) return route.fulfill({ json: {
      ...structuredClone(mindmapFixtureDetail), title: episode.title,
      episode: { ...mindmapFixtureDetail.episode, ...episode, podcast_image_url: null },
      state: { ...mindmapFixtureDetail.state, ...episode },
      quality: { ...mindmapFixtureDetail.quality, workspace_ready: episode.workspace_ready },
      related: [], media: { kind: "audio", source_url: null, youtube_video_id: null },
    } });
    if (episode && ["related","translations"].includes(m[2])) return route.fulfill({ json: [] });
    if (episode && m[2] === "processing") return route.fulfill({ json: null });
    if (["/api/lists","/api/clips","/api/ai/providers","/api/asr/providers"].includes(path)) return route.fulfill({ json: [] });
    unexpected.push(`${req.method()} ${path}`);
    return route.fulfill({ status: 409, json: { detail: "Blocked by local fixture" } });
  });
  try {
    await page.goto(`${base}/dashboard/episodes?view=updates`);
    const rows = page.locator(".library-episode-row");
    await rows.first().waitFor();
    assert.equal(await rows.first().locator('[data-episode-status="read"]').count(),0);
    await rows.nth(2).getByRole("button",{name:/More actions/}).click();
    const motion = await page.getByRole("dialog").evaluate(d=>d.getAnimations().map(a=>({duration:a.effect.getTiming().duration, frames:a.effect.getKeyframes()})));
    assert.equal(motion[0].duration,width < 1024 ? 500 : 200);
    assert.match(motion[0].frames[0].transform,width < 1024 ? /translateY\(100%\)/ : /scale\(0.95\)/);
    await page.getByRole("dialog").evaluate(async d=>{ await Promise.all(d.getAnimations().map(a=>a.finished)); });
    assert.equal(await page.getByRole("button",{name:"Export",exact:true}).count(),1);
    assert.equal(await page.getByRole("link",{name:"AI Process",exact:true}).count(),0);
    const menu = await page.getByRole("dialog").boundingBox();
    const unread = await page.getByRole("button",{name:"Mark Unread",exact:true}).boundingBox();
    assert.equal(unread.height,40);
    assert.ok(menu.x >= 0 && menu.x+menu.width <= width+1 && menu.y+menu.height <= 845);
    await page.screenshot({path:resolve(out,`${width}-read-menu.png`)});
    await page.getByRole("button",{name:"Mark Unread",exact:true}).click();
    await page.locator(".library-episode-control-layer").waitFor({state:"hidden"});
    await page.waitForFunction(() => !document.querySelector('[data-episode-status="read"]'));
    assert.equal(episodes[2].completed,1); assert.equal(episodes[2].play_position_seconds,83);
    await rows.first().getByRole("button",{name:/More actions/}).click();
    assert.equal(await page.getByRole("button",{name:"Mark Unread",exact:true}).count(),0);
    await page.getByRole("button",{name:"Export",exact:true}).click();
    await page.locator(".library-episode-control-layer").waitFor({state:"hidden"});
    await page.locator(".episode-export-dialog").waitFor();
    assert.equal(await page.locator(".episode-export-backdrop").evaluate(e=>getComputedStyle(e).position),"fixed");
    assert.ok((await page.locator(".episode-export-dialog").boundingBox()).width <= width);
    await page.keyboard.press("Escape");
    await page.locator(".episode-export-dialog").waitFor({state:"hidden"});
    await rows.nth(1).getByRole("button",{name:/More actions/}).click();
    assert.equal(await page.getByRole("button",{name:"Export",exact:true}).count(),0);
    assert.equal(await page.getByRole("button",{name:"Mark Unread",exact:true}).count(),0);
    await page.getByRole("link",{name:"AI Process",exact:true}).click();
    await page.waitForURL("**/episodes/98001");
    await page.locator("h1").waitFor();
    await page.waitForTimeout(500);
    assert.equal(writes.filter(w=>w.id===98001).length,0);
    await page.goBack();
    await rows.first().waitFor();
    await page.getByRole("button",{name:"Load more",exact:true}).click();
    assert.equal(await rows.count(),48);
    const target = rows.nth(30);
    const desiredTop = await target.evaluate(e => (document.querySelector(".library-scrollarea")?.scrollTop ?? window.scrollY) + e.getBoundingClientRect().top - 180);
    await scrollTo(page, desiredTop);
    const before = await target.locator(".library-episode-main").evaluate(e=>({y:document.querySelector(".library-scrollarea")?.scrollTop ?? window.scrollY,offset:e.getBoundingClientRect().top}));
    await target.locator("h3").click();
    await page.waitForURL("**/episodes/98030");
    await page.waitForFunction(() => document.querySelector("h1")?.textContent?.includes("Episode 30"));
    await page.waitForTimeout(500);
    assert.equal(writes.filter(w=>w.id===98030 && w.is_read===true).length,1);
    await page.getByRole("button",{name:"Back",exact:true}).click();
    await rows.nth(30).waitFor();
    await page.waitForTimeout(400);
    assert.equal(await rows.count(),48);
    const after = await rows.nth(30).locator(".library-episode-main").evaluate(e=>({y:document.querySelector(".library-scrollarea")?.scrollTop ?? window.scrollY,offset:e.getBoundingClientRect().top}));
    assert.ok(Math.abs(before.offset-after.offset)<=2,JSON.stringify({before,after}));
    assert.equal(await rows.nth(30).locator('[data-episode-status="read"]').count(),1);
    await rows.nth(30).locator("h3").click();
    await page.waitForURL("**/episodes/98030");
    await page.getByRole("button",{name:"More actions",exact:true}).click();
    await page.getByRole("menuitem",{name:"Mark Unread",exact:true}).click();
    await page.waitForTimeout(500);
    assert.equal(episodes[30].is_read,0); assert.equal(episodes[30].completed,1); assert.equal(episodes[30].play_position_seconds,83);
    await page.goBack();
    await rows.nth(30).waitFor();
    assert.equal(await rows.nth(30).locator('[data-episode-status="read"]').count(),0);
    await page.getByRole("tab",{name:"Read",exact:true}).click();
    await page.getByText("No episodes here yet",{exact:true}).waitFor();
    await page.getByRole("tab",{name:"Stars",exact:true}).click();
    await rows.first().waitFor();
    await page.getByRole("textbox",{name:"Name",exact:true}).fill("Episode 30");
    await page.getByRole("button",{name:"Submit search",exact:true}).click();
    assert.equal(await rows.count(),1);
    await page.getByRole("textbox",{name:"Name",exact:true}).fill("Unsubmitted draft");
    await rows.first().locator("h3").click();
    await page.waitForURL("**/episodes/98030");
    await page.waitForTimeout(300);
    await page.goBack();
    await rows.first().waitFor();
    assert.equal(await rows.count(),1);
    assert.equal(await page.getByRole("textbox",{name:"Name",exact:true}).inputValue(),"Unsubmitted draft");
    await page.getByRole("tab",{name:"Updates",exact:true}).click();
    await rows.first().waitFor();
    await page.getByRole("combobox",{name:"Filter",exact:true}).click();
    await page.getByRole("option",{name:"Ready",exact:true}).click();
    await page.getByRole("button",{name:"Load more",exact:true}).click();
    assert.equal(await rows.count(),30);
    await rows.last().locator("h3").click();
    await page.waitForURL("**/episodes/98058");
    await page.waitForTimeout(300);
    await page.goBack();
    await rows.last().waitFor();
    await page.waitForTimeout(300);
    assert.equal(await rows.count(),30);
    assert.match(await page.getByRole("combobox",{name:"Filter",exact:true}).innerText(),/Ready/);
    // A fresh entry must not inherit a prior entry's filter/page/scroll.
    await page.goto(`${base}/dashboard/episodes?view=updates`);
    await rows.first().waitFor();
    assert.equal(await rows.count(),24);
    assert.equal(await scrollTop(page),0);
    await rows.nth(4).locator("h3").click();
    await page.getByText("Read fixture failure",{exact:true}).waitFor();
    assert.equal(episodes[4].is_read,0);
    await page.getByRole("button",{name:"More actions",exact:true}).click();
    assert.equal(await page.getByRole("menuitem",{name:"Mark Unread",exact:true}).count(),0);
    await page.keyboard.press("Escape");
    await page.goto(`${base}/dashboard/episodes?view=updates`);
    await rows.first().waitFor();
    await page.emulateMedia({reducedMotion:"reduce"});
    await rows.first().getByRole("button",{name:/More actions/}).click();
    assert.equal(await page.getByRole("dialog").evaluate(d=>getComputedStyle(d).animationName),"none");
    assert.deepEqual(errors,[]); assert.deepEqual(unexpected,[]);
    results.push({width,passed:true,before,after,menu,writes});
  } catch(error) { results.push({width,passed:false,error:String(error),errors,unexpected,writes}); }
  console.log(JSON.stringify(results.at(-1)));
  await context.close();
}
await browser.close();
writeFileSync(resolve(out,"report.json"),JSON.stringify(results,null,2));
console.log(out);
if(results.some(r=>!r.passed))process.exitCode=1;
