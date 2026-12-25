import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

// Local isolated acceptance only. The application uses a capture mailer, never SMTP.
const BASE = 'http://127.0.0.1:3444';
const output = new URL('../artifacts/2026-11-04-guest-reuse/', import.meta.url);
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = [];
const run = Date.now();
async function layout(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (let i = 0; i < 8; i++) {
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const animations = document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity);
      if (!animations.length) break;
      await Promise.all(animations.map(a => a.finished.catch(() => {})));
    }
  });
  return page.evaluate(() => ({ width: visualViewport.width, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    pieces: ['.episode-hero', '.episode-primary-actions', '.workspace-content'].map(selector => {
      const node = document.querySelector(selector), rect = node.getBoundingClientRect(), css = getComputedStyle(node);
      return { selector, x: rect.x, y: rect.y, width: rect.width, height: rect.height,
        font: css.font, background: css.backgroundColor, padding: css.padding, border: css.border, boxSizing: css.boxSizing };
    }) }));
}
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: width < 768 ? 844 : 900 }, isMobile: width < 1024, hasTouch: width < 1024 });
    const page = await context.newPage(), errors = [], requests = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', r => { if (new URL(r.url()).pathname.startsWith('/api/')) requests.push({ url: new URL(r.url()).pathname, method: r.method() }); });
    await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    await page.goto(`${BASE}/dashboard/home`);
    await page.locator('a[href="/dashboard/episodes/102"]').first().waitFor();
    assert.equal(await page.locator('a[href*="/login"]').count() > 0, true);
    await page.goto(`${BASE}/dashboard/episodes/102?tab=summary&layout=content`);
    await page.locator('.workspace-content-summary').waitFor();
    const guest = await layout(page);
    const signIn = await page.locator('a[href^="/login"]:visible').first().getAttribute('href');
    assert.equal(new URL(signIn, BASE).searchParams.get('next'), '/dashboard/episodes/102?tab=summary&layout=content');
    assert.equal(guest.overflow, 0);
    await page.screenshot({ path: new URL(`${width}-guest-episode.png`, output).pathname, fullPage: true });
    assert.deepEqual(requests.filter(r => ['/api/user/credits', '/api/episodes/102/processing', '/api/episodes/102/translations', '/api/episodes/102/speakers', '/api/episodes/102/state'].includes(r.url)), []);

    let playback;
    if (width === 390) {
      await page.locator('.episode-primary-actions .play-button').click();
      await page.waitForFunction(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime > 0.5 && a.duration > 30; }, { timeout: 20000 });
      playback = await page.evaluate(() => { const a = document.querySelector('audio'); return { duration: a.duration, position: a.currentTime, paused: a.paused, readyState: a.readyState }; });
      await page.locator('.episode-primary-actions .play-button').click();
      assert.equal(await page.evaluate(() => document.querySelector('audio').paused), true);
      assert.deepEqual(requests.filter(r => r.method !== 'GET'), []);
    }
    // Exact same layout is used by the account mode, checked after actual registration.
    await page.goto(`${BASE}/login?next=${encodeURIComponent('/dashboard/episodes/102?tab=summary&layout=content')}`);
    await page.getByRole('heading', { name: '使用邮箱登录', exact: true }).waitFor();
    const email = `reuse-${run}-${width}@example.test`;
    await page.getByLabel('邮箱', { exact: true }).fill(email);
    await page.getByRole('button', { name: '发送验证码', exact: true }).click();
    await page.getByLabel('验证码', { exact: true }).waitFor();
    const mail = JSON.parse(readFileSync('/tmp/lintin-guest-takeover-20261104/test-mail.json', 'utf8'));
    assert.equal(mail.email, email);
    await page.getByLabel('验证码', { exact: true }).fill(mail.code);
    const memberDetailReady = page.waitForResponse(response => new URL(response.url()).pathname === '/api/episodes/102' && response.status() === 200);
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.waitForURL('**/dashboard/episodes/102?tab=summary&layout=content');
    // The public projection now renders before auth. Compare only after the
    // confirmed member's detail arrives, never its intermediate loading shell.
    await (await memberDetailReady).finished();
    await page.locator('.workspace-content-summary').waitFor();
    const member = await layout(page);
    const balance = await page.evaluate(async () => (await (await fetch('/api/user/credits')).json()).credits.balance);
    assert.equal(balance, 200);
    for (let i = 0; i < guest.pieces.length; i++) {
      const first = guest.pieces[i], second = member.pieces[i];
      for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(first[key] - second[key]) < 1, `${width} ${first.selector} ${key}: ${first[key]} / ${second[key]}`);
      for (const key of ['font', 'padding', 'border', 'boxSizing']) assert.equal(first[key], second[key]);
    }
    await page.screenshot({ path: new URL(`${width}-member-episode.png`, output).pathname, fullPage: true });
    // Own fixture signout; never inspect the user's browser or session storage.
    await page.evaluate(async () => { await fetch('/api/auth/logout', { method: 'POST' }); });
    await page.goto(`${BASE}/dashboard/podcasts/1`);
    await page.locator('.podcast-detail-hero').waitFor();
    await page.locator('.podcast-detail-episode').first().waitFor();
    await page.getByRole('button', { name: '关注', exact: true }).click();
    await page.getByRole('alertdialog').waitFor();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await page.getByRole('button', { name: '已关注', exact: true }).count(), 0);
    await page.screenshot({ path: new URL(`${width}-podcast.png`, output).pathname, fullPage: true });
    await page.goto(`${BASE}/dashboard/search?q=${encodeURIComponent('蓝箭')}&tab=episodes`);
    await page.getByRole('link', { name: /蓝箭航天/ }).first().waitFor();
    await page.screenshot({ path: new URL(`${width}-search.png`, output).pathname, fullPage: true });
    await page.goto(`${BASE}/dashboard/episodes/102?tab=summary&layout=content`);
    await page.locator('.workspace-content-summary').waitFor();
    await page.getByRole('button', { name: '翻译', exact: true }).click();
    await page.getByRole('alertdialog').waitFor();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await page.getByRole('alertdialog').waitFor({ state: 'detached' });
    await page.goto(`${BASE}/dashboard/episodes/104`);
    await page.getByRole('button', { name: '登录后解锁全文', exact: true }).waitFor();
    await page.getByRole('button', { name: '登录后解锁全文', exact: true }).click();
    await page.getByRole('alertdialog').waitFor();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await page.waitForTimeout(3000);
    assert.deepEqual(errors, []);
    report.push({ width, guest, member, balance, playback, errors });
    writeFileSync(new URL('report.json', output), JSON.stringify(report, null, 2));
    await context.close();
    console.log(`PASS ${width}: shared workspace, podcast/search, registration 200, gate cancellation`);
  }
} finally { await browser.close(); }
