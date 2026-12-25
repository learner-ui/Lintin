import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { nativeFixture } from './mobile-episode-fixture.mjs';
import { createEpisodeRouteCssFixture, createEpisodeRouteCssAudit, installEpisodeRouteCssFixtureRoutes } from './episode-route-css-fixture.mjs';

const out = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-shownotes/', import.meta.url);
mkdirSync(out, { recursive: true });
const corpus = JSON.parse(readFileSync(new URL('../../../apps/mobile/tests/fixtures/shownotes-contract.json', import.meta.url)));
const chapter = corpus.cases.find(row => row.name === 'chapters');
const prose = corpus.cases.find(row => row.name.startsWith('test_show_notes_html_preserves'));
const fixture = createEpisodeRouteCssFixture(); const id = fixture.ids.unprocessed;
const source = chapter.source + prose.source;
fixture.unprocessed.title = '节目说明与章节';
Object.assign(fixture.unprocessed.episode, { title: fixture.unprocessed.title, description: source, description_html: chapter.expected + prose.expected, duration_seconds: 600 });
function measure() {
  const root = document.querySelector('.shownotes'), origin = root.getBoundingClientRect();
  return [root, ...root.querySelectorAll('*')].map(node => { const r = node.getBoundingClientRect(), s = getComputedStyle(node); return {
    tag: node.tagName, text: node.children.length ? null : node.textContent, class: node.getAttribute('class'),
    x: r.width || r.height ? r.x - origin.x : 0, y: r.width || r.height ? r.y - origin.y : 0, width: r.width, height: r.height,
    font: s.font, color: s.color, display: s.display, gap: s.gap, padding: s.padding,
  }; });
}
const browser = await chromium.launch({ channel: 'chrome', headless: true }); const results = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 768, hasTouch: width <= 768 });
    try {
      const web = await context.newPage(); const audit = createEpisodeRouteCssAudit();
      await installEpisodeRouteCssFixtureRoutes(web, fixture, audit, 'http://127.0.0.1:3419');
      await web.goto(`http://127.0.0.1:3419/dashboard/episodes/${id}`); await web.locator('.shownotes-timestamp').first().waitFor();
      await web.evaluate(() => document.fonts.ready);
      const mobile = await context.newPage(); const errors = [];mobile.on('pageerror',e=>errors.push(String(e)));
      await mobile.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
      await nativeFixture(mobile, { id, title: fixture.unprocessed.title, description: source });
      await mobile.goto(`http://127.0.0.1:5174/#/dashboard/episodes/${id}`);await mobile.locator('.shownotes-timestamp').first().waitFor();
      await mobile.evaluate(() => document.fonts.ready);
      await web.waitForFunction(() => [...document.querySelectorAll('.shownotes img')].every(i=>i.hidden));
      await mobile.waitForFunction(() => [...document.querySelectorAll('.shownotes img')].every(i=>i.hidden));
      // A chapter cue split across inline markup must not leave empty shells, even when the enhancer effect re-runs (StrictMode).
      const shells = page => page.evaluate(() => document.querySelectorAll('.shownotes-prose :is(strong,b,em,i,u,span):empty').length);
      assert.equal(await shells(web), 0); assert.equal(await shells(mobile), 0);
      const expected=await web.evaluate(measure), actual=await mobile.evaluate(measure);assert.equal(actual.length,expected.length);let delta=0;
      for(let i=0;i<actual.length;i++)for(const key of Object.keys(actual[i])) {
        if(typeof actual[i][key]==='number'){const d=Math.abs(actual[i][key]-expected[i][key]);delta=Math.max(delta,d);assert.ok(d<0.6,`${i}.${key}: ${actual[i][key]} / ${expected[i][key]}`);}
        else assert.equal(actual[i][key],expected[i][key],`${i}.${key}`);
      }
      assert.equal(await mobile.locator('.shownotes-timestamp').count(),2);
      await mobile.locator('.shownotes-timestamp').nth(1).click();
      const calls=await mobile.evaluate(()=>window.episodeTest.calls.filter(c=>c.method==='playEpisode'));
      assert.equal(calls.length,1);assert.equal(calls[0].options.episodeID,id);assert.equal(calls[0].options.startAt,80);
      // Player snapshots must not replace the enhanced prose or lose focus.
      await mobile.locator('.shownotes-timestamp').first().focus();
      await mobile.locator('.episode-actions .play-button').evaluate(button=>button.click());
      assert.equal(await mobile.locator('.shownotes-timestamp').first().evaluate(n=>n===document.activeElement),true);
      const links=await mobile.locator('.shownotes a').evaluateAll(nodes=>nodes.map(n=>({href:n.getAttribute('href'),target:n.target,rel:n.rel})));
      assert.ok(links.every(n=>/^https?:/.test(n.href)&&n.target==='_blank'&&n.rel==='noreferrer noopener'));
      assert.equal(await mobile.locator('.shownotes script,.shownotes [onclick],.shownotes [onerror],audio,video').count(),0);
      assert.deepEqual(errors,[]);
      await mobile.locator('.shownotes').screenshot({path:new URL(`shownotes-${width}.png`,out).pathname});
      results.push({width,passed:true,nodes:actual.length,maxGeometryDelta:delta,chapterSeconds:80,links:links.length});console.log('PASS',width);
    }catch(error){results.push({width,passed:false,error:String(error)});console.error('FAIL',width,error);}
    finally {await context.close();writeFileSync(new URL('report.json',out),JSON.stringify(results,null,2));}
  }
}finally{await browser.close();}
if(results.some(r=>!r.passed))process.exitCode=1;
console.log(out.pathname);
