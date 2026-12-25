import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium, webkit } from 'playwright';

const engine = process.env.LINTIN_UI_ENGINE === 'webkit' ? 'webkit' : 'chromium';
const folder = new URL(`../artifacts/${new Date().toISOString().replaceAll(':', '-')}-list-keyboard-${engine}/`, import.meta.url);
mkdirSync(folder, { recursive: true });
const browser = await (engine === 'webkit' ? webkit.launch() : chromium.launch({ channel: 'chrome' }));
const report = [];
try {
  for (const width of [320, 390, 440, 768, 1024, 1440]) {
    const height = width === 320 ? 720 : width === 390 ? 844 : width === 440 ? 956 : 900;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 1024, isMobile: width < 1024 });
    await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.addInitScript(() => {
      window.keyboardModes = [];
      window.CapacitorCustomPlatform = { name: 'ios' };
      window.Capacitor = {
        PluginHeaders: [{ name: 'Keyboard', methods: [{ name: 'setResizeMode', rtype: 'promise' }] }],
        nativePromise: async (_, method, options) => { if (method === 'setResizeMode') window.keyboardModes.push(options.mode); return {}; },
      };
    });
    await page.goto('http://127.0.0.1:5174/tests/fixtures/saved-lists.html#/dashboard/lists');
    await page.evaluate(height => document.documentElement.style.setProperty('--native-layout-height', `${height}px`), height);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await page.getByRole('button', { name: '新建', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '新建列表' });
      await dialog.waitFor(); await page.waitForTimeout(200);
      const before = await dialog.boundingBox();
      assert(Math.abs(before.y - (height - before.height) / 2) < 1);
      assert.equal(before.width, width < 640 ? width : 512);
      const descriptionHeight = (await dialog.locator('form > p').boundingBox()).height;
      assert.equal(before.height, 392 + descriptionHeight - 20);
      assert.equal(await page.evaluate(() => document.body.style.position), 'fixed');
      assert.equal(await page.evaluate(() => window.keyboardModes.at(-1)), 'none');
      const input = page.locator('#list-editor-name');
      const inputBox = await input.boundingBox();
      assert.equal(Math.round(inputBox.y - before.y), 177 + descriptionHeight - 20);
      assert.equal(inputBox.height, 40);
      for (let cycle = 0; cycle < 3; cycle++) {
        await input.fill(`键盘稳定性 ${cycle}`);
        await page.setViewportSize({ width, height: height - 300 });
        // Delayed viewport resizing must not recenter the native modal or lose its draft.
        const focused = await dialog.boundingBox();
        assert(Math.abs(focused.y - before.y) < 1);
        assert.equal(await input.inputValue(), `键盘稳定性 ${cycle}`);
        await page.setViewportSize({ width, height });
        await dialog.locator('textarea').fill('输入说明后再次关闭');
        await page.setViewportSize({ width, height: height - 300 });
        assert(Math.abs((await dialog.boundingBox()).y - before.y) < 1);
        await page.setViewportSize({ width, height });
      }
      await dialog.getByRole('button', { name: '列表图标' }).click();
      await page.getByRole('button', { name: 'heart', exact: true }).click();
      assert.equal(await input.inputValue(), '键盘稳定性 2');
      if (width === 440) await page.screenshot({ path: new URL(`${theme}-editor.png`, folder).pathname });
      await dialog.getByRole('button', { name: '关闭', exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      await page.waitForFunction(() => window.keyboardModes.at(-1) === 'native');
      assert.equal(await page.evaluate(() => document.body.style.position), '');
      assert.equal(await page.evaluate(() => window.listFixture.calls.includes('create')), false);
      report.push({ width, theme, before, inputBox, cycles: 3 });
    }
    await page.waitForTimeout(3000);
    assert.deepEqual(errors, []);
    await context.close();
    console.log('PASS', width);
  }
} finally {
  writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2));
  console.log(folder.pathname); await browser.close();
}
