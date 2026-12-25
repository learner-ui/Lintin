import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { podcastNativeFixture, podcastDetailNativeData } from './mobile-podcast-detail-fixture.mjs';
import { contextOptions, settle, widths, MOBILE, WEB, snapshot, compare, layerAnimations, startIsolatedWeb } from './mobile-parity-helpers.mjs';

// In-memory bridge/API fixture on loopback only. No real email, credentials or hosted data are used.
const folder = new URL('../artifacts/2026-10-30-mobile-cloud/', import.meta.url);
mkdirSync(folder, { recursive: true });
const data = podcastDetailNativeData();
const first = data.episodes[0];
const row = { id: first.id, podcast_id: first.podcastID, title: '云端登录与同步测试', podcast_title: first.podcastTitle,
  published_at: first.publishedAt, duration_seconds: 600, play_position_seconds: 42, starred: 0, completed: 0,
  is_read: 0, workspace_ready: true, description: '账号隔离测试内容', media: { kind: 'audio', source_url: 'https://fixture.invalid/audio.mp3' } };
const detail = { episode: row, title: row.title, media: row.media, transcript_markdown: '这里是服务器保存的逐字稿。',
  sections: [], segments: [], sentences: [
    { id: 0, start_seconds: 0, end_seconds: 20, text: '这里是服务器保存的逐字稿。', kind: 'sentence', source: 'transcript_raw' },
    { id: 1, start_seconds: 20, end_seconds: 40, text: '切换账号不会合并本地资料。', kind: 'sentence', source: 'transcript_raw' },
  ], insights: { summary: '', outline: [], mindmap: { name: '', children: [] }, keywords: [], top_takeaways: [] },
  state: { starred: 0, completed: 0, queued: 0, is_read: 0, play_position_seconds: 42, list_name: null },
  highlights: [], clips: [], ai: { knowledge: { run_id: 'fixture', provider: 'fixture', model: 'fixture', api_mode: 'fixture',
    reasoning_effort: '', input_sha256: 'fixture', created_at: '2026-10-30T00:00:00Z',
    output: { summary: '服务器已经生成的摘要，不会再次调用模型。', takeaways: ['本地与云端使用独立的数据范围。'],
      keywords: [{ keyword: '同步', explanation: '同一账号的数据。' }], mindmap: { name: '同步', children: [] }, highlights: [] } },
    settings: { enabled: true, configured: true, active_provider_id: 1, providers: [] } },
  navigation: {}, related: [], quality: { has_audio: false, can_stream: true, has_corrected: false, workspace_ready: true, audio_source: 'remote' } };

