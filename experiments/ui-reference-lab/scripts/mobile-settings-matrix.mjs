import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { nativeFixture } from './mobile-episode-fixture.mjs';
import { compare, contextOptions, layerAnimations, MOBILE, settle, snapshot, startIsolatedWeb, WEB, widths } from './mobile-parity-helpers.mjs';

// Isolated evidence only: Web runs the .next-preview build with every /api read answered empty and every write
// rejected; iOS runs the formal routes over the shared fake Native transport. No device, network or user data.
const folder = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-settings/', import.meta.url);
mkdirSync(folder, { recursive: true });
const server = startIsolatedWeb();

async function webFixture(page, audit) {
  await page.route('**/api/**', route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    audit.requests.push(`${request.method()} ${path}`);
    if (request.method() !== 'GET') { audit.writes.push(`${request.method()} ${path}`); return route.fulfill({ status: 418, body: '{}' }); }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
}
const SAVED_ID = '00000000-0000-4000-8000-0000000000C1';
const savedWeb = { id: 1, provider_name: 'CPA / CLIProxyAPI', base_url: 'http://192.168.1.20:8317/v1', api_mode: 'chat_completions',
  model: 'gpt-fixture', reasoning_effort: 'default', enabled: true, is_active: true, has_api_key: true };
const savedDevice = { configuration: { id: SAVED_ID, scope: 'llm', provider: 'openAICompatible', name: 'CPA / CLIProxyAPI',
  baseURL: 'http://192.168.1.20:8317/v1', model: 'gpt-fixture', enabled: true, apiMode: 'chat_completions', reasoningEffort: 'default' },
  revision: 1, hasCredential: true, active: true };

/** Fake LintinProviders with the Native rules that matter to the page: key presence, revision, one current service. */
async function deviceProviders(page, initial) {
  await page.addInitScript(initial => {
    const bridge = window.Capacitor, original = bridge.nativePromise;
    const fake = window.providerFake = { profiles: structuredClone(initial), calls: [] };
    bridge.PluginHeaders.find(p => p.name === 'LintinProviders').methods =
      ['listProviders', 'saveProvider', 'deleteProvider', 'activateProvider', 'deactivateProvider', 'previewModels', 'testProvider'].map(name => ({ name, rtype: 'promise' }));
    bridge.nativePromise = async (plugin, method, options) => {
      if (plugin !== 'LintinProviders') return original(plugin, method, options);
      fake.calls.push({ method, options: structuredClone(options) });
      const all = () => ({ profiles: structuredClone(fake.profiles) });
      if (method === 'listProviders') return all();
      if (method === 'previewModels') { if (!options.apiKey && !options.profileID) throw Error('请填写 API Key 后拉取模型'); return { models: ['gpt-fixture', 'other-model'] }; }
      if (method === 'testProvider') return { message: '播客是一种以音频为主、可订阅收听的节目形式。' };
      const current = fake.profiles.find(p => p.configuration.id === (options.id ?? options.configuration?.id));
      if (method === 'saveProvider') {
        if (fake.failNext) { const message = fake.failNext; fake.failNext = null; throw Error(message); }
        if (current && current.revision !== options.expectedRevision) throw Error('配置已变化，请刷新后重试。');
        const hasCredential = options.credentialAction === 'replace' || (options.credentialAction === 'keep' && Boolean(current?.hasCredential));
        if (options.configuration.enabled && !hasCredential) throw Error('启用此配置前需要设置密钥。');
        const next = { configuration: structuredClone(options.configuration), revision: (current?.revision ?? 0) + 1, hasCredential,
          active: Boolean(current?.active) && options.configuration.enabled };
        fake.profiles = [...fake.profiles.filter(p => p !== current), next];
        return { profile: structuredClone(next) };
      }
      if (method === 'activateProvider') {
        const scope = current.configuration.scope;
        fake.profiles.forEach(p => { if (p.configuration.scope === scope) p.active = p.configuration.id === options.id; });
        return all();
      }
      if (method === 'deactivateProvider') { current.active = false; return all(); }
      if (method === 'deleteProvider') {
        if (current?.active) throw Error('请先启用另一个服务，再删除当前服务');
        fake.profiles = fake.profiles.filter(p => p !== current);
        return all();
      }
      throw Error('Unexpected provider method ' + method);
    };
  }, initial);
}

async function developerStates(browser, width, side) {
  const context = await browser.newContext(contextOptions(width));
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const page = await context.newPage(), errors = [], audit = { requests: [], writes: [] };
  page.on('pageerror', error => errors.push(String(error)));
  if (side === 'web') {
    await webFixture(page, audit);
    await page.route('**/api/ai/providers', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([savedWeb]) }));
  } else { await nativeFixture(page, { id: 1, title: '设置对照' }); await deviceProviders(page, [savedDevice]); }
  await open(page, side, '/dashboard/settings?section=developer');
  await page.locator('.ai-settings-card').waitFor();
  await page.locator('.developer-active-status').filter({ hasText: '使用中' }).waitFor();
  await settle(page);
  const result = { saved: await snapshot(page, '.settings-section-content') };
  await page.locator('.developer-disclosure > summary').click();
  await settle(page);
  result.advanced = await snapshot(page, '.settings-section-content');
  await page.getByRole('button', { name: '删除服务', exact: true }).click();
  await page.getByRole('dialog').waitFor();
  await settle(page);
  result.deleteCurrent = await snapshot(page, '.settings-section-content');
  await page.waitForTimeout(1500);
  await context.close();
  return { result, errors, writes: audit.writes };
}

