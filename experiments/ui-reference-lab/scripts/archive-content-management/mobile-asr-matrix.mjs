// Archived 2026-09-30: content management was explicitly removed by the user.
import { openContentManagement, closeContentManagement } from './mobile-content-navigation.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { verifyTranscriptReader } from '../mobile-transcript-check.mjs';
import { verifyFormalEpisodeChat } from '../mobile-episode-chat-formal-check.mjs';

const out = new URL('../../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-asr/', import.meta.url);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 768, hasTouch: width <= 768 });
    context.setDefaultTimeout(20000);
    const page = await context.newPage(); const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    await page.addInitScript(() => {
      window.CapacitorCustomPlatform = { name: 'ios' };
      const profile = { configuration: { id: '00000000-0000-4000-8000-000000000002', scope: 'asr', provider: 'assemblyAI',
        name: '测试转录服务', baseURL: 'https://provider.invalid/v2', model: 'chosen-model', enabled: true, apiMode: 'auto', reasoningEffort: 'default' },
        revision: 1, hasCredential: true, active: false };
      const state = JSON.parse(sessionStorage.getItem('asrFixture') || 'null') || { episodeID: 1, transcriptRevision: 0 };
      const control = window.asrTest = { calls: [], posts: 0, lostResponse: false, deleteFail: false, stateFail: false,
        delay: 20, profiles: [profile], state, requests: [], pageFail: false, segmentDelay: 0, providerFail: false, actionDelay: 180 };
      const persist = () => sessionStorage.setItem('asrFixture', JSON.stringify(state));
      window.completeASR = () => {
        state.transcriptRevision++;
        state.transcript = { episodeID: 1, taskID: state.task.id, revision: state.transcriptRevision,
          rawSHA256: 'a'.repeat(64), language: 'zh', segmentCount: 3000, contentBytes: 300000 };
        state.task.status = 'COMPLETED'; state.task.errorCode = null; persist();
      };
      const listeners = new Map(); let listenerID = 0;
      const chat = { episodeID: 1, revision: 0, messagesJSON: '[]' };
      const queue = { revision: 0, episodeIDs: [], currentEpisodeID: null };
      // 'imported': a recording imported on the device (no enclosure); 'none': neither source (transcription impossible).
      const source = sessionStorage.getItem('asrSource');
      const audio = source === 'imported' ? { hasLocalAudio: true, remoteAudioUrl: null, audioOrigin: 'imported' }
        : source === 'none' ? { hasLocalAudio: false, remoteAudioUrl: null } : { hasLocalAudio: false, remoteAudioUrl: 'https://audio.invalid/one.mp3' };
      const episode = { id: 1, title: '真实边界隔离测试单集', podcastTitle: '测试播客', podcastID: 1, positionSeconds: 0,
        ...audio, durationSeconds: 6000 };
      window.Capacitor = {
        PluginHeaders: [
          { name: 'LintinASR', methods: ['episodeState', 'start', 'cancel', 'resumeRemote', 'segments', 'deleteTranscript'].map(name => ({ name, rtype: 'promise' })) },
          { name: 'LintinEpisodeChat', methods: ['history', 'saveHistory'].map(name => ({ name, rtype: 'promise' })) },
          { name: 'LintinProviders', methods: [{ name: 'listProviders', rtype: 'promise' }] },
          { name: 'LintinKnowledge', methods: ['episodeState', 'models', 'translations'].map(name => ({ name, rtype: 'promise' })) },
          { name: 'LintinClips', methods: [{ name: 'episodeClips', rtype: 'promise' }] },
          { name: 'LintinSavedLists', methods: [{ name: 'all', rtype: 'promise' }] },
          { name: 'LintinLibrary', methods: [...['capabilities', 'listEpisodes', 'getEpisode', 'listSubscriptions', 'playerState', 'playEpisode', 'queueState', 'queueMetadata', 'listDownloads', 'shareTextFile', 'removeListener'].map(name => ({ name, rtype: 'promise' })), { name: 'addListener', rtype: 'callback' }] },
        ],
        nativeCallback: (_plugin, _method, options, callback) => {
          const id = String(++listenerID); listeners.set(id, { event: options.eventName, callback }); return id;
        },
        nativePromise: async (plugin, method, options) => {
          control.calls.push({ method, options });
          if (plugin === 'LintinEpisodeChat') {
            if (method === 'history') return { ...chat };
            if (method === 'saveHistory') {
              if (options.revision !== chat.revision) throw Error('fixture stale chat revision');
              chat.messagesJSON = options.messagesJSON; chat.revision++;
              return { ...chat };
            }
            throw Error('Unexpected chat method');
          }
          if (plugin === 'LintinKnowledge' && method === 'episodeState') return { state: { episodeID: options.episodeID, generation: 0, sourceAvailable: Boolean(state.transcript), sourceKind: 'canonical_asr', status: 'EMPTY' } };
          if (plugin === 'LintinKnowledge' && method === 'models') return { models: [] };
          // No translation or clip exists for this episode; reads only.
          if (plugin === 'LintinKnowledge' && method === 'translations') return { valueJSON: JSON.stringify([['en','English','EN'],['zh-Hans','简体中文','简'],['zh-Hant','繁體中文','繁'],['ja','日本語','JP'],['ko','한국어','KO']].map(([language_code, language_label, short_code]) => ({ language_code, language_label, short_code, status: 'MISSING' }))) };
          if (plugin === 'LintinClips' && method === 'episodeClips') return { valueJSON: '[]' };
          // The Library page and the episode list picker read the device lists (none here).
          if (plugin === 'LintinSavedLists' && method === 'all') return { valueJSON: '[]' };
          if (plugin === 'LintinProviders') {
            if (control.providerFail) throw Error('fixture provider settings read failure');
            return { profiles: control.profiles };
          }
          if (plugin === 'LintinLibrary') {
            if (method === 'getEpisode') return { schemaVersion: 1, navigation: {}, episode: options.episodeID === episode.id ? { ...episode, durationSeconds: 120, userState: { episodeID: 1, revision: 0, starred: false, completed: false, isRead: false, inLibrary: true, inInbox: false } } : null };
            if (method === 'listEpisodes') return { episodes: [{ id: 1, title: '真实边界隔离测试单集', podcastTitle: '测试播客', podcastID: 1,
              positionSeconds: 0, ...audio, durationSeconds: 120 }] };
            if (method === 'listSubscriptions') return { subscriptions: [] };
            if (method === 'capabilities') return { schemaVersion: 1, capabilities: ['player.snapshot.session-sequence.v1', 'player.settings.v1'] };
            if (method === 'playerState') return { state: { schemaVersion: 1, sessionId: '11111111-1111-4111-8111-111111111111', sequence: 1, status: 'idle', position: 0, rate: 1, volume: 1 } };
            if (method === 'playEpisode') {
              queue.revision++; queue.episodeIDs = [options.episodeID]; queue.currentEpisodeID = options.episodeID;
              for (const listener of listeners.values()) if (listener.event === 'queueChanged') listener.callback(structuredClone(queue));
              return { state: { schemaVersion: 1, sessionId: '11111111-1111-4111-8111-111111111111', sequence: 2, episodeID: options.episodeID,
              title: '真实边界隔离测试单集', status: 'playing', position: options.startAt, duration: 6000, rate: 1, volume: 1 } };
            }
            if (method === 'queueState') return { queue: structuredClone(queue) };
            if (method === 'queueMetadata') return { schemaVersion: 1, queue: structuredClone(queue), episodes: queue.episodeIDs.length ? [episode] : [] };
            if (method === 'listDownloads') return { revision: 0, downloads: [], downloadedBytes: 0 };
            if (method === 'shareTextFile') return { completed: true };
            if (method === 'removeListener') { listeners.delete(options.callbackId); return {}; }
            throw Error('Unexpected library method');
          }
          if (method === 'episodeState') {
            const snapshot = structuredClone(state);
            await new Promise(resolve => setTimeout(resolve, control.delay));
            if (control.stateFail) throw Error('fixture read failure');
            return { state: snapshot };
          }
          if (method === 'segments') {
            if (control.pageFail) throw Error('fixture page failure');
            if (options.taskID !== state.transcript?.taskID) throw Error('stale transcript');
            const result = { episodeID: 1, taskID: options.taskID, offset: options.offset,
              segments: Array.from({ length: Math.min(options.limit, 3000 - options.offset) }, (_, i) => {
                const index = options.offset + i;
                return { index, start: index * 2, end: index * 2 + 2, speaker: index < 101 ? 'A' : 'B',
                  text: `第${state.transcriptRevision}版原文第${index}段。` + '这是用于检验长逐字稿换行与动态高度的测试文字。'.repeat(index % 7 === 0 ? 18 : 2) };
              }) };
            await new Promise(resolve => setTimeout(resolve, control.segmentDelay));
            return result;
          }
          await new Promise(resolve => setTimeout(resolve, control.actionDelay));
          if (method !== 'resumeRemote' && !options.confirmed) throw Error('Confirmation required');
          if (method === 'start') {
            control.requests.push(options.requestID);
            if (state.task?.id !== options.requestID) {
              if (state.task && ['PENDING', 'SUBMITTING', 'WAITING_REMOTE'].includes(state.task.status)) throw Error('任务已存在');
              control.posts++;
              state.task = { id: options.requestID, episodeID: 1, status: 'WAITING_REMOTE', providerName: profile.configuration.name,
                model: 'chosen-model', hasRemoteTask: true };
              persist();
            }
            if (control.lostResponse) { control.lostResponse = false; throw Error('响应丢失测试'); }
            return { state: structuredClone(state) };
          }
          if (method === 'cancel') { state.task.status = 'CANCELLED'; persist(); return {}; }
          if (method === 'resumeRemote') { state.task.errorCode = null; persist(); return {}; }
          if (method === 'deleteTranscript') {
            if (control.deleteFail) throw Error('删除失败测试');
            if (options.expectedRevision !== state.transcriptRevision) throw Error('过期版本');
            delete state.transcript; state.transcriptRevision++; persist();
            return { state: structuredClone(state) };
          }
          throw Error('Unexpected ASR method');
        },
      };
    });
    try {
      await page.goto('http://127.0.0.1:5174/#episodes/1/transcript');
      await page.getByText('尚未生成逐字稿', { exact: true }).waitFor();
      await openContentManagement(page);
      assert.deepEqual(await page.locator('.settings-info-dialog .settings-control-row > div > strong').allTextContents(), ['音频','逐字稿','AI 内容']);
      assert.equal(await page.locator('.settings-info-dialog').getByRole('button', { name: '生成逐字稿', exact: true }).isDisabled(), true);
      await page.getByRole('combobox', { name: '选择转录服务', exact: true }).click();
      await page.getByRole('option', { name: '测试转录服务', exact: true }).click();
      const generate = page.locator('.settings-info-dialog').getByRole('button', { name: '生成逐字稿', exact: true });
      await generate.click();
      await page.getByRole('alertdialog').waitFor();
      await page.waitForFunction(() => {
        const dialog = document.querySelector('.episode-process-dialog');
        return dialog && Number(getComputedStyle(dialog).opacity) === 1;
      });
      const dialogRect = await page.getByRole('alertdialog').boundingBox();
      assert.ok(dialogRect.x >= -1 && dialogRect.x + dialogRect.width <= width + 1);
      await page.screenshot({ path: new URL(width + '-confirmation.png', out).pathname });
      await page.getByRole('button', { name: '取消', exact: true }).click();
      assert.equal(await generate.evaluate(node => node === document.activeElement), true);
      assert.equal(await page.evaluate(() => window.asrTest.posts), 0);
      await generate.click();
      await page.keyboard.press('Escape');
      await page.getByRole('alertdialog').waitFor({ state: 'detached' });
      assert.equal(await generate.evaluate(node => node === document.activeElement), true);
      await generate.click();
      await page.locator('.episode-process-backdrop').click({ position: { x: 2, y: 2 } });
      await page.getByRole('alertdialog').waitFor({ state: 'detached' });
      assert.equal(await page.evaluate(() => window.asrTest.posts), 0);
      await generate.click();
      await page.evaluate(() => { window.asrTest.lostResponse = true; window.asrTest.actionDelay = 1800; });
      await page.getByRole('button', { name: '继续', exact: true }).dblclick();
      assert.equal(await page.getByRole('button', { name: '取消', exact: true }).isDisabled(), true);
      await page.keyboard.press('Escape');
      await page.locator('.episode-process-backdrop').click({ position: { x: 2, y: 2 } });
      assert.equal(await page.getByRole('alertdialog').count(), 1);
      await page.getByRole('alert').filter({ hasText: '响应丢失测试' }).waitFor();
      await page.evaluate(() => { window.asrTest.actionDelay = 180; });
      await page.getByRole('button', { name: '继续', exact: true }).click();
      await page.getByRole('alertdialog').waitFor({ state: 'detached' });
      await page.getByText(/等待转录服务完成/).waitFor();
      const submit = await page.evaluate(() => ({ posts: window.asrTest.posts, ids: window.asrTest.requests }));
      assert.equal(submit.posts, 1); assert.equal(submit.ids.length, 2); assert.equal(new Set(submit.ids).size, 1);
      await page.reload();
      await page.getByText(/等待转录服务完成/).waitFor();
      assert.equal(await page.evaluate(() => window.asrTest.calls.some(call => call.method === 'start')), false);
      // Configuration display failure cannot strand a durable remote task.
      await page.evaluate(() => { window.asrTest.providerFail = true; window.location.hash = '#/dashboard/episodes'; });
      await page.getByRole('link', { name: '真实边界隔离测试单集', exact: true }).click();
      await openContentManagement(page);
      await page.getByRole('alert').filter({ hasText: '无法读取服务配置' }).waitFor();
      assert.equal(await page.getByRole('button', { name: '停止任务', exact: true }).isEnabled(), true);
      // A failed task-state read still locks commands even when a cached task exists.
      await page.evaluate(() => { window.asrTest.providerFail = false; window.asrTest.stateFail = true; });
      await page.getByRole('button', { name: '重试读取', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: '无法读取转录状态' }).waitFor();
      assert.equal(await page.getByRole('button', { name: '停止任务', exact: true }).isDisabled(), true);
      await page.evaluate(() => { window.asrTest.providerFail = true; window.asrTest.stateFail = false; });
      await page.getByRole('button', { name: '重试读取', exact: true }).click();
      await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent === '停止任务' && !button.disabled));
      await page.getByRole('alert').filter({ hasText: '无法读取服务配置' }).waitFor();
      await page.evaluate(() => { window.asrTest.state.task.errorCode = 'PROVIDER_UNAVAILABLE'; });
      await page.getByRole('button', { name: '恢复查询', exact: true }).click();
      await page.waitForFunction(() => window.asrTest.calls.some(call => call.method === 'resumeRemote'));
      assert.equal(await page.evaluate(() => window.asrTest.posts), 0);
      // A slow pre-cancel read must not resurrect the running task after cancellation.
      const readCount = await page.evaluate(() => {
        window.asrTest.delay = 1200;
        return window.asrTest.calls.filter(call => call.method === 'episodeState').length;
      });
      await page.waitForFunction(count => window.asrTest.calls.filter(call => call.method === 'episodeState').length > count, readCount);
      await page.getByRole('button', { name: '停止任务', exact: true }).click();
      await page.getByRole('button', { name: '取消', exact: true }).click();
      assert.equal(await page.evaluate(() => window.asrTest.calls.some(call => call.method === 'cancel')), false);
      await page.getByRole('button', { name: '停止任务', exact: true }).click();
      await page.evaluate(() => { window.asrTest.delay = 20; });
      await page.getByRole('button', { name: '确认停止', exact: true }).click();
      await page.getByRole('alertdialog').waitFor({ state: 'detached' });
      await page.getByText(/任务已停止/).waitFor();
      await page.waitForTimeout(1400); // Let the captured stale reply arrive.
      assert.equal(await page.getByRole('button', { name: '停止任务', exact: true }).count(), 0);
      assert.equal(await generate.isDisabled(), true);
      assert.equal(await page.evaluate(() => window.asrTest.posts), 0);
      await page.evaluate(() => { window.asrTest.providerFail = false; });
      await page.getByRole('button', { name: '重试读取', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: '无法读取服务配置' }).waitFor({ state: 'detached' });
      await page.getByRole('combobox', { name: '选择转录服务', exact: true }).click();
      await page.getByRole('option', { name: '测试转录服务', exact: true }).click();
      await generate.click();
      await page.getByRole('button', { name: '继续', exact: true }).click();
      await page.getByRole('alertdialog').waitFor({ state: 'detached' });
      await page.evaluate(() => { window.asrTest.pageFail = true; window.completeASR(); });
      await page.getByText('原始 ASR 逐字稿 · 3000 段', { exact: true }).waitFor();
      await closeContentManagement(page);
      const transcript = await verifyTranscriptReader(page, width, out);
      const chat = await verifyFormalEpisodeChat(page, width, out);
      await page.evaluate(() => { window.asrTest.providerFail = true; window.location.hash = '#/dashboard/episodes'; });
      await page.getByRole('link', { name: '真实边界隔离测试单集', exact: true }).click();
      await openContentManagement(page);
      await page.getByRole('alert').filter({ hasText: '无法读取服务配置' }).waitFor();
      await page.getByText('原始 ASR 逐字稿 · 3000 段', { exact: true }).waitFor();
      assert.equal(await page.locator('.settings-info-dialog').getByRole('button', { name: '重新识别', exact: true }).isDisabled(), true);
      assert.equal(await page.getByRole('button', { name: '删除逐字稿', exact: true }).isEnabled(), true);
      await page.getByRole('button', { name: '删除逐字稿', exact: true }).click();
      await page.getByRole('button', { name: '取消', exact: true }).click();
      assert.equal(await page.evaluate(() => window.asrTest.calls.some(call => call.method === 'deleteTranscript')), false);
      await page.getByRole('button', { name: '删除逐字稿', exact: true }).click();
      await page.evaluate(() => { window.asrTest.deleteFail = true; });
      await page.getByRole('button', { name: '确认删除', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: '删除失败测试' }).waitFor();
      assert.equal(await page.getByText('原始 ASR 逐字稿 · 3000 段', { exact: true }).count(), 1);
      await page.evaluate(() => { window.asrTest.deleteFail = false; });
      await page.getByRole('button', { name: '确认删除', exact: true }).click();
      await page.getByRole('alertdialog').waitFor({ state: 'detached' });
      await page.getByText('尚未生成逐字稿', { exact: true }).waitFor();
      assert.equal(await page.locator('[data-transcript-id]').count(), 0);
      assert.equal(await page.getByText(/转录完成 ·/).count(), 0);
      await page.evaluate(() => { window.asrTest.providerFail = false; });
      // Reading errors do not enable a second paid start; retry is local only.
      await page.evaluate(() => { window.asrTest.stateFail = true; window.location.hash = '#/dashboard/episodes'; });
      await page.getByRole('link', { name: '真实边界隔离测试单集', exact: true }).click();
      await openContentManagement(page);
      await page.getByRole('alert').filter({ hasText: '无法读取转录状态' }).waitFor();
      await page.evaluate(() => { window.asrTest.stateFail = false; });
      await page.getByRole('button', { name: '重试读取', exact: true }).click();
      await page.getByText('尚未生成逐字稿', { exact: true }).waitFor();
      const geometry = await page.evaluate(() => ({
        client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth,
        visual: window.visualViewport.width, touch: navigator.maxTouchPoints,
      }));
      assert.ok(geometry.scroll <= geometry.client + 1);
      assert.ok(Math.abs(geometry.visual - width) <= 1);
      // Leaving during submission disposes only the confirmation UI, not the authorized task.
      await page.getByRole('combobox', { name: '选择转录服务', exact: true }).click();
      await page.getByRole('option', { name: '测试转录服务', exact: true }).click();
      await generate.click();
      const beforeLeave = await page.evaluate(() => {
        window.asrTest.actionDelay = 1200;
        return { posts: window.asrTest.posts, cancels: window.asrTest.calls.filter(call => call.method === 'cancel').length };
      });
      await page.getByRole('button', { name: '继续', exact: true }).click();
      await page.evaluate(() => { window.location.hash = '#/dashboard/episodes'; });
      await page.getByRole('link', { name: '真实边界隔离测试单集', exact: true }).waitFor();
      await page.waitForFunction(posts => window.asrTest.posts === posts + 1, beforeLeave.posts);
      await page.waitForTimeout(300);
      assert.equal(await page.getByRole('alertdialog').count(), 0);
      assert.equal(await page.evaluate(() => document.body.style.overflow), '');
      assert.equal(await page.evaluate(() => window.asrTest.calls.filter(call => call.method === 'cancel').length), beforeLeave.cancels);
      await page.getByRole('link', { name: '真实边界隔离测试单集', exact: true }).click();
      await openContentManagement(page);
      await page.getByText(/等待转录服务完成/).waitFor();
      assert.equal(await page.evaluate(() => window.asrTest.posts), beforeLeave.posts + 1);
      // An imported recording is transcribed by uploading the file (desktop parity); the confirmation says so.
      await page.evaluate(() => { sessionStorage.setItem('asrSource', 'imported'); sessionStorage.removeItem('asrFixture'); });
      // A hash-only goto keeps the document; reload so the fixture re-reads its source.
      await page.goto('http://127.0.0.1:5174/#episodes/1/transcript');
      await page.reload();
      await page.getByText('尚未生成逐字稿', { exact: true }).waitFor();
      await openContentManagement(page);
      await page.getByRole('combobox', { name: '选择转录服务', exact: true }).click();
      await page.getByRole('option', { name: '测试转录服务', exact: true }).click();
      assert.equal(await page.getByText(/没有可用于转录的音频/).count(), 0);
      await generate.click();
      await page.getByRole('alertdialog').filter({ hasText: '将「真实边界隔离测试单集」的本地音频上传给 测试转录服务（https://provider.invalid/v2，模型 chosen-model）处理，可能产生费用。' }).waitFor();
      const importedPosts = await page.evaluate(() => window.asrTest.posts);
      await page.getByRole('button', { name: '继续', exact: true }).click();
      await page.getByRole('alertdialog').waitFor({ state: 'detached' });
      await page.waitForFunction(posts => window.asrTest.posts === posts + 1, importedPosts);
      assert.equal(await page.evaluate(() => window.asrTest.calls.filter(call => call.method === 'start').at(-1).options.episodeID), 1);
      // Neither an enclosure nor an imported file: the start stays disabled and the reason is stated.
      await page.evaluate(() => { sessionStorage.setItem('asrSource', 'none'); sessionStorage.removeItem('asrFixture'); });
      await page.goto('http://127.0.0.1:5174/#episodes/1/transcript');
      await page.reload();
      await page.getByText('尚未生成逐字稿', { exact: true }).waitFor();
      await openContentManagement(page);
      await page.getByRole('combobox', { name: '选择转录服务', exact: true }).click();
      await page.getByRole('option', { name: '测试转录服务', exact: true }).click();
      await page.getByText('本集没有可用于转录的音频（无节目音频地址，也没有本机导入的音频）。', { exact: true }).waitFor();
      assert.equal(await generate.isDisabled(), true);
      await page.evaluate(() => sessionStorage.removeItem('asrSource'));
      assert.deepEqual(errors, []);
      await page.screenshot({ path: new URL(width + '-done.png', out).pathname });
      results.push({ width, passed: true, geometry, transcript, chat });
    } catch (error) {
      console.error(width, error.stack || String(error));
      const state = await page.evaluate(() => ({ hash: location.hash,
        layout: document.querySelector('.episode-layout')?.className,
        tabs: [...document.querySelectorAll('.workspace-tabs [role=tab]')].map(node => node.textContent),
        dialogs: [...document.querySelectorAll('dialog[open]')].map(node => node.getAttribute('class')) }));
      results.push({ width, passed: false, error: String(error), stack: error.stack, errors, state });
      await page.screenshot({ path: new URL(width + '-failed.png', out).pathname });
    } finally {
      // Persist each completed viewport even if browser shutdown loses its transport.
      writeFileSync(new URL('report.json', out), JSON.stringify(results, null, 2));
      console.log(`${results.at(-1)?.passed ? 'PASS' : 'FAIL'} ${width}`);
      await context.close();
    }
  }
} finally { await browser.close(); }
writeFileSync(new URL('report.json', out), JSON.stringify(results, null, 2));
console.log(JSON.stringify({ report: new URL('report.json', out).pathname, results }, null, 2));
if (results.some(result => !result.passed)) process.exitCode = 1;
