import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const episode = Number(process.argv[2] || 4402);
const directory = new URL(`../artifacts/${new Date().toISOString().replaceAll(':', '-')}-episode-clips-export/`, import.meta.url);
mkdirSync(directory, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 768, hasTouch: width < 1024 });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    // Real local read data; prevent incidental writes and provider requests.
    await page.route('**/api/**', route => route.request().method() === 'GET' ? route.continue() : route.abort());
    try {
      await page.goto(`http://127.0.0.1:3000/dashboard/episodes/${episode}?tab=clips`);
      const trigger = page.getByRole('button', { name: '全部导出', exact: true });
      await trigger.waitFor();
      await trigger.scrollIntoViewIfNeeded();
      const anchor = await trigger.boundingBox();
      await trigger.click();
      const menu = page.getByRole('menu', { name: '全部导出' });
      await menu.waitFor();
      await page.waitForTimeout(180);
      const rect = await menu.boundingBox();
      assert.equal(rect.width, 240);
      assert.equal(rect.height, 130);
      assert.ok(Math.abs(rect.x + rect.width - anchor.x - anchor.width) < 1);
      assert.ok(rect.x >= 0 && rect.x + rect.width <= width);
      assert.equal(await menu.getByRole('menuitem').count(), 3);
      for (const item of await menu.getByRole('menuitem').all()) assert.equal((await item.boundingBox()).height, 40);
      await page.keyboard.press('Home');
      await page.waitForFunction(() => document.activeElement.textContent === 'Readwise');
      await page.keyboard.press('End');
      await page.waitForFunction(() => document.activeElement.textContent === '下载 Markdown');
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'detached' });
      assert.equal(await trigger.evaluate(e => document.activeElement === e), true);
      await trigger.click();
      const download = page.waitForEvent('download');
      await menu.getByRole('menuitem', { name: '下载 Markdown' }).click();
      const path = new URL(`${width}.md`, directory).pathname;
      await (await download).saveAs(path);
      assert.ok(readFileSync(path, 'utf8').includes('OpenAI'));
      await menu.waitFor({ state: 'detached' });
      await trigger.click();
      await menu.getByRole('menuitem', { name: 'Readwise' }).click();
      await menu.waitFor({ state: 'detached' });
      await page.getByText('Readwise DEMO 尚未连接；没有发送任何数据。', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth), false);
      await page.screenshot({ path: new URL(`${width}.png`, directory).pathname });
      report.push({ width, rect, passed: true });
    } catch (error) { report.push({ width, passed: false, error: String(error.stack || error) }); }
    await context.close();
  }
} finally {
  await browser.close();
  writeFileSync(new URL('report.json', directory), JSON.stringify(report, null, 2));
}
console.log(directory.pathname, report);
if (report.some(item => !item.passed)) process.exitCode = 1;