// The device's five built-ins with no saved key, as the Web API would describe the same state.
const asrWeb = [['elevenlabs', 'ElevenLabs', 'https://api.elevenlabs.io/v1', 'scribe_v2', true, ['transcription', 'word_timestamps', 'segment_timestamps', 'speaker_diarization']],
  ['deepinfra', 'DeepInfra', 'https://api.deepinfra.com/v1/inference', 'Qwen/Qwen3-ASR-1.7B', false, ['transcription', 'word_timestamps', 'segment_timestamps']],
  ['assemblyai', 'AssemblyAI', 'https://api.assemblyai.com/v2', 'universal-3-5-pro', true, ['transcription', 'word_timestamps', 'segment_timestamps', 'speaker_diarization']],
  ['tingwu', 'Alibaba Tongyi Tingwu / 通义听悟', 'https://tingwu.cn-beijing.aliyuncs.com', 'tingwu-offline-2023-09-30', false, ['transcription', 'word_timestamps', 'segment_timestamps', 'speaker_diarization']],
  ['local', 'Local ASR', '', 'mlx-community/whisper-large-v3-turbo', false, ['transcription', 'segment_timestamps']],
].map(([type, name, base, model, available, capabilities], index) => ({ id: index + 1, provider_type: type, display_name: name, base_url: base,
  selected_model: model, enabled: false, adapter_status: available ? 'available' : 'planned', capabilities, active_for_tasks: [],
  last_probe_at: null, last_probe_status: null, last_probe_message: null, builtin: true, credentials: [], ready_credential_count: 0 }));

async function asrState(browser, width, side) {
  const context = await browser.newContext(contextOptions(width));
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const page = await context.newPage(), errors = [], audit = { requests: [], writes: [] };
  page.on('pageerror', error => errors.push(String(error)));
  if (side === 'web') {
    await webFixture(page, audit);
    await page.route('**/api/asr/providers', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(asrWeb) }));
  } else { await nativeFixture(page, { id: 1, title: '设置对照' }); await deviceProviders(page, []); }
  await open(page, side, '/dashboard/settings?section=developer&provider=asr');
  await page.locator('.asr-provider-settings').waitFor();
  await settle(page);
  // Platform copy: Web's multi-key pool vs the device's one key per service. The device note is measured with Web's
  // wording so that only this documented sentence differs; every other node, style and position is still compared.
  if (side === 'mobile') await page.locator('.asr-credential-panel .asr-section-heading p').evaluate(node => {
    node.textContent = '同一供应商可保存多个 Key。只显示标签和健康状态，Key 本身存入 macOS 钥匙串且不会返回浏览器。';
  });
  const snap = await snapshot(page, '.settings-section-content');
  await page.waitForTimeout(1500);
  await context.close();
  return { snap: { ...snap, nodes: snap.nodes.map(node => node.text.startsWith('本机每个服务保存一个 Key') || node.text.startsWith('同一供应商可保存多个 Key') ? { ...node, text: 'credential-note' } : node) },
    errors, writes: audit.writes };
}