async function install(page) {
  await podcastNativeFixture(page, data);
  await page.addInitScript(({ row, detail }) => {
    localStorage.setItem(`lintin:transcript-offset:episode:${row.id}`, '25');
    const api = window.cloudQA = { mode: 'local', calls: [], failRead: false, detail, row, codes: 0 };
    const native = window.Capacitor.nativePromise;
    window.Capacitor.PluginHeaders.push({ name: 'Keyboard', methods: [
      ...['setResizeMode', 'setAccessoryBarVisible', 'removeListener'].map(name => ({ name, rtype: 'promise' })),
      { name: 'addListener', rtype: 'callback' },
    ] });
    window.Capacitor.PluginHeaders.push({ name: 'LintinCloud', methods: [
      ...['restore', 'requestCode', 'verify', 'selectLocal', 'request', 'cancel', 'removeListener'].map(name => ({ name, rtype: 'promise' })),
      { name: 'addListener', rtype: 'callback' },
    ] });
    const state = () => api.mode === 'local' ? { mode: 'local', scope: 'local' } : { mode: 'cloud', scope: 'fixture-account-7', user: { id: 7, email: 'reader@example.test', role: 'member', status: 'active' } };
    window.Capacitor.nativePromise = async (plugin, method, options = {}) => {
      if (plugin === 'Keyboard') return {};
      if (plugin === 'LintinLibrary' && api.mode === 'cloud' && ['playerState', 'playEpisode', 'playerCommand', 'queueState', 'queueMetadata', 'queueCommand'].includes(method)
        && options.libraryScope !== 'fixture-account-7') throw Error(`Missing account scope on ${method}`);
      if (plugin !== 'LintinCloud') return native(plugin, method, options);
      api.calls.push({ method, options });
      if (method === 'restore') return state();
      if (method === 'requestCode') { api.codes++; return { sent: true }; }
      if (method === 'verify') {
        if (options.code !== '123456') throw Error('验证码无效或已过期，请检查后重试。');
        api.mode = 'cloud'; return state();
      }
      if (method === 'selectLocal') { api.mode = 'local'; return state(); }
      if (method === 'cancel' || method === 'removeListener') return {};
      if (method !== 'request' || options.scope !== 'fixture-account-7' || api.mode !== 'cloud') throw Error('invalid scope');
      const url = new URL(options.path, 'https://fixture.invalid');
      let result;
      if (url.pathname === '/api/user/credits') result = { credits: { user_id: 7, balance: 200, total_earned: 200, total_spent: 0, last_checkin_date: null, checked_in_today: false } };
      else if (url.pathname === '/api/episodes') { if (api.failRead) throw Error('测试断网：无法读取云端'); result = [api.row]; }
      else if (url.pathname === `/api/episodes/${row.id}`) result = api.detail;
      else if (url.pathname === `/api/episodes/${row.id}/state` && options.method === 'PUT') {
        const body = JSON.parse(options.body); Object.assign(api.detail.state, body); Object.assign(api.row, body); result = api.detail.state;
      } else if (url.pathname === '/api/lists') result = [];
      else throw Error(`Unexpected cloud request ${options.method} ${url.pathname}`);
      return { json: JSON.stringify(result) };
    };
  }, { row, detail });
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const web = startIsolatedWeb(); // Isolated NEXT_PUBLIC_PNLAB_HOSTED=1 preview build, never the user's service.
const report = [];
try {
  await web.ready();
  for (const width of widths) {
    const context = await browser.newContext(contextOptions(width));
    const page = await context.newPage(), errors = [], forbidden = [];
    page.on('pageerror', error => errors.push(String(error)));
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname !== '127.0.0.1') return route.abort();
      if (url.pathname.startsWith('/api/')) { forbidden.push(url.pathname); return route.abort(); }
      return route.continue();
    });
    await install(page);
    await page.goto(`${MOBILE}/#/login`);
    await page.getByLabel('邮箱', { exact: true }).fill('reader@example.test');
    await settle(page);
    const loginSnapshot = await snapshot(page, 'main');
    await page.screenshot({ path: new URL(`${width}-login.png`, folder).pathname, fullPage: true });
    await page.getByRole('button', { name: '发送验证码', exact: true }).click();
    await page.getByLabel('验证码', { exact: true }).fill('000000');
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '验证码无效' }).waitFor();
    await page.getByLabel('验证码', { exact: true }).fill('123456');
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await page.locator('.library-episode-row').first().waitFor();
    await settle(page);
    const librarySnapshot = await snapshot(page, '.episodes-library-page');
    await page.screenshot({ path: new URL(`${width}-library.png`, folder).pathname, fullPage: true });
    await page.getByRole('button', { name: `更多操作：${row.title}` }).click();
    const mobileAnimation = await layerAnimations(page, '.library-episode-control-layer');
    await page.getByRole('dialog').waitFor(); await settle(page);
    const actionsSnapshot = await snapshot(page, '.episodes-library-page');
    await page.screenshot({ path: new URL(`${width}-row-actions.png`, folder).pathname, fullPage: true });
    await page.keyboard.press('Escape');
    await page.locator('.library-episode-control-layer').waitFor({ state: 'detached' });
    await page.evaluate(() => { window.cloudQA.failRead = true; });
    await page.getByRole('button', { name: '刷新当前节目列表', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '测试断网' }).waitFor();
    assert.equal(await page.locator('.library-episode-row').count(), 1, 'failure retains the last server list');
    await page.evaluate(() => { window.cloudQA.failRead = false; });
    await page.getByRole('button', { name: '重试', exact: true }).click();
    await page.locator('.library-inline-state.is-error').waitFor({ state: 'detached' });
    await page.getByRole('link', { name: row.title, exact: true }).click();
    await page.getByText('服务器已经生成的摘要，不会再次调用模型。', { exact: true }).waitFor();
    await settle(page);
    await page.screenshot({ path: new URL(`${width}-summary.png`, folder).pathname, fullPage: true });
    // Use formal route parameters; same navigation owner as native local pages.
    await page.evaluate(id => { window.location.hash = `/dashboard/episodes/${id}?tab=transcript&layout=content`; }, row.id);
    await page.getByText('这里是服务器保存的逐字稿。', { exact: true }).first().waitFor();
    await settle(page);
    await page.screenshot({ path: new URL(`${width}-transcript.png`, folder).pathname, fullPage: true });
    await page.getByRole('button', { name: '更多逐字稿操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '调整时间偏移', exact: true }).click();
    await page.getByRole('dialog').waitFor();
    assert.equal(await page.getByLabel('秒', { exact: true }).inputValue(), '0', 'cloud does not inherit local same-ID offset');
    await page.getByLabel('秒', { exact: true }).fill('5');
    await page.getByRole('button', { name: '应用', exact: true }).click();
    assert.deepEqual(await page.evaluate(id => [localStorage.getItem(`lintin:transcript-offset:episode:${id}`),
      localStorage.getItem(`lintin:transcript-offset:cloud:7:episode:${id}`)], row.id), ['25', '5']);
    await page.locator('.episode-primary-actions .play-button').click();
    await page.waitForFunction(() => window.podcastTest.calls.some(call => call.method === 'playEpisode'));
    await page.evaluate(() => { window.location.hash = '/dashboard/settings?section=account'; });
    await page.getByRole('button', { name: '退出云端账号', exact: true }).waitFor();
    await settle(page);
    await page.screenshot({ path: new URL(`${width}-account.png`, folder).pathname, fullPage: true });
    await page.getByRole('button', { name: '退出云端账号', exact: true }).click();
    await page.getByRole('button', { name: '登录云端账号', exact: true }).waitFor();
    await page.waitForTimeout(3000);
    const evidence = await page.evaluate(() => ({
      cloudCalls: window.cloudQA.calls.map(call => ({ method: call.method, path: call.options.path })),
      localCatalogueCalls: window.podcastTest.calls.filter(call => ['getEpisode', 'setEpisodeState', 'listEpisodes'].includes(call.method)),
      visualWidth: visualViewport.width, clientWidth: document.documentElement.clientWidth,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    assert.deepEqual(errors, []); assert.deepEqual(forbidden, []); assert.deepEqual(evidence.localCatalogueCalls, []);
    assert.ok(evidence.overflow <= 1, `overflow ${width}: ${evidence.overflow}`);
    const referenceContext = await browser.newContext(contextOptions(width));
    await referenceContext.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname !== '127.0.0.1') return route.abort();
      if (url.pathname === '/api/episodes') return route.fulfill({ contentType: 'application/json', body: JSON.stringify(['queued', 'history'].includes(url.searchParams.get('state')) ? [] : [row]) });
      if (url.pathname === '/api/auth/me') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ user: { id: 7, email: 'reader@example.test', role: 'member', status: 'active' } }) });
      if (url.pathname.startsWith('/api/')) return route.fulfill({ contentType: 'application/json', body: '{}' });
      return route.continue();
    });
    const reference = await referenceContext.newPage();
    await reference.goto(`${WEB}/login`); await reference.getByLabel('邮箱', { exact: true }).fill('reader@example.test'); await settle(reference);
    const loginParity = compare(`${width}:login`, await snapshot(reference, 'main'), loginSnapshot);
    await reference.goto(`${WEB}/dashboard/episodes`); await reference.locator('.library-episode-row').waitFor(); await settle(reference);
    const libraryParity = compare(`${width}:library`, await snapshot(reference, '.episodes-library-page'), librarySnapshot);
    await reference.getByRole('button', { name: `更多操作：${row.title}` }).click();
    const webAnimation = await layerAnimations(reference, '.library-episode-control-layer');
    assert.deepEqual(mobileAnimation, webAnimation);
    await settle(reference);
    const actionsParity = compare(`${width}:row-actions`, await snapshot(reference, '.episodes-library-page'), actionsSnapshot);
    await referenceContext.close();
    report.push({ width, ...evidence, errors, forbidden, animations: { web: webAnimation, mobile: mobileAnimation }, parity: [loginParity, libraryParity, actionsParity] });
    writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2));
    for (const parity of [loginParity, libraryParity, actionsParity]) assert.equal(parity.issueCount, 0, JSON.stringify(parity));
    await context.close(); console.log(`PASS cloud flow ${width}`);
  }
} finally { await browser.close(); web.stop(); }
