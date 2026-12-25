import assert from 'node:assert/strict';
import { chromium } from 'playwright';

// Isolated loopback regression: synthetic identity responses never reach real accounts.
const origin = 'http://127.0.0.1:3444';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const user = { id: 999999, email: 'boundary@example.test', role: 'member', status: 'active' };
const personal = path => path.startsWith('/api/') && !path.startsWith('/api/public/') && !path.startsWith('/api/auth/') && !path.startsWith('/api/discovery/') && !path.startsWith('/api/media/');
async function setup() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  // The SSR sees a Cookie but must not trust it or block on an identity lookup.
  await context.addCookies([{ name: 'lintin_session', value: 'isolated-boundary-fixture', url: origin }]);
  const page = await context.newPage();
  const requests = [], errors = [];
  page.on('request', request => requests.push(new URL(request.url()).pathname));
  page.on('pageerror', error => errors.push(error.message));
  return { context, page, requests, errors };
}
try {
  for (const outcome of ['signed-out', 'network-failure']) {
    const { context, page, requests, errors } = await setup();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await context.route('**/api/auth/me', async route => {
      await gate;
      if (outcome === 'network-failure') await route.abort('failed');
      else await route.fulfill({ status: 401, json: { login_required: true } });
    });
    await page.goto(`${origin}/dashboard/home`);
    await page.locator('.sidebar a[href^="/login"]').waitFor();
    await page.locator('.podwise-home-section').first().waitFor();
    assert.deepEqual(requests.filter(personal), [], 'pending identity must not enable personal requests');
    assert.equal(new URL(page.url()).pathname, '/dashboard/home');
    release();
    await page.waitForTimeout(300);
    await page.getByRole('link', { name: '登录或注册', exact: true }).first().waitFor();
    assert.deepEqual(requests.filter(personal), []);
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`PASS delayed auth → ${outcome}: visible shell/content, no personal reads or redirects`);
  }

  {
    const { context, page, requests, errors } = await setup();
    await context.route('**/api/auth/me', route => route.fulfill({ status: 401, json: { login_required: true } }));
    let fail = true;
    await context.route('**/api/public/home', route => fail ? route.fulfill({ status: 503, json: { detail: 'isolated public outage' } }) : route.continue());
    await page.goto(`${origin}/dashboard/home`);
    await page.getByRole('button', { name: '重试', exact: true }).waitFor();
    await page.locator('.sidebar a[href^="/login"]').waitFor();
    fail = false;
    await page.getByRole('button', { name: '重试', exact: true }).click();
    await page.getByRole('button', { name: '重试', exact: true }).waitFor({ state: 'detached' });
    assert.deepEqual(requests.filter(personal), []);
    assert.deepEqual(errors, []);
    await context.close();
    console.log('PASS public outage/retry: shell and existing SSR content remain available');
  }

  for (const status of [401, 402, 403]) {
    const { context, page, errors } = await setup();
    await context.route('**/api/auth/me', route => route.fulfill({ json: { user } }));
    await context.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (!personal(path)) return route.fallback();
      return route.fulfill({ status, json: { detail: `isolated ${status}`, login_required: true } });
    });
    await page.goto(`${origin}/dashboard/episodes/102?tab=summary&layout=content`);
    if (status === 401) {
      await page.locator('.episode-workspace:not(.episode-workspace-loading) .workspace-content-summary:visible').first().waitFor();
      await page.locator('.sidebar a[href^="/login"]').waitFor();
      assert.equal(new URL(page.url()).pathname, '/dashboard/episodes/102');
    } else {
      await page.getByText(`isolated ${status}`, { exact: true }).first().waitFor();
      assert.equal(await page.locator('.sidebar a[href^="/login"]').count(), 0, '402/403 must not sign out the member');
    }
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`PASS ${status}: ${status === 401 ? 'expired session returns to public content in place' : 'member identity retained'}`);
  }

  {
    const { context, page, errors } = await setup();
    let sendCount = 0, release;
    const gate = new Promise(resolve => { release = resolve; });
    await context.route('**/api/auth/request-code', async route => {
      sendCount++;
      await gate;
      await route.fulfill({ json: { ok: true } });
    });
    await context.route('**/api/auth/verify', route => route.fulfill({ status: 401, json: { detail: '验证码无效或已过期。' } }));
    const nextPath = '/dashboard/episodes/102?tab=summary&layout=content';
    await page.goto(`${origin}/login?next=${encodeURIComponent(nextPath)}`);
    await page.getByRole('button', { name: '发送验证码', exact: true }).click();
    assert.equal(sendCount, 0, 'empty email is rejected by native validation');
    assert.equal(await page.getByRole('link', { name: '返回', exact: true }).getAttribute('href'), nextPath);
    await page.getByLabel('邮箱', { exact: true }).fill('flow@example.test');
    await page.getByRole('button', { name: '发送验证码', exact: true }).click();
    await page.getByRole('button', { name: '正在发送…', exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: '正在发送…', exact: true }).isDisabled(), true);
    release();
    await page.getByLabel('验证码', { exact: true }).waitFor();
    assert.equal(sendCount, 1);
    await page.getByLabel('验证码', { exact: true }).fill('000000');
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '验证码无效或已过期。' }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/login');
    assert.equal(await page.getByRole('button', { name: /秒后重发/ }).isDisabled(), true);
    await page.getByRole('button', { name: '更换邮箱', exact: true }).click();
    assert.equal(await page.getByLabel('邮箱', { exact: true }).inputValue(), 'flow@example.test');
    assert.deepEqual(errors, []);
    await context.close();
    console.log('PASS login: validation, single submit, invalid code, resend cooldown, edit email and return route');
  }
} finally { await browser.close(); }