async function open(page, side, route) {
  await page.goto(side === 'web' ? `${WEB}${route}` : `${MOBILE}/#${route}`);
  await page.evaluate(() => document.fonts.ready);
}
async function openSection(page, name) {
  const width = page.viewportSize().width;
  const link = width <= 900 ? page.locator('.settings-mobile-index a').filter({ hasText: name })
    : page.locator('.settings-section-nav a').filter({ hasText: name });
  await link.click();
  // Phones title the full-screen section in its own header; wider layouts use the section intro heading.
  await page.locator('.settings-page.settings-detail .settings-section-content h1:visible').filter({ hasText: name }).waitFor();
}

async function states(page, side) {
  const result = {};
  await open(page, side, '/dashboard/billing');
  await page.locator('.billing-demo-page').waitFor();
  await settle(page);
  result.billing = await snapshot(page, '.billing-demo-page');
  await page.locator('.billing-demo-page a[href$="/dashboard/settings"]').click();
  await page.locator('.settings-page').waitFor();
  await settle(page);
  result.index = await snapshot(page, '.settings-page');
  await openSection(page, '通用');
  result.motion = await layerAnimations(page, '.settings-page');
  await settle(page);
  result.general = await snapshot(page, '.settings-page');
  await page.locator('.settings-size-options button[aria-label="特大"]').click();
  await page.locator('.settings-font-preview').click();
  await settle(page);
  result.generalXL = await snapshot(page, '.settings-page');
  await page.locator('.settings-theme-options button').filter({ hasText: '深色' }).click();
  await settle(page);
  result.generalDark = await snapshot(page, '.settings-page');
  await page.locator('.settings-theme-options button').filter({ hasText: '浅色' }).click();
  await page.locator('.settings-size-options button[aria-label="中"]').click();
  for (const name of ['账户', '连接']) {
    if (page.viewportSize().width <= 900) {
      await page.locator('.settings-mobile-header button').click();
      await page.locator('.settings-page.settings-index').waitFor();
    }
    await openSection(page, name);
    await settle(page);
    result[name] = await snapshot(page, '.settings-page');
  }
  await page.locator('.settings-connection-row').filter({ hasText: 'Obsidian' }).getByRole('button').click();
  await page.getByRole('dialog').waitFor();
  result.connectionDialog = await snapshot(page, '.settings-page');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  if (page.viewportSize().width <= 900) {
    await page.locator('.settings-mobile-header button').click();
    await page.locator('.settings-page.settings-index').waitFor();
  }
  await openSection(page, '开发者');
  await settle(page);
  // The Developer body is the documented platform difference (Web HTTP profiles vs Native Keychain profiles);
  // its shared frame — heading, and on phones the full-screen header — must still match.
  result.developerFrame = await snapshot(page, page.viewportSize().width <= 900 ? '.settings-mobile-header' : '.settings-section-content .settings-section-heading');
  // Developer › LLM is the same Web model-service form on both platforms (empty: a new-service draft).
  await page.locator('.ai-settings-card').waitFor();
  await settle(page);
  result.developerEmpty = await snapshot(page, '.settings-section-content');
  return result;
}

