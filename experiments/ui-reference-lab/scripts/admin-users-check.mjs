import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';

const origin = 'http://127.0.0.1:3444';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const out = new URL('../artifacts/2026-11-11-admin-users/', import.meta.url);
await mkdir(out, { recursive: true });
const report = [];
const seed = `
import sys,json
from pathlib import Path
from datetime import UTC,datetime
from podcast_news_lab.accounts import AccountService,AccountStore,load_or_create_secret
from podcast_news_lab.accounts.credits_service import CreditsService
from podcast_news_lab.accounts.credits_store import CreditsStore
from podcast_news_lab.db import Database
r=Path('/tmp/pnl-guest-acceptance/data');db=Database(r/'podcast-news-lab.sqlite3');db.migrate()
s=AccountService(AccountStore(db),secret=load_or_create_secret(r/'secrets/auth-key'),mailer=None)
prefix=sys.argv[1];admin=prefix+'admin@example.test';s.invite(admin,role='admin');users=[]
for i in range(45):
 email=prefix+str(i)+'@example.test';u=s.invite(email)
 with db.transaction() as c:
  c.execute('UPDATE users SET status=?,last_login_at=?,signup_source=?,display_name=? WHERE id=?',('disabled' if i==6 else 'invited' if i==7 else 'active',None if i==7 else datetime.now(UTC).isoformat(),['self_signup','admin_invite','legacy'][i%3],('很长的测试昵称用于验证手机窗口里的换行和操作区域' if i==0 else '测试用户 '+str(i)),u.id))
 CreditsService(CreditsStore(db)).adjust(u.id,set_to=200,reason='PRIVATE_EPISODE_TITLE_NOT_FOR_ADMIN')
 users.append({'id':u.id,'email':email})
print(json.dumps({'admin':admin,'users':users}))
`;

