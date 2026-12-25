import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

// Only the isolated loopback service and capture mailer are used. No real mail,
// user account or production database is touched by this acceptance journey.
const origin = 'http://127.0.0.1:3444';
const artifacts = new URL('../artifacts/2026-11-05-account-lifecycle/', import.meta.url);
await mkdir(artifacts, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
const password = 'Acceptance-Only9';
const replacement = 'Replacement-Only8';
const email = `lifecycle-${Date.now()}@example.test`;
const mailPath = '/tmp/lintin-guest-takeover-20261104/test-mail.json';
let lastMailAt = 0;
async function readCode() {
  const mail = JSON.parse(await readFile(mailPath, 'utf8'));
  assert.equal(mail.email, email);
  lastMailAt = Date.now();
  return mail.code;
}
async function mailCooldown(page) {
  const remaining = lastMailAt + 61_000 - Date.now();
  if (remaining > 0) await page.waitForTimeout(remaining);
}
async function context(width = 390, height = 844) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: width < 1024, hasTouch: width < 1024 });
  await ctx.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
  return ctx;
}
async function shot(page, name) { await page.screenshot({ path: new URL(`${name}.png`, artifacts).pathname }); }
function passed(name, details = {}) { results.push({ name, ...details }); console.log(`PASS ${name}`); }