async function mobileJourney(browser, width) {
  const context = await browser.newContext(contextOptions(width));
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await nativeFixture(page, { id: 1, title: '设置旅程' });
  await deviceProviders(page, []);
  await open(page, 'mobile', '/dashboard/home');
  // "You" in the bottom navigation (phones) or the account menu reaches the Billing DEMO page and then Settings.
  if (width < 1024) await page.locator('.mobile-nav a[href$="/dashboard/billing"]').click();
  else await page.goto(`${MOBILE}/#/dashboard/billing`);
  await page.locator('.billing-demo-page').waitFor();
  await page.locator('.billing-demo-page a[href$="/dashboard/settings"]').click();
  await page.locator('.settings-page').waitFor();
  assert.match(page.url(), /#\/dashboard\/settings$/);
  await openSection(page, '账户');
  assert.match(page.url(), /#\/dashboard\/settings\?section=account$/);
  const nickname = page.getByRole('textbox', { name: '昵称', exact: true });
  await nickname.fill('本机昵称'); await nickname.blur();
  await page.getByRole('status').filter({ hasText: '昵称只保存在这台电脑上。' }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('pnlab-demo-nickname')), '本机昵称');
  await page.getByRole('button', { name: '删除账户', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'DEMO：未删除账户或本地数据。' }).waitFor();
  if (width <= 900) {
    // Full-screen section: the shell under it is inert; Back returns to the index and restores focus to the category.
    assert.equal(await page.locator('.mobile-nav').evaluate(node => node.inert), true);
    await page.locator('.settings-mobile-header button').click();
    await page.locator('.settings-page.settings-index').waitFor();
    assert.match(page.url(), /#\/dashboard\/settings$/);
    await page.waitForFunction(() => document.activeElement?.matches('.settings-mobile-index a[href="?section=account"]'));
    assert.equal(await page.locator('.mobile-nav').evaluate(node => node.inert), false);
    // The system back gesture from a section also returns to the index, not past it.
    await openSection(page, '通用');
    await page.goBack();
    await page.locator('.settings-page.settings-index').waitFor();
  }
  // Theme and content size persist and reach the episode reading type.
  await openSection(page, '通用');
  await page.locator('.settings-theme-options button').filter({ hasText: '深色' }).click();
  await page.locator('.settings-size-options button[aria-label="大"]').click();
  await page.reload();
  await page.locator('.settings-page').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.contentSize), 'l');
  // LAN CPA through the Web form over the device ports: preset → address/key → fetch models → save → enable → test.
  await page.evaluate(() => { localStorage.clear(); });
  await page.goto(`${MOBILE}/#/dashboard/settings?section=developer`);
  await page.locator('.ai-settings-card').waitFor();
  await page.locator('.developer-add-service > summary').click();
  await page.locator('[data-provider-preset="cpa-local"]').filter({ hasText: '局域网 CPA / CLIProxyAPI' }).click();
  await page.getByPlaceholder('https://provider.example/v1').fill('http://192.168.1.20:8317/v1');
  await page.locator('.developer-key-field input').fill('sk-lan-fixture');
  await page.getByRole('button', { name: '拉取模型', exact: true }).click();
  await page.getByText('读取到 2 个模型。').waitFor();
  await page.getByRole('combobox', { name: '选择已读取的模型', exact: true }).click();
  await page.getByRole('option', { name: 'gpt-fixture', exact: true }).click();
  await page.getByRole('button', { name: '保存档案', exact: true }).click();
  await page.getByText('模型配置已保存。').waitFor();
  await page.getByRole('button', { name: '启用', exact: true }).click();
  await page.getByText('已切换到 gpt-fixture。').waitFor();
  await page.locator('.developer-active-status').filter({ hasText: '使用中' }).waitFor();
  await page.getByRole('button', { name: '测试', exact: true }).click();
  await page.getByText(/^测试成功：播客是一种/).waitFor();
  const providerCalls = await page.evaluate(() => window.providerFake.calls);
  const saves = providerCalls.filter(call => call.method === 'saveProvider');
  assert.equal(saves[0].options.configuration.apiMode, 'chat_completions');
  assert.equal(saves[0].options.configuration.baseURL, 'http://192.168.1.20:8317/v1');
  assert.equal(saves[0].options.credentialAction, 'replace');
  assert.equal(saves[0].options.configuration.enabled, false, 'Save profile does not enable');
  assert.equal(saves[1].options.configuration.enabled, true, 'Enable saves enabled first');
  // The bridge carries JSON: an unset profile ID is simply absent (no saved key may be used for a draft).
  assert.deepEqual(JSON.parse(JSON.stringify(providerCalls.find(call => call.method === 'previewModels').options)),
    { baseURL: 'http://192.168.1.20:8317/v1', apiKey: 'sk-lan-fixture' });
  assert.equal(providerCalls.filter(call => call.method === 'activateProvider').length, 1);
  assert.equal(await page.locator('.developer-key-field input').inputValue(), '', 'the typed key is cleared after saving');
  // The current service cannot be deleted (Web rule, no confirm action offered).
  await page.getByRole('button', { name: '删除服务', exact: true }).click();
  await page.getByRole('dialog').getByText('这是当前服务，请先启用另一个服务再删除。').waitFor();
  assert.equal(await page.getByRole('dialog').getByRole('button', { name: '删除', exact: true }).count(), 0);
  await page.keyboard.press('Escape');
  // Deep link from transcript management opens Developer › ASR: the Web panel over the device's Keychain services.
  await page.goto(`${MOBILE}/#/dashboard/settings?section=developer&provider=asr`);
  await page.locator('.settings-section-content h1:visible').filter({ hasText: '开发者' }).waitFor();
  await page.locator('.developer-provider-tabs [role="tab"][aria-selected="true"]').filter({ hasText: 'ASR 转录 API' }).waitFor();
  const asrPanel = page.locator('.asr-provider-settings');
  await asrPanel.locator('.asr-profile-editor h3').filter({ hasText: 'ElevenLabs' }).waitFor();
  await asrPanel.getByText(/本机每个服务保存一个 Key/).waitFor();
  await asrPanel.locator('.asr-add-credential input').first().fill('主凭据');
  await asrPanel.locator('.asr-add-credential input[type="password"]').fill('sk-asr-fixture');
  await asrPanel.getByRole('button', { name: '添加凭据', exact: true }).click();
  await page.getByText('API Key 已安全保存。').waitFor();
  await asrPanel.locator('.asr-credential-list article.ready').filter({ hasText: '主凭据' }).waitFor();
  assert.equal(await asrPanel.locator('.asr-credential-actions button').first().isDisabled(), true, 'one key per device service: no separate on/off');
  assert.equal(await asrPanel.locator('.asr-paid-trigger').isDisabled(), true, 'no paid verification on the device');
  await asrPanel.locator('.asr-profile-controls .enable-switch input').first().check();
  await asrPanel.locator('.asr-task-switch input').check();
  // A failed save is reported and changes nothing; the retry then saves once.
  await page.evaluate(() => { window.providerFake.failNext = '保存配置失败测试'; });
  await asrPanel.getByRole('button', { name: '保存 ASR 档案', exact: true }).click();
  await page.getByRole('status').filter({ hasText: '保存配置失败测试' }).waitFor();
  assert.equal(await page.evaluate(() => window.providerFake.profiles.find(p => p.configuration.scope === 'asr').configuration.enabled), false);
  await asrPanel.getByRole('button', { name: '保存 ASR 档案', exact: true }).click();
  await page.getByText('ASR 档案已保存。').waitFor();
  await asrPanel.getByRole('combobox', { name: '选择转录服务', exact: true }).filter({ hasText: 'ElevenLabs · 当前默认' }).waitFor();
  const asrCalls = await page.evaluate(() => window.providerFake.calls);
  const asrSaves = asrCalls.filter(call => call.method === 'saveProvider' && call.options.configuration.scope === 'asr');
  // Key added (service still off), the failed enable, then the successful retry.
  assert.deepEqual(asrSaves.map(call => [call.options.credentialAction, call.options.configuration.enabled]), [['replace', false], ['keep', true], ['keep', true]]);
  assert.equal(asrSaves[0].options.configuration.provider, 'elevenLabs');
  assert.equal(asrCalls.filter(call => call.method === 'activateProvider').length, 2, 'LLM enable earlier + ASR episode processing now');
  await asrPanel.getByRole('button', { name: '检查已保存配置（零上传）', exact: true }).click();
  await page.getByText('配置检查：Configuration is saved. No network request or audio upload was performed.').waitFor();
  // An adapter the device does not have keeps Web's own "not implemented" state.
  await asrPanel.getByRole('combobox', { name: '选择转录服务', exact: true }).click();
  await page.getByRole('option', { name: 'DeepInfra', exact: true }).click();
  await asrPanel.locator('.asr-adapter-notice').waitFor();
  assert.equal(await asrPanel.locator('.asr-profile-controls .enable-switch input').first().isDisabled(), true);
  const layout = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  assert.ok(layout.scroll <= layout.client + 1, 'no horizontal overflow');
  const calls = await page.evaluate(() => window.episodeTest.calls.map(call => call.method));
  assert.ok(calls.every(method => !['saveProvider', 'deleteProvider', 'saveKnowledgeCapability'].includes(method)), 'reading settings writes nothing');
  assert.deepEqual(errors, []);
  await context.close();
  return { width, passed: true };
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = { parity: [], journey: [] };
try {
  await server.ready();
  for (const width of widths) {
    console.log('Settings parity', width);
    const sides = {};
    for (const side of ['web', 'mobile']) {
      const context = await browser.newContext(contextOptions(width));
      await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      const page = await context.newPage(), errors = [], audit = { requests: [], writes: [] };
      page.on('pageerror', error => errors.push(String(error)));
      if (side === 'web') await webFixture(page, audit); else { await nativeFixture(page, { id: 1, title: '设置对照' }); await deviceProviders(page, []); }
      const result = await states(page, side);
      await page.waitForTimeout(1500);
      await page.screenshot({ path: new URL(`${width}-${side}.png`, folder).pathname });
      sides[side] = { result, errors, audit };
      await context.close();
    }
    const developer = { web: await developerStates(browser, width, 'web'), mobile: await developerStates(browser, width, 'mobile') };
    // Documented platform preset: the Add menu names a CPA on this computer (Web) or on a LAN Mac (iOS). Only that
    // label may differ; its node, style and geometry are still compared.
    const presetLabel = snap => ({ ...snap, nodes: snap.nodes.map(node => node.text === '局域网 CPA / CLIProxyAPI' ? { ...node, text: '本机 CPA / CLIProxyAPI' } : node) });
    for (const name of ['developerEmpty']) sides.mobile.result[name] = presetLabel(sides.mobile.result[name]);
    for (const name of Object.keys(developer.web.result)) { sides.web.result['developer-' + name] = developer.web.result[name]; sides.mobile.result['developer-' + name] = presetLabel(developer.mobile.result[name]); }
    sides.web.errors.push(...developer.web.errors); sides.mobile.errors.push(...developer.mobile.errors); sides.web.audit.writes.push(...developer.web.writes);
    const asr = { web: await asrState(browser, width, 'web'), mobile: await asrState(browser, width, 'mobile') };
    sides.web.result['developer-asr'] = asr.web.snap; sides.mobile.result['developer-asr'] = asr.mobile.snap;
    sides.web.errors.push(...asr.web.errors); sides.mobile.errors.push(...asr.mobile.errors); sides.web.audit.writes.push(...asr.web.writes);
    if (process.env.SETTINGS_DUMP) writeFileSync(new URL(`${width}-developer-snapshots.json`, folder), JSON.stringify(developer, null, 1));
    const names = Object.keys(sides.web.result).filter(name => name !== 'motion');
    report.parity.push({ width, comparisons: names.map(name => compare(`${width}:${name}`, sides.web.result[name], sides.mobile.result[name])),
      motionEqual: JSON.stringify(sides.web.result.motion) === JSON.stringify(sides.mobile.result.motion),
      motion: { web: sides.web.result.motion, mobile: sides.mobile.result.motion },
      webErrors: sides.web.errors, mobileErrors: sides.mobile.errors, webWrites: sides.web.audit.writes });
  }
  for (const width of widths) { console.log('Settings journey', width); report.journey.push(await mobileJourney(browser, width)); }
} finally {
  writeFileSync(new URL('report.json', folder), JSON.stringify(report, null, 2));
  console.log(folder.pathname);
  await browser.close(); server.stop();
}
const failures = report.parity.flatMap(entry => [...entry.comparisons.filter(item => item.issueCount), ...(entry.motionEqual ? [] : [`${entry.width} motion`]),
  ...entry.webErrors, ...entry.mobileErrors, ...entry.webWrites]);
if (failures.length) { console.error(JSON.stringify(failures, null, 2).slice(0, 8000)); process.exitCode = 1; }
else console.log('PASS', report.parity.map(entry => `${entry.width}: ${entry.comparisons.map(item => `${item.label.split(':')[1]} ${item.nodes}n ${item.maxGeometry.toFixed(3)}px`).join(', ')}`).join('\n'));
