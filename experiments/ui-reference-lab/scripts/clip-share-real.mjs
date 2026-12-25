import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright';

// Explicit live regression: creates and cleans up only its own short local clip.
// Never calls an AI provider, downloads a source, or edits an existing clip.
const episodeId = Number(process.argv[2]);
assert.ok(Number.isSafeInteger(episodeId) && episodeId > 0, 'Pass an existing local-audio episode ID');
const base = 'http://127.0.0.1:3000';
const directory = new URL(`../artifacts/${new Date().toISOString().replaceAll(':', '-')}-clip-share-real/`, import.meta.url);
mkdirSync(directory, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const title = `Share regression ${Date.now()}`;
let ownedId;
const report = { passed: false };
try {
  const creation = await context.request.post(`${base}/api/clips`, { data: {
    episode_id: episodeId, start_seconds: 30.3, end_seconds: 33.6, title,
  } });
  assert.ok(creation.ok(), await creation.text());
  const created = await creation.json();
  assert.equal(created.title, title);
  ownedId = created.id;
  assert.equal(typeof ownedId, 'string');
  await page.goto(`${base}/dashboard/clips/${ownedId}`);
  await page.getByRole('button', { name: '分享', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '分享片段', exact: true });
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '下载图片' }).click();
  const pngPath = new URL('clip.png', directory).pathname;
  await (await download).saveAs(pngPath);
  const bytes = readFileSync(pngPath);
  assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
  assert.ok(bytes.length > 1000);
  report.pngWidth = bytes.readUInt32BE(16);
  await dialog.getByRole('tab', { name: '分享链接' }).click();
  const toggle = dialog.getByRole('switch');
  await toggle.click();
  await page.waitForFunction(() => document.querySelector('[role=switch]')?.getAttribute('aria-checked') === 'true');
  const url = await dialog.locator('input').inputValue();
  assert.ok(url.startsWith(`${base}/share/clips/`));
  const publicPage = await context.newPage();
  await publicPage.goto(url);
  await publicPage.getByRole('heading', { name: title, exact: true }).waitFor();
  assert.equal(await publicPage.getByRole('button', { name: '删除', exact: true }).count(), 0);
  await publicPage.screenshot({ path: new URL('public.png', directory).pathname });
  await toggle.click();
  await page.waitForFunction(() => document.querySelector('[role=switch]')?.getAttribute('aria-checked') === 'false');
  await publicPage.reload();
  await publicPage.getByRole('alert').filter({ hasText: '分享链接不存在或已关闭' }).waitFor();
  report.revoked = true;
  report.passed = true;
} catch (error) {
  report.error = String(error.stack || error);
  process.exitCode = 1;
} finally {
  if (ownedId) {
    const identity = await context.request.get(`${base}/api/clips/${ownedId}`);
    assert.equal((await identity.json()).title, title, 'Only clean up our own temporary clip');
    const deleted = await context.request.delete(`${base}/api/clips/${ownedId}`);
    report.cleaned = deleted.ok();
    if (!report.cleaned) process.exitCode = 1;
  }
  await browser.close();
  writeFileSync(new URL('report.json', directory), JSON.stringify(report, null, 2));
  console.log(directory.pathname, report);
}