try {
  // Guest navigation and mobile inputs are checked at every required breakpoint.
  for (const [width, height] of [[320,720],[390,844],[768,900],[1024,900],[1440,900]]) {
    const ctx = await context(width, height), page = await ctx.newPage();
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.goto(`${origin}/login`);
    await page.getByRole('button', { name: '使用密码登录', exact: true }).click();
    const input = page.locator('#password-email');
    await input.waitFor();
    const before = await page.evaluate(() => ({ scale: visualViewport.scale, width: visualViewport.width }));
    await input.focus();
    const focused = await input.evaluate(el => ({ font: parseFloat(getComputedStyle(el).fontSize), scale: visualViewport.scale, width: visualViewport.width, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
    if (width < 1024) assert.ok(focused.font >= 16, `focus font at ${width}: ${focused.font}`);
    assert.equal(focused.scale, before.scale); assert.equal(focused.width, before.width); assert.equal(focused.overflow, 0);
    await shot(page, `password-${width}`);
    await page.getByRole('button', { name: '创建账号', exact: true }).click();
    await page.getByText('密码至少 8 位', { exact: false }).waitFor();
    await shot(page, `signup-${width}`);
    await page.goto(`${origin}/dashboard/podcasts/1`);
    await page.getByRole('button', { name: '更多播客操作', exact: true }).click();
    assert.deepEqual(await page.getByRole('menuitem').allTextContents(), ['RSS复制', '分享', '原始链接']);
    assert.match(await page.getByRole('menuitem', { name: '原始链接' }).getAttribute('href'), /^https?:/);
    assert.equal(await page.getByRole('menuitemcheckbox').count(), 0);
    await page.keyboard.press('Escape');
    const locked = page.locator('a[href="/dashboard/episodes/101"]').first();
    await locked.waitFor(); await locked.click();
    await page.getByRole('alertdialog').waitFor();
    assert.equal(new URL(page.url()).pathname, '/dashboard/podcasts/1');
    await page.getByRole('button', { name: '取消', exact: true }).click();
    const row = locked.locator('xpath=ancestor::article');
    await row.getByRole('button', { name: /更多|More/ }).click();
    const dialog = page.getByRole('dialog', { name: /节目控制|Episode Control/ });
    await dialog.waitFor();
    assert.deepEqual(await dialog.getByRole('button').allTextContents(), ['立即播放', '分享', '关闭']);
    await page.waitForTimeout(520); await shot(page, `guest-menu-${width}`);
    const geometry = await dialog.evaluate(el => { const r = el.getBoundingClientRect(); return { x:r.x,y:r.y,width:r.width,height:r.height,viewport:visualViewport.width }; });
    assert.ok(geometry.x >= -1 && geometry.x + geometry.width <= geometry.viewport + 1);
    assert.ok(geometry.height < 350, `two-action menu must be compact: ${geometry.height}`);
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    await page.goto(`${origin}/dashboard/episodes/101`);
    await page.waitForURL('**/login?**');
    assert.equal(new URL(page.url()).searchParams.get('next'), '/dashboard/episodes/101');
    await page.goto(`${origin}/dashboard/episodes/102`);
    await page.locator('.episode-workspace:not(.episode-workspace-loading):visible').first().waitFor();
    assert.equal(new URL(page.url()).pathname, '/dashboard/episodes/102');
    assert.deepEqual(errors, []);
    passed(`guest and focus ${width}`, { focused, geometry });
    await ctx.close();
  }

  const ctx = await context(), page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`${origin}/login?mode=signup`);
  await page.locator('#password-email').fill(email);
  await page.locator('#account-password').fill(password);
  await page.getByRole('button', { name: '创建账号', exact: true }).click();
  await page.locator('#password-code').waitFor();
  await page.locator('#password-code').fill(await readCode());
  await page.getByRole('button', { name: '验证并创建账号', exact: true }).click();
  await page.waitForURL('**/dashboard/home');
  assert.equal((await (await ctx.request.get(`${origin}/api/user/credits`)).json()).credits.balance, 200);
  passed('verified password signup grants 200');

  await page.goto(`${origin}/dashboard/billing`);
  await page.getByRole('button', { name: '退出登录', exact: true }).click();
  const confirm = page.getByRole('alertdialog');
  await confirm.waitFor(); await page.waitForTimeout(200); await shot(page, 'signout-390');
  await confirm.getByRole('button', { name: '取消', exact: true }).click();
  assert.equal((await ctx.request.get(`${origin}/api/auth/me`)).status(), 200);
  await ctx.route('**/api/auth/logout', route => route.fulfill({ status: 503, json: { detail: '验收模拟：退出暂时失败' } }));
  await page.getByRole('button', { name: '退出登录', exact: true }).click();
  await confirm.getByRole('button', { name: '退出登录', exact: true }).click();
  await confirm.getByRole('alert').waitFor();
  assert.equal(new URL(page.url()).pathname, '/dashboard/billing');
  await ctx.unroute('**/api/auth/logout');
  await confirm.getByRole('button', { name: '退出登录', exact: true }).click();
  await page.waitForURL('**/dashboard/home');
  assert.equal((await ctx.request.get(`${origin}/api/auth/me`)).status(), 401);
  passed('signout cancel, failure, retry, revoked session');

  async function login(secret) {
    await page.goto(`${origin}/login?mode=password`);
    await page.locator('#password-email').fill(email);
    await page.locator('#account-password').fill(secret);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.waitForURL('**/dashboard/home');
  }
  await login(password);
  await page.goto(`${origin}/dashboard/settings?section=account`);
  await page.getByLabel('昵称', { exact: false }).fill('验收昵称');
  await page.getByRole('heading', { name: '个人资料', exact: true }).click();
  await page.getByText('昵称已保存。', { exact: true }).waitFor();
  assert.equal((await (await ctx.request.get(`${origin}/api/account`)).json()).display_name, '验收昵称');
  assert.doesNotMatch(await page.locator('.settings-page').innerText(), /DEMO|演示/);
  await shot(page, 'account-390');
  await page.getByRole('button', { name: '删除账号', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '取消', exact: true }).click();
  assert.equal((await ctx.request.get(`${origin}/api/account`)).status(), 200);
  passed('real profile save and deletion cancel');

  await mailCooldown(page);
  await page.getByRole('link', { name: '重置密码', exact: true }).click();
  await page.locator('#password-email').fill(email);
  await page.getByRole('button', { name: '发送验证码', exact: true }).click();
  await page.locator('#password-code').waitFor();
  await page.locator('#password-code').fill(await readCode());
  await page.locator('#account-password').fill(replacement);
  await page.getByRole('button', { name: '设置密码', exact: true }).click();
  await page.getByText('密码已更新，请使用密码登录。', { exact: true }).waitFor();
  assert.equal((await ctx.request.get(`${origin}/api/auth/me`)).status(), 401);
  await login(replacement);
  passed('password reset revokes session and new password signs in');

  await page.goto(`${origin}/dashboard/settings?section=account`);
  await page.getByRole('button', { name: '删除账号', exact: true }).click();
  await mailCooldown(page);
  await page.getByRole('button', { name: '发送验证码', exact: true }).click();
  await page.getByRole('button', { name: '验证码已发送', exact: true }).waitFor();
  await page.getByLabel('删除账号验证码').fill(await readCode());
  await page.getByRole('button', { name: '永久删除账号', exact: true }).click();
  await page.waitForURL('**/dashboard/home');
  assert.equal((await ctx.request.get(`${origin}/api/auth/me`)).status(), 401);
  assert.equal((await ctx.request.post(`${origin}/api/auth/password/login`, { data: { email, password: replacement } })).status(), 401);
  assert.deepEqual(errors, []);
  passed('verified account deletion revokes credentials');
  await ctx.close();
} finally {
  await writeFile(new URL('report.json', artifacts), JSON.stringify(results, null, 2));
  await browser.close();
}
