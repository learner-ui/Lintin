import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { writeFileSync } from 'node:fs';
const report = [];
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {});
  try {
    for (const width of [320, 390, 768, 1024, 1440]) {
      const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: width < 1024, hasTouch: true });
      const page = await context.newPage();
      const errors = []; page.on('pageerror', error => errors.push(String(error)));
      await page.goto('http://127.0.0.1:5174/tests/fixtures/video-surface.html');
      await page.waitForFunction(() => typeof window.geometry === 'function');
      const initial = await page.evaluate(() => window.geometry());
      assert.equal(initial.visible, true); assert.equal(initial.viewportWidth, width);
      assert.equal(initial.width, width - 20); assert.equal(initial.clipHeight, 220); assert.equal(initial.radius, 12);
      await page.locator('#scroll').evaluate(el => { el.scrollTop = 200; });
      await page.waitForFunction(() => window.geometry().y === -80 && window.geometry().visible);
      const scrolled = await page.evaluate(() => window.geometry());
      assert.equal(scrolled.visible, true); assert.equal(scrolled.y, -80); assert.equal(scrolled.clipY, 20); assert.equal(scrolled.clipHeight, 140);
      await page.locator('#overlay').evaluate(el => { el.style.display = 'block'; });
      assert.equal(await page.evaluate(() => window.geometry().visible), false, 'native video must not cover a DOM dialog/scrim');
      await page.locator('#overlay').evaluate(el => { el.style.display = 'none'; });
      await page.locator('#round').evaluate(el => { el.setAttribute('aria-hidden', 'true'); });
      assert.equal(await page.evaluate(() => window.geometry().visible), false);
      await page.locator('#round').evaluate(el => { el.removeAttribute('aria-hidden'); });
      await page.locator('#scroll').evaluate(el => { el.scrollTop = 500; });
      assert.equal(await page.evaluate(() => window.geometry().visible), false, 'fully scrolled away');
      await page.locator('#scroll').evaluate(el => { el.scrollTop = 0; });
      await page.locator('#video').evaluate(el => { el.dataset.state = 'error'; });
      assert.equal(await page.evaluate(() => window.geometry().visible), false, 'native layer must not cover retry UI');
      assert.deepEqual(errors, []);
      report.push({ engine: engine.name(), width, initial, scrolled, occlusion: true, hidden: true, error: true });
      await context.close();
    }
  } finally { await browser.close(); }
}
writeFileSync('/tmp/lintin-native-video-geometry.json', JSON.stringify(report, null, 2));
console.log(`${report.length} native video geometry scenarios passed`);
