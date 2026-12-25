import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const artifacts = new URL('../artifacts/', import.meta.url);
const out = new URL(`${new Date().toISOString().replaceAll(':', '-')}-mobile-shell/`, artifacts);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 768, hasTouch: width <= 768, colorScheme: 'light' });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    try {
      await page.goto('http://127.0.0.1:5174/tests/fixtures/shared-shell.html');
      await page.locator('.app-shell').waitFor();
      await page.evaluate(() => document.fonts.ready);
      const geometry = await page.evaluate(() => [...document.querySelectorAll('.sidebar,.topbar,.page-frame,.mobile-nav,.mobile-nav a')].map(el => {
        const rect = el.getBoundingClientRect(); const style = getComputedStyle(el);
        return { selector: el.className, x: rect.x, y: rect.y, width: rect.width, height: rect.height,
          display: style.display, font: style.fontSize, line: style.lineHeight,
          transition: style.transition, background: style.backgroundColor };
      }));
      const text = readFileSync(new URL(`2026-09-26T13-49-20-shared-shell/web-before-${width}.txt`, artifacts), 'utf8');
      const baseline = JSON.parse(text.match(/```json\s*([\s\S]*?)```/)[1]);
      assert.equal(geometry.length, baseline.nodes.length);
      for (let i = 0; i < geometry.length; i++) {
        for (const key of Object.keys(geometry[i])) {
          // Content differs deliberately; all surrounding shell geometry must match.
          if (key === 'height' && geometry[i].selector === 'page-frame') continue;
          const actual = geometry[i][key]; const expected = baseline.nodes[i][key];
          if (typeof actual === 'number') assert.ok(Math.abs(actual - expected) < 0.6, `${width} ${geometry[i].selector}.${key}: ${actual} != ${expected}`);
          else assert.equal(actual, expected, `${width} ${geometry[i].selector}.${key}`);
        }
      }
      const nav = page.locator(width < 1024 ? '.mobile-nav' : '.side-nav');
      assert.equal(await nav.locator('.active').getAttribute('href'), '#/dashboard/episodes');
      const motion = await page.evaluate(async () => {
        const scroller = document.querySelector('.library-scrollarea');
        const button = document.querySelector('.dashboard-go-top');
        const read = () => ({ time: performance.now(), opacity: Number(getComputedStyle(button).opacity), transform: getComputedStyle(button).transform });
        const before = read(); const frames = [];
        scroller.scrollTo({ top: 180, behavior: 'instant' });
        const start = performance.now();
        while (performance.now() - start < 400) { await new Promise(requestAnimationFrame); frames.push(read()); }
        const transition = getComputedStyle(button).transition;
        button.click();
        await new Promise(resolve => setTimeout(resolve, 650));
        return { before, frames, transition, returned: read(), scrollTop: scroller.scrollTop };
      });
      assert.equal(motion.before.opacity, 0);
      assert.ok(motion.frames.some(frame => frame.opacity > 0 && frame.opacity < 1), 'observe real intermediate animation frames');
      assert.equal(motion.frames.at(-1).opacity, 1);
      assert.equal(motion.frames.at(-1).transform, 'matrix(1, 0, 0, 1, 0, 0)');
      assert.match(motion.transition, /opacity 0.15s cubic-bezier\(0.4, 0, 0.2, 1\)/);
      assert.equal(motion.returned.opacity, 0); assert.equal(motion.scrollTop, 0);
      await nav.locator('a').first().click();
      await page.locator('[data-testid="route"]').filter({ hasText: '/dashboard/home' }).waitFor();
      assert.equal(await nav.locator('.active').getAttribute('href'), '#/dashboard/home');
      await page.goBack();
      await page.locator('.library-index-shell').waitFor();
      assert.equal(await nav.locator('.active').getAttribute('href'), '#/dashboard/episodes');
      if (width >= 1024) {
        await page.locator('.sidebar-help').click();
        await page.getByRole('dialog').waitFor();
        await page.keyboard.press('Escape');
        await page.getByRole('dialog').waitFor({ state: 'detached' });
        assert.equal(await page.locator('.sidebar-help').evaluate(el => el === document.activeElement), true);
        await page.locator('.sidebar-help').click();
        await page.locator('.sidebar-help-backdrop').click({ position: { x: 4, y: 4 } });
        await page.getByRole('dialog').waitFor({ state: 'detached' });
        await page.getByRole('tab', { name: '深色主题', exact: true }).click();
        await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
        await page.getByRole('tab', { name: '浅色主题', exact: true }).click();
        await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
        await page.locator('.topbar-hotkeys').click();
        assert.equal(await page.evaluate(() => document.documentElement.dataset.hotkeysRequested), 'true');
      }
      await page.locator('.topbar-add-content').click();
      await page.locator('[data-testid="route"]').filter({ hasText: '/dashboard/new' }).waitFor();
      await page.getByRole('button', { name: '返回', exact: true }).click();
      await page.locator('.library-index-shell').waitFor();
      const viewport = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth, visual: visualViewport.width }));
      assert.equal(viewport.client, width); assert.equal(viewport.scroll, width); assert.equal(viewport.visual, width);
      await page.screenshot({ path: new URL(`${width}.png`, out).pathname });
      assert.deepEqual(errors, []);
      results.push({ width, pass: true, geometry, viewport, motion });
    } catch (error) {
      results.push({ width, pass: false, error: String(error), errors });
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
writeFileSync(new URL('report.json', out), JSON.stringify(results, null, 2));
console.log(new URL('report.json', out).pathname);
console.log(results.map(({ width, pass, error }) => ({ width, pass, error })));
if (results.some(result => !result.pass)) process.exitCode = 1;
