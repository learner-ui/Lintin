import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';

const folder = new URL('../artifacts/20261006-home-popular/', import.meta.url);
mkdirSync(folder, { recursive: true });
const report = [];
const env = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch({ env, ...(engine === chromium ? { channel: 'chrome' } : {}) });
  try {
    for (const width of [320, 390, 768, 1024, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: true, isMobile: width < 768 });
      await page.goto('http://127.0.0.1:5174/tests/fixtures/player-cover-motion.html');
      await page.locator('.compact-player-cover-art').waitFor();
      await page.waitForTimeout(500);
      const running = await page.evaluate(async () => {
        const node = document.querySelector('.compact-player-cover-art'), animation = node.getAnimations()[0];
        let mutations = 0;
        const observer = new MutationObserver(records => { mutations += records.length; });
        observer.observe(node, { attributes: true, childList: true });
        const start = performance.now(), initial = animation.currentTime, gaps = []; let last = start;
        while (performance.now() - start < 3000) {
          await new Promise(resolve => requestAnimationFrame(resolve));
          const now = performance.now(); gaps.push(now - last); last = now;
          if (node !== document.querySelector('.compact-player-cover-art') || animation !== node.getAnimations()[0]) throw Error('Cover/animation replaced during clock updates');
        }
        observer.disconnect(); gaps.sort((a, b) => a - b);
        window.motionAnimation = animation;
        return { mutations, elapsed: animation.currentTime - initial, frames: gaps.length, p95MS: gaps[Math.floor(gaps.length * .95)], willChange: getComputedStyle(node).willChange };
      });
      assert.equal(running.mutations, 0); assert.ok(running.elapsed > 2800); assert.equal(running.willChange, 'transform');
      await page.getByRole('button', { name: 'Pause', exact: true }).click();
      await page.waitForTimeout(150);
      const paused = await page.evaluate(() => ({ time: window.motionAnimation.currentTime, state: window.motionAnimation.playState, matrix: getComputedStyle(document.querySelector('.compact-player-cover-art')).transform }));
      await page.waitForTimeout(350);
      assert.equal(await page.evaluate(() => window.motionAnimation.currentTime), paused.time);
      assert.equal(paused.state, 'paused'); assert.notEqual(paused.matrix, 'none');
      await page.getByRole('button', { name: 'Play', exact: true }).click();
      await page.waitForTimeout(250);
      assert.ok(await page.evaluate(t => window.motionAnimation.currentTime > t && window.motionAnimation === document.querySelector('.compact-player-cover-art').getAnimations()[0], paused.time));
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.equal(await page.locator('.compact-player-cover-art').evaluate(n => getComputedStyle(n).animationName), 'none');
      report.push({ engine: engine.name(), width, ...running, pauseResume: true, reducedMotion: true });
      await page.close();
    }
  } finally { await browser.close(); }
}
writeFileSync(new URL('player-motion-report.json', folder), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