for (const engine of ['chromium', 'webkit']) {
  const fixture = JSON.parse(execFileSync(`${root}.venv/bin/python`, ['-c', seed, `manage-${engine}-${Date.now()}-`], { cwd: root, encoding: 'utf8' }));
  const browser = engine === 'webkit' ? await webkit.launch({ headless: true }) : await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 390, height: 900 }, hasTouch: true, isMobile: true });
  await context.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort());
  async function login(ctx, email) {
    assert.equal((await ctx.request.post(`${origin}/api/auth/request-code`, { data: { email } })).status(), 202);
    const mail = JSON.parse(await readFile('/tmp/lintin-guest-takeover-20261104/test-mail.json', 'utf8'));
    assert.equal(mail.email, email);
    assert.equal((await ctx.request.post(`${origin}/api/auth/verify`, { data: { email, code: mail.code } })).status(), 200);
  }
  try {
    await login(context, fixture.admin);
    const prefix = fixture.admin.replace('admin@example.test', '');
    for (const [index, width] of [320, 390, 768, 1024, 1440].entries()) {
      const user = fixture.users[index];
      const page = await context.newPage(); await page.setViewportSize({ width, height: 900 });
      const errors = [], mutations = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => { if (request.method() === 'POST' && /\/actions$/.test(new URL(request.url()).pathname)) mutations.push(request.postDataJSON()); });
      await page.goto(`${origin}/dashboard/settings?section=members`);
      await page.getByRole('heading', { name: '服务器用户', exact: true }).waitFor();
      assert.equal(await page.getByText('邀请内测成员', { exact: true }).count(), 0);
      const search = page.getByLabel('搜索用户', { exact: true });
      if (width === 320) {
        await search.fill(prefix); await page.getByText('找到 46 个账号', { exact: true }).waitFor();
        assert.equal(await page.locator('.member-row').count(), 20);
        await page.getByRole('button', { name: '下一页', exact: true }).click();
        await page.locator('.member-pagination').getByText('2 / 3', { exact: true }).waitFor();
        await page.getByLabel('注册来源', { exact: true }).selectOption('self_signup');
        await page.getByText('找到 15 个账号', { exact: true }).waitFor();
        await page.getByLabel('注册来源', { exact: true }).selectOption('all');
        await page.getByLabel('状态', { exact: true }).selectOption('disabled');
        await page.getByText('找到 1 个账号', { exact: true }).waitFor();
        await page.getByLabel('状态', { exact: true }).selectOption('all');
      }
      await search.fill(user.email); await page.getByText('找到 1 个账号', { exact: true }).waitFor();
      const row = page.locator(`.member-row[data-user-id="${user.id}"]`);
      await row.getByRole('button', { name: '查看 / 管理', exact: true }).click();
      const manage = row.getByRole('button', { name: '管理积分', exact: true }); await manage.waitFor();
      await page.waitForFunction(id => !document.querySelector(`#member-detail-${id}`)?.getAttribute('aria-busy')?.includes('true'), user.id);
      const readDetail = async () => { const r = await context.request.get(`${origin}/api/admin/users/${user.id}`); assert.equal(r.status(), 200); return r.json(); };
      const waitBalance = async expected => { await row.locator('.member-row-end strong').filter({ hasText: `${expected} 积分` }).waitFor(); await page.waitForFunction(id => document.querySelector(`#member-detail-${id}`)?.getAttribute('aria-busy') === 'false', user.id); };
      await manage.click(); let dialog = page.getByRole('alertdialog', { name: '调整积分', exact: true }); await dialog.waitFor();
      assert.equal(await dialog.getByRole('button', { name: '确认操作', exact: true }).isDisabled(), true);
      await dialog.getByRole('button', { name: '取消', exact: true }).click(); assert.equal(mutations.length, 0);
      let lost = false;
      if (width === 390) await page.route(`**/api/admin/users/${user.id}/actions`, async route => {
        if (!lost) { lost = true; const response = await route.fetch(); assert.equal(response.status(), 200); return route.abort('failed'); }
        return route.continue();
      });
      await manage.click(); dialog = page.getByRole('alertdialog', { name: '调整积分', exact: true });
      await dialog.getByLabel('积分数量', { exact: true }).fill('25'); await dialog.getByLabel('操作原因（必填）', { exact: true }).fill('验收：增加25积分');
      const formFonts = await dialog.locator('input,select,textarea').evaluateAll(elements => elements.map(e => parseFloat(getComputedStyle(e).fontSize)));
      assert.ok(formFonts.every(size => size >= 16));
      await dialog.evaluate(element => Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => undefined))));
      const modal = await dialog.evaluate(element => { const r=element.getBoundingClientRect(),v=visualViewport;return {x:r.x,y:r.y,width:r.width,height:r.height,visibleWidth:v.width,visibleHeight:v.height,opacity:getComputedStyle(element).opacity,background:getComputedStyle(element).backgroundColor}; });
      assert.equal(modal.opacity, '1');
      assert.ok(modal.x >= -1 && modal.y >= -1 && modal.x + modal.width <= modal.visibleWidth + 1 && modal.y + modal.height <= modal.visibleHeight + 1, JSON.stringify(modal));
      await page.screenshot({ path: fileURLToPath(new URL(`${engine}-${width}-dialog.png`, out)) });
      await dialog.getByRole('button', { name: '确认操作', exact: true }).dblclick();
      if (width === 390) {
        await dialog.getByRole('alert').filter({ hasText: '暂时无法确认操作结果' }).waitFor();
        assert.equal((await readDetail()).user.balance, 225);
        await dialog.getByRole('button', { name: '确认操作', exact: true }).click();
      }
      await dialog.waitFor({ state: 'detached' }); await waitBalance(225);
      const afterGrant = await readDetail(); assert.equal(afterGrant.audit.length, 1);
      assert.equal(mutations.length, width === 390 ? 2 : 1);
      if (width === 390) assert.equal(mutations[0].request_id, mutations[1].request_id);
      async function act(label, reason, fields = {}) {
        await row.getByRole('button', { name: label, exact: true }).click();
        const popup = page.getByRole('alertdialog'); await popup.waitFor();
        if (fields.mode) await popup.getByLabel('调整方式', { exact: true }).selectOption(fields.mode);
        if (fields.amount !== undefined) await popup.getByLabel(fields.mode === 'set' ? '新的余额' : '积分数量', { exact: true }).fill(String(fields.amount));
        if (fields.role) await popup.getByLabel('账号权限', { exact: true }).selectOption(fields.role);
        await popup.getByLabel('操作原因（必填）', { exact: true }).fill(reason);
        await popup.getByRole('button', { name: '确认操作', exact: true }).click();
        await popup.waitFor({ state: 'detached' });
        await page.waitForFunction(id => document.querySelector(`#member-detail-${id}`)?.getAttribute('aria-busy') === 'false', user.id);
      }
      if (width === 390) {
        await act('管理积分', '验收：扣减5积分', { mode: 'deduct', amount: 5 }); await waitBalance(220);
        await act('管理积分', '验收：设定余额', { mode: 'set', amount: 230 }); await waitBalance(230);
        await act('禁用账号', '验收：异常使用复核'); await row.locator('.member-labels').getByText('已禁用', { exact: true }).waitFor();
        await act('恢复账号', '验收：申诉通过'); await row.locator('.member-labels').getByText('正常', { exact: true }).waitFor();
        await act('调整权限', '验收：授权管理员', { role: 'admin' }); await row.locator('.member-labels').getByText('管理员', { exact: true }).waitFor();
        await act('调整权限', '验收：恢复普通用户', { role: 'member' }); await row.locator('.member-labels').getByText('普通用户', { exact: true }).waitFor();
        await act('强制下线', '验收：撤销会话');
        const lifecycle = await readDetail(); assert.equal(lifecycle.user.balance, 230); assert.equal(lifecycle.audit.length, 8);
      }
      await row.getByRole('button', { name: /积分流水 · 最近20条/ }).click();
      await row.getByRole('button', { name: /管理记录 · 最近20条/ }).click();
      assert.equal(await page.getByText('PRIVATE_EPISODE_TITLE_NOT_FOR_ADMIN', { exact: true }).count(), 0);
      await row.getByText('验收：增加25积分', { exact: true }).waitFor();
      const geometry = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
      assert.ok(geometry.overflow <= 1, JSON.stringify(geometry));
      await page.screenshot({ path: fileURLToPath(new URL(`${engine}-${width}.png`, out)) });
      assert.deepEqual(errors, []);
      report.push({ engine, width, geometry, modal, mutationRequests: mutations.length, auditEntries: (await readDetail()).audit.length, passed: true });
      await page.close(); console.log(`PASS ${engine} ${width}: query, audited credits, confirmation and account controls`);
    }
    const selfPage = await context.newPage(); await selfPage.goto(`${origin}/dashboard/settings?section=members`);
    await selfPage.getByLabel('搜索用户', { exact: true }).fill(fixture.admin); await selfPage.getByText('找到 1 个账号', { exact: true }).waitFor();
    await selfPage.getByRole('button', { name: '查看 / 管理', exact: true }).click(); await selfPage.getByRole('button', { name: '管理积分', exact: true }).waitFor();
    for (const label of ['禁用账号', '调整权限', '强制下线']) assert.equal(await selfPage.getByRole('button', { name: label, exact: true }).count(), 0);
    await selfPage.close(); report.push({ engine, selfProtection: true, passed: true });
    for (const role of ['guest', 'member']) {
      const ctx = await browser.newContext(); if (role === 'member') await login(ctx, fixture.users[5].email);
      assert.equal((await ctx.request.get(`${origin}/api/admin/users`)).status(), role === 'guest' ? 401 : 403);
      const page = await ctx.newPage(); await page.goto(`${origin}/dashboard/settings?section=members`);
      if (role === 'guest') await page.getByRole('region', { name: '登录后可用' }).waitFor();
      else await page.getByText('需要管理员权限', { exact: true }).waitFor();
      assert.equal(await page.getByRole('heading', { name: '服务器用户', exact: true }).count(), 0);
      report.push({ engine, role, passed: true }); await ctx.close();
    }
  } finally { await context.close(); await browser.close(); }
}
await writeFile(new URL('report.json', out), JSON.stringify(report, null, 2));
