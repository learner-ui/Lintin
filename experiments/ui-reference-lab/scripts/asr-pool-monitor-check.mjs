import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';

const origin = 'http://127.0.0.1:3444';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const out = new URL('../artifacts/2026-11-11-asr-pool-monitor/', import.meta.url);
await mkdir(out, { recursive: true });
await writeFile(new URL('behavior-spec.md', out), '# ASR monitor acceptance\n\nExisting Settings/Developer shell; optional hosted-admin tab only. Read-only same-origin requests; no token fields or upstream browser requests. Five widths, loading, refreshed data, stale-error, recovery, empty/unconfigured, tab cleanup, member/guest denial. Fixtures are synthetic; actual production snapshot is verified separately.\n');
const snapshot = {
  configured: true, checked_at: '2026-11-11T04:00:00Z',
  health: { status: 'ok', total_accounts: 12, ready_accounts: 10, total_remaining_credits_usd: 834.65, total_remaining_duration_u35_pro_display: '3628h 54m' },
  accounts: Array.from({ length: 12 }, (_, i) => ({ id: i + 1, label: `测试账号 ${i + 1}${i === 1 ? ' · 用于验证很长的账号名称在手机窗口中自动换行' : ''}`, provider: i === 11 ? 'elevenlabs' : 'assemblyai', quota_unit: i === 11 ? 'credits' : 'usd', enabled: true, status: i === 1 ? 'cooldown' : i === 2 ? 'exhausted' : 'ready', remaining_credits_usd: i === 11 ? 4000 : 69.55, remaining_duration_display: '302h 23m', used_seconds: 3600, in_flight_count: 0, completed_jobs_count: 4, failed_jobs_count: 1, last_success_at: null, cooldown_until: i === 1 ? '2026-11-11T04:20:00Z' : null })),
  jobs: Array.from({ length: 20 }, (_, i) => ({ transcript_id: `test-job-${i + 1}`, account_id: 1, account_label: '测试账号 1', provider: 'assemblyai', quota_unit: 'usd', status: i === 0 ? 'processing' : i === 1 ? 'error' : 'completed', audio_duration_seconds: i === 0 ? null : 3600, billed_credits_usd: i === 0 ? 0 : 0.23, created_at: '2026-11-11T03:00:00Z', updated_at: '2026-11-11T04:00:00Z' })),
};
const report = [];
for (const engine of ['chromium', 'webkit']) {
  const browser = engine === 'webkit' ? await webkit.launch({ headless: true }) : await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await context.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
    const email = `pool-admin-${engine}-${Date.now()}@example.test`;
    execFileSync(`${root}.venv/bin/python`, ['-c', 'import sys; from pathlib import Path; from podcast_news_lab.accounts import AccountService,AccountStore,load_or_create_secret; from podcast_news_lab.db import Database; r=Path("/tmp/pnl-guest-acceptance/data"); s=AccountService(AccountStore(Database(r/"podcast-news-lab.sqlite3")),secret=load_or_create_secret(r/"secrets/auth-key"),mailer=None);s.invite(sys.argv[1],role="admin")', email], { cwd: root });
    async function login(ctx, address) {
      assert.equal((await ctx.request.post(`${origin}/api/auth/request-code`, { data: { email: address } })).status(), 202);
      const mail = JSON.parse(await readFile('/tmp/lintin-guest-takeover-20261104/test-mail.json', 'utf8'));
      assert.equal(mail.email, address);
      assert.equal((await ctx.request.post(`${origin}/api/auth/verify`, { data: { email: address, code: mail.code } })).status(), 200);
    }
    await login(context, email);
    const realAdmin = await context.request.get(`${origin}/api/admin/asr-pool`);
    assert.equal(realAdmin.status(), 200);
    assert.equal((await realAdmin.json()).configured, false, 'isolated server has no production credential');
    for (const width of [320, 390, 768, 1024, 1440]) {
      const page = await context.newPage();
      await page.setViewportSize({ width, height: 900 });
      let reads = 0, mode = 'ok', holdRefresh = false, releaseRefresh;
      const errors = [], writes = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => { if (!['GET', 'HEAD'].includes(request.method())) writes.push(new URL(request.url()).pathname); });
      await page.route('**/api/admin/asr-pool', async route => {
        reads++;
        if (holdRefresh) await new Promise(resolve => { releaseRefresh = resolve; });
        await new Promise(resolve => setTimeout(resolve, 250));
        if (mode === 'error') return route.fulfill({ status: 503, json: { detail: 'ASR 服务暂时不可用，请稍后刷新。' } });
        const data = mode === 'empty' ? { ...snapshot, accounts: [], jobs: [], health: { ...snapshot.health, total_accounts: 0, ready_accounts: 0, total_remaining_credits_usd: 0 } }
          : mode === 'unconfigured' ? { configured: false, checked_at: snapshot.checked_at, health: null, accounts: [], jobs: [] }
          : snapshot;
        return route.fulfill({ json: data });
      });
      await page.goto(`${origin}/dashboard/settings?section=developer&provider=pool`);
      await page.getByText('正在读取服务状态与账号池…', { exact: true }).waitFor();
      await page.getByRole('heading', { name: '账号池', exact: true }).waitFor();
      assert.equal(await page.locator('#asr-pool-accounts + ul > li').count(), 12);
      assert.equal(await page.getByRole('list', { name: '最近 20 条转录任务' }).locator(':scope > li').count(), 20);
      const geometry = await page.evaluate(() => ({ width: document.documentElement.clientWidth, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, tabs: [...document.querySelectorAll('.developer-provider-tabs button')].map(e => ({ text: e.textContent, width: e.getBoundingClientRect().width, height: e.getBoundingClientRect().height })) }));
      assert.ok(geometry.overflow <= 1, JSON.stringify(geometry));
      assert.equal(geometry.tabs.length, 3);
      assert.ok(geometry.tabs.every(tab => tab.width > 65 && tab.height >= 30));
      await page.screenshot({ path: fileURLToPath(new URL(`${engine}-${width}.png`, out)) });
      const refresh = page.getByRole('button', { name: '刷新', exact: true });
      holdRefresh = true;
      if (engine === 'webkit') {
        // This context emulates mobile WebKit, where the desktop Tab cycle does
        // not reach buttons. Validate the actual touch path in this matrix.
        await refresh.tap();
      } else {
        // The shared shortcut owner preserves genuine Tab navigation, rather
        // than treating leftover pointer/programmatic focus as keyboard intent.
        for (let i = 0; i < 50; i++) {
          await page.keyboard.press('Tab');
          if (await refresh.evaluate(element => element === document.activeElement)) break;
        }
        assert.ok(await refresh.evaluate(element => element === document.activeElement));
        await page.keyboard.press('Enter');
      }
      await page.getByRole('button', { name: '读取中…', exact: true }).waitFor();
      assert.ok(releaseRefresh);
      holdRefresh = false; releaseRefresh();
      await refresh.waitFor();
      assert.equal(reads, 2);
      mode = 'error'; await refresh.click();
      await page.getByRole('alert').filter({ hasText: '当前显示上次读取的数据' }).waitFor();
      assert.equal(await page.locator('#asr-pool-accounts + ul > li').count(), 12);
      mode = 'empty'; await refresh.click();
      await page.getByText('账号池暂无账号。', { exact: true }).waitFor();
      await page.getByText('暂无转录任务。', { exact: true }).waitFor();
      mode = 'unconfigured'; await refresh.click();
      await page.getByText('此服务器尚未配置 ASR 服务看板。', { exact: true }).waitFor();
      assert.deepEqual(writes, []);
      assert.deepEqual(errors, []);
      report.push({ engine, width, geometry, reads, writes, refreshInput: engine === 'webkit' ? 'touch' : 'keyboard', passed: true });
      await page.close();
      console.log(`PASS ${engine} ${width}: admin view, ${engine === 'webkit' ? 'touch' : 'keyboard'} refresh, failure recovery and empty states`);
    }
    await context.close();
    for (const role of ['guest', 'member']) {
      const ctx = await browser.newContext();
      if (role === 'member') await login(ctx, `pool-member-${engine}-${Date.now()}@example.test`);
      assert.equal((await ctx.request.get(`${origin}/api/admin/asr-pool`)).status(), role === 'guest' ? 401 : 403);
      const page = await ctx.newPage(); let reads = 0;
      page.on('request', req => { if (new URL(req.url()).pathname === '/api/admin/asr-pool') reads++; });
      await page.goto(`${origin}/dashboard/settings?section=developer&provider=pool`);
      if (role === 'guest') await page.getByRole('region', { name: '登录后可用', exact: true }).waitFor();
      else {
        await page.getByRole('link', { name: '通用', exact: true }).waitFor();
        assert.equal(await page.getByRole('link', { name: '开发者', exact: true }).count(), 0);
      }
      assert.equal(await page.getByRole('tab', { name: 'ASR 服务看板', exact: true }).count(), 0);
      assert.equal(reads, 0);
      report.push({ engine, role, passed: true });
      await ctx.close();
    }
  } finally { await browser.close(); }
}
await writeFile(new URL('report.json', out), JSON.stringify(report, null, 2));
