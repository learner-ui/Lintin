import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { verifyAudioImport } from './mobile-import-check.mjs';
import { openLibraryActions, runLibraryAction, verifyLibraryActions } from './mobile-library-actions-check.mjs';
import { verifyMobileRouter } from './mobile-router-check.mjs';
import { verifyLibraryReturn } from './mobile-library-return-check.mjs';
import { verifyLibraryNav } from './mobile-library-nav-check.mjs';
import { verifyLibraryPartitions } from './mobile-library-partitions-check.mjs';

const out = new URL('../artifacts/' + new Date().toISOString().replaceAll(':', '-') + '-mobile-rss/', import.meta.url);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const results = [];
try {
  for (const width of [320, 390, 768, 1024, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 768, hasTouch: width <= 768 });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    await page.addInitScript(() => {
      window.CapacitorCustomPlatform = { name: 'ios' };
      window.feedTest = { fail: true, calls: [], readFail: false, queueFail: false, importMode: 'cancel', importDelay: 150 };
      const listeners = new Map();
      window.playbackListenerIDs = () => [...listeners.entries()]
        .filter(([, listener]) => ['playerStateChanged', 'queueChanged'].includes(listener.event))
        .map(([id, listener]) => `${listener.event}:${id}`).sort();
      let nextListener = 0;
      const userStates = JSON.parse(sessionStorage.getItem('fixtureUserStates') || '{}');
      const userState = id => userStates[id] ?? { episodeID: id, revision: 0, starred: false, completed: false, isRead: false, inLibrary: true, inInbox: id !== 3 };
      let player = JSON.parse(sessionStorage.getItem('fixturePlayer') || 'null') || { schemaVersion: 1, sessionId: '11111111-1111-4111-8111-111111111111', sequence: 1, episodeID: null, title: null, status: 'idle', position: 0, duration: null, rate: 1, volume: 1, error: null };
      let queue = JSON.parse(sessionStorage.getItem('fixtureQueue') || 'null') || { revision: 0, episodeIDs: [], currentEpisodeID: null };
      let downloads = JSON.parse(sessionStorage.getItem('fixtureDownloads') || 'null') || { revision: 0, downloads: [], downloadedBytes: 0 };
      const publish = (event, value) => { for (const listener of listeners.values()) if (listener.event === event) listener.callback(value); };
      window.publishPlayer = next => publish('playerStateChanged', next);
      window.publishQueue = next => publish('queueChanged', next);
      window.publishDownloads = next => publish('downloadsChanged', next);
      window.simulateDownload = changes => {
        const previous = downloads.downloads[0] || { episodeID: 2, attempt: '11111111-1111-4111-8111-111111111111', receivedBytes: 0, expectedBytes: 1024 };
        downloads.downloads = [{ ...previous, ...changes }]; downloads.revision++;
        downloads.downloadedBytes = downloads.downloads[0].state === 'DOWNLOADED' ? downloads.downloads[0].receivedBytes : 0;
        sessionStorage.setItem('fixtureDownloads', JSON.stringify(downloads)); window.publishDownloads(downloads);
      };
      const savePlayer = () => { player.sequence++; sessionStorage.setItem('fixturePlayer', JSON.stringify(player)); window.publishPlayer(player); };
      const saveQueue = () => {
        queue.revision++; sessionStorage.setItem('fixtureQueue', JSON.stringify(queue)); window.publishQueue(queue);
        const index = queue.episodeIDs.indexOf(queue.currentEpisodeID);
        player.hasPrevious = index > 0; player.hasNext = index + 1 < queue.episodeIDs.length;
        savePlayer();
      };
      const play = id => {
        if (!queue.episodeIDs.includes(id)) queue.episodeIDs.unshift(id);
        queue.currentEpisodeID = id;
        player = { ...player, episodeID: id, title: id === 1 ? '隔离测试节目' : id === 3 ? '导入原件' : '第二集', status: 'playing', duration: 120, error: null };
        saveQueue();
      };
      window.simulatePlayer = changes => { player = { ...player, ...changes }; savePlayer(); };
      window.replacePlayerSilently = changes => { player = { ...player, ...changes }; sessionStorage.setItem('fixturePlayer', JSON.stringify(player)); };
      window.Capacitor = {
        PluginHeaders: [{ name: 'LintinAudioImport', methods: ['pickAudio', 'prepareAudio', 'commitAudio', 'discardAudio'].map(name => ({ name, rtype: 'promise' })) }, { name: 'LintinProviders', methods: [{ name: 'listProviders', rtype: 'promise' }] }, { name: 'LintinSavedLists', methods: [{ name: 'all', rtype: 'promise' }] }, { name: 'LintinLibrary', methods: [...['capabilities', 'shareEpisode', 'listEpisodes', 'getEpisode', 'setEpisodeState', 'dismissInbox', 'listSubscriptions', 'addFeed', 'importFeed', 'refreshFeed', 'refreshSubscriptions', 'playerState', 'playEpisode', 'playerCommand', 'queueState', 'queueMetadata', 'queueCommand', 'listDownloads', 'startDownload', 'cancelDownload', 'removeDownload', 'removeListener'].map(name => ({ name, rtype: 'promise' })), { name: 'addListener', rtype: 'callback' }] }],
        nativeCallback: (_plugin, method, options, callback) => { if (method !== 'addListener') throw Error('Unexpected callback'); const id = String(++nextListener); listeners.set(id, { event: options.eventName, callback }); return id; },
        nativePromise: async (_plugin, method, options) => {
          const state = window.feedTest;
          state.calls.push({ method, options });
          if (_plugin === 'LintinSavedLists' && method === 'all') return { valueJSON: '[]' };
          if (method === 'shareEpisode') return { completed: true };
          if (method === 'prepareAudio') {
            if (!options.confirmed) throw Error('explicit selection required');
            const mode = state.importMode;
            await new Promise(resolve => setTimeout(resolve, state.importDelay));
            if (mode === 'fail') throw Error('导入失败测试');
            if (mode === 'cancel') return { cancelled: true };
            return { cancelled: false, token: '11111111-1111-4111-8111-111111111111', name: '导入原件.mp3', bytes: 1024 };
          }
          if (method === 'discardAudio') return;
          if (method === 'commitAudio') {
            await new Promise(resolve => setTimeout(resolve, state.importDelay));
            if (state.commitFail) throw Error('保存失败测试');
            if (!options.confirmed || !options.title) throw Error('explicit save required');
            sessionStorage.setItem('fixtureImport', 'yes');
            return { cancelled: false, episodeID: 3 };
          }
          if (method === 'pickAudio') {
            if (!options.confirmed) throw Error('explicit action required');
            const mode = state.importMode;
            await new Promise(resolve => setTimeout(resolve, state.importDelay));
            if (mode === 'fail') throw Error('导入失败测试');
            if (mode === 'cancel') return { cancelled: true };
            sessionStorage.setItem('fixtureImport', 'yes');
            return { cancelled: false, episodeID: 3 };
          }
          if (method === 'listProviders') {
            await new Promise(resolve => setTimeout(resolve, 500));
            return { profiles: [] };
          }
          const saved = sessionStorage.getItem('fixtureFeed');
          if (method === 'removeListener') { listeners.delete(options.callbackId); return; }
          if (method === 'capabilities') return { schemaVersion: 1, capabilities: ['player.snapshot.session-sequence.v1', 'player.settings.v1'] };
          if (method === 'playerState') return { state: { ...player, sequence: ++player.sequence } };
          if (method === 'listDownloads') {
            window.publishDownloads(downloads);
            return { revision: 0, downloads: [], downloadedBytes: 0 };
          }
          if (['startDownload', 'cancelDownload', 'removeDownload'].includes(method)) {
            await new Promise(resolve => setTimeout(resolve, 150));
            if (state.downloadFail) throw new Error('下载操作失败测试');
            window.simulateDownload({ state: method === 'startDownload' ? 'DOWNLOADING' : 'STREAM_ONLY', receivedBytes: 0 });
            return downloads;
          }
          if (method === 'playEpisode') { if (state.playFail) throw new Error('播放失败测试'); play(options.episodeID); return { state: player }; }
          if (method === 'queueState') {
            // A newer event arrives while the initial read still returns an older snapshot.
            window.publishQueue(queue);
            return { queue: { revision: 0, episodeIDs: [], currentEpisodeID: null } };
          }
          if (method === 'queueMetadata') return { schemaVersion: 1, queue: structuredClone(queue), episodes: queue.episodeIDs.map(id => ({
            id, title: id === 1 ? '隔离测试节目' : id === 3 ? '导入原件' : '第二集', podcastTitle: '隔离测试播客', podcastID: 1,
            positionSeconds: 0, durationSeconds: 120, remoteAudioUrl: id === 3 ? null : 'https://example.com/audio.mp3', hasLocalAudio: id === 3,
          })) };
          if (method === 'queueCommand') {
            await new Promise(resolve => setTimeout(resolve, 150));
            if (state.queueFail) throw new Error('队列写入失败测试');
            const id = options.episodeID;
            if (id === queue.currentEpisodeID) throw new Error('不能移除当前单集');
            queue.episodeIDs = queue.episodeIDs.filter(item => item !== id);
            if (options.action === 'end') queue.episodeIDs.push(id);
            if (options.action === 'next') queue.episodeIDs.splice(queue.episodeIDs.indexOf(queue.currentEpisodeID) + 1, 0, id);
            saveQueue(); return { queue };
          }
          if (method === 'playerCommand') {
            if (options.action === 'pause') player.status = 'paused';
            if (options.action === 'resume') player.status = 'playing';
            if (options.action === 'seek') player.position = Math.min(options.value, 120);
            if (options.action === 'rate') player.rate = options.value;
            if (['next', 'previous'].includes(options.action)) {
              const index = queue.episodeIDs.indexOf(queue.currentEpisodeID) + (options.action === 'next' ? 1 : -1);
              if (queue.episodeIDs[index]) play(queue.episodeIDs[index]);
            }
            savePlayer(); return { state: player };
          }
          if (method === 'dismissInbox') {
            await new Promise(resolve => setTimeout(resolve, state.dismissDelay ?? 100));
            if (state.dismissFail) throw Error('清空失败测试');
            let dismissed = 0;
            for (const id of [1, 2]) { const prior = userState(id); if (prior.inInbox) { userStates[id] = { ...prior, inInbox: false, revision: prior.revision + 1 }; dismissed++; } }
            sessionStorage.setItem('fixtureUserStates', JSON.stringify(userStates));
            return { dismissed };
          }
          if (method === 'setEpisodeState') {
            await new Promise(resolve => setTimeout(resolve, state.stateDelay ?? 150));
            if (state.stateFail) throw new Error('状态写入失败测试');
            const prior = userState(options.episodeID);
            if (prior.revision !== options.expectedRevision || !options.confirmed) throw new Error('版本冲突');
            const next = { ...prior, [options.field]: options.value, revision: prior.revision + 1 };
            if (next.completed || !next.inLibrary) next.inInbox = false;
            userStates[options.episodeID] = next;
            sessionStorage.setItem('fixtureUserStates', JSON.stringify(userStates));
            return { state: next };
          }
          if (method.startsWith('list') && state.readFail) throw new Error('读取失败测试');
          if (method === 'listEpisodes' || method === 'getEpisode') {
            const episodes = [
            ...Array.from({ length: state.extraEpisodes ?? 0 }, (_, index) => ({ id: index + 10, title: `返回测试 ${index + 10}`, podcastTitle: '隔离测试播客', podcastID: 1, positionSeconds: 0, remoteAudioUrl: 'https://example.com/audio.mp3', hasLocalAudio: false })),
            ...(saved ? [1, 2].map(id => ({ id, userState: userState(id), title: id === 1 ? '隔离测试节目' : '第二集', podcastTitle: '隔离测试播客', podcastID: 1, positionSeconds: 0, remoteAudioUrl: 'https://example.com/audio.mp3', hasLocalAudio: false })) : []),
            ...(sessionStorage.getItem('fixtureImport') ? [{ id: 3, userState: userState(3), title: '导入原件', podcastTitle: '本地音频', podcastID: 2, positionSeconds: 0, remoteAudioUrl: null, hasLocalAudio: true, audioOrigin: 'imported' }] : []),
            ];
            if (method === 'getEpisode') return { schemaVersion: 1, navigation: {}, episode: episodes.map(item => ({ ...item, userState: userState(item.id) })).find(item => item.id === options.episodeID) ?? null };
            const partition = options?.state ?? 'all';
            const matching = episodes.filter(episode => {
              const user = userState(episode.id);
              if (!user.inLibrary) return false;
              if (partition === 'all') return true;
              if (partition === 'uploads') return episode.audioOrigin === 'imported';
              if (episode.audioOrigin === 'imported') return false;
              if (partition === 'inbox') return user.inInbox && !user.completed;
              if (partition === 'updates') return true;
              if (partition === 'starred') return user.starred;
              if (partition === 'read') return user.isRead;
              if (partition === 'history') return episode.id === player.episodeID;
              return false;
            });
            await new Promise(resolve => setTimeout(resolve, state.partitionDelays?.[partition] ?? 0));
            if (state.partitionFail === partition) throw Error('分区读取失败测试');
            return { episodes: matching };
          }
          if (method === 'listSubscriptions') return { subscriptions: state.existingSubscription ? [{ id: 1, title: '隔离测试播客', feedURL: saved, subscribed: true }] : [] };
          if (method === 'refreshSubscriptions') {
            // Native `refreshSubscriptions`: only followed feeds are fetched; an explicit import is not followed.
            await new Promise(resolve => setTimeout(resolve, 150));
            const checked = state.existingSubscription ? 1 : 0, failed = Math.min(checked, state.subscriptionFailures ?? 0);
            return { checked, changed: 0, failed };
          }
          await new Promise(resolve => setTimeout(resolve, 150));
          if (state.fail) throw new Error('网络失败测试');
          if (method === 'importFeed') {
            sessionStorage.setItem('fixtureFeed', options.url);
            return { result: { schemaVersion: 1, requestID: options.requestID, podcastID: 1, episodeIDs: [1, 2] } };
          }
          return { result: { podcastID: 1, notModified: method === 'refreshFeed', receivedEpisodes: method === 'addFeed' ? 1 : 0, skippedItems: 0 } };
        },
      };
    });
    try {
      // The App root is Home (as on Web); this RSS journey starts in the Library.
      await page.goto((process.env.MOBILE_TEST_ORIGIN || 'http://127.0.0.1:5174') + '/#/dashboard/episodes');
      // The Web library empty state (the transitional feed panel and its "服务设置" shortcut are retired).
      await page.getByText('这里还没有节目', { exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: '服务设置', exact: true }).count(), 0);
      // Settings › Developer (reached from the account menu, as on Web); the system Back returns to the library.
      await page.evaluate(() => { location.hash = '/dashboard/settings?section=developer'; });
      await page.locator('.developer-provider-tabs').waitFor();
      await page.goBack();
      await page.getByText('这里还没有节目', { exact: true }).waitFor();
      await page.waitForTimeout(550); // The obsolete settings response must not remount or change the library.
      assert.equal(await page.locator('.settings-page').count(), 0);
      await page.evaluate(() => { location.hash = '/dashboard/settings?section=developer'; });
      // Developer › LLM is the shared Web model-service form (a new-service draft when nothing is saved).
      await page.locator('.ai-settings-card').getByRole('button', { name: '保存档案', exact: true }).waitFor();
      await page.goBack();
      await page.getByText('这里还没有节目', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.feedTest.calls.filter(c => ['addFeed', 'importFeed', 'refreshFeed', 'refreshSubscriptions', 'playEpisode', 'playerCommand'].includes(c.method)).length), 0);
      await page.getByRole('link', { name: '添加内容', exact: true }).click();
      await page.locator('.home-search-import').click();
      const input = page.getByRole('textbox', { name: '导入 URL', exact: true });
      await input.fill('https://example.com/rss');
      await input.press('Enter');
      await page.locator('.import-flow-dialog.is-visibility .import-flow-primary').click();
      await page.getByRole('button', { name: '公开导入', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: '网络失败测试' }).waitFor();
      assert.equal(await input.inputValue(), 'https://example.com/rss');
      await page.evaluate(() => { window.feedTest.fail = false; });
      await page.getByRole('button', { name: '重试', exact: true }).evaluate(button => { button.click(); button.click(); });
      await page.getByRole('link', { name: '前往资料库', exact: true }).click();
      await page.getByText('隔离测试节目', { exact: true }).waitFor();
      const adds = await page.evaluate(() => window.feedTest.calls.filter(c => c.method === 'importFeed'));
      assert.equal(adds.length, 2, 'one failed request plus one retry; duplicate must be suppressed');
      assert.equal(adds[1].options.confirmed, true);
      assert.deepEqual(adds[0].options, adds[1].options, 'retry retains the confirmed request id');
      // The Web toolbar refresh: the device first refreshes followed feeds (desktop's background job), then re-reads.
      // Per-episode downloads moved to "管理本集内容" › Audio (mobile-content-management-matrix, download-contract tests).
      const refresh = page.getByRole('button', { name: '刷新当前节目列表', exact: true });
      const refreshCalls = () => page.evaluate(() => window.feedTest.calls.filter(c => c.method === 'refreshSubscriptions').length);
      const reads = () => page.evaluate(() => window.feedTest.calls.filter(c => c.method === 'listEpisodes').length);
      let readsBefore = await reads();
      await refresh.evaluate(button => { button.click(); button.click(); });
      await page.waitForFunction(before => window.feedTest.calls.filter(c => c.method === 'listEpisodes').length > before, readsBefore);
      await page.waitForFunction(() => !document.querySelector('.library-refresh')?.disabled);
      assert.equal(await refreshCalls(), 1, 'refresh is single-flight');
      assert.equal(await page.getByRole('alert').count(), 0, 'explicit import is not followed: nothing to fetch or fail');
      // A followed feed that fails keeps the existing episodes and says so; the next refresh clears the message.
      await page.evaluate(() => { window.feedTest.existingSubscription = true; window.feedTest.subscriptionFailures = 1; });
      await refresh.click();
      await page.getByRole('alert').filter({ hasText: '1 个播客暂时无法更新，已保留现有节目。' }).waitFor();
      await page.getByText('隔离测试节目', { exact: true }).first().waitFor();
      await page.evaluate(() => { window.feedTest.subscriptionFailures = 0; });
      readsBefore = await reads();
      await refresh.click();
      await page.waitForFunction(before => window.feedTest.calls.filter(c => c.method === 'listEpisodes').length > before, readsBefore);
      await page.getByRole('alert').waitFor({ state: 'detached' });
      assert.equal(await refreshCalls(), 3);
      assert.equal(await page.evaluate(() => window.feedTest.calls.filter(c => ['refreshFeed', 'addFeed', 'startDownload'].includes(c.method)).length), 0,
        'library refresh never adds feeds or starts downloads');
      await runLibraryAction(page, '隔离测试节目', '立即播放');
      await page.locator('.compact-player-title').click();
      await page.getByRole('button', { name: '暂停', exact: true }).click();
      await page.getByRole('button', { name: '播放', exact: true }).waitFor();
      await page.getByRole('button', { name: '前进 30 秒', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[aria-label="播放进度"]').value === '30');
      await page.getByRole('button', { name: '播放设置', exact: true }).click();
      await page.getByRole('button', { name: '1.5x', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[aria-label="播放速度"]').value === '1.5');
      await page.getByRole('button', { name: '确定', exact: true }).click();
      await page.locator('.player-settings-layer').waitFor({ state: 'detached' });
      await page.getByRole('button', { name: '播放', exact: true }).click();
      await page.getByRole('button', { name: '暂停', exact: true }).waitFor();
      await page.evaluate(() => window.publishPlayer({ schemaVersion: 1, sessionId: '11111111-1111-4111-8111-111111111111', sequence: 1, episodeID: 1, title: 'old', status: 'paused', position: 0, duration: 120, rate: 1, volume: 1, error: null }));
      assert.equal(await page.getByRole('button', { name: '暂停', exact: true }).count(), 1, 'stale event cannot revert playback');
      const reconnectWrites = await page.evaluate(() => window.feedTest.calls.filter(c => /^(playEpisode|playerCommand)$/.test(c.method)).length);
      await page.evaluate(() => {
        window.replacePlayerSilently({ sessionId: '22222222-2222-4222-8222-222222222222', sequence: 1, position: 35 });
        window.dispatchEvent(new Event('pageshow'));
      });
      await page.waitForFunction(() => document.querySelector('[aria-label="播放进度"]').value === '35');
      await page.evaluate(() => window.publishPlayer({ schemaVersion: 1, sessionId: '11111111-1111-4111-8111-111111111111', sequence: 99999,
        episodeID: 1, status: 'paused', position: 0, duration: 120, rate: 1, volume: 1 }));
      assert.equal(await page.getByRole('button', { name: '暂停', exact: true }).count(), 1, 'retired native session cannot pause the current UI');
      assert.equal(await page.getByLabel('播放进度').inputValue(), '35');
      await page.evaluate(() => {
        window.replacePlayerSilently({ position: 45, sequence: 10 });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForFunction(() => document.querySelector('[aria-label="播放进度"]').value === '45');
      assert.equal(await page.evaluate(() => window.feedTest.calls.filter(c => /^(playEpisode|playerCommand)$/.test(c.method)).length), reconnectWrites,
        'foreground/pageshow must read state without issuing playback commands');
      await page.evaluate(() => window.simulatePlayer({ status: 'buffering' }));
      // Web shows no inline loading/buffering text (it used to push the page down under the back button).
      await page.waitForTimeout(200);
      assert.equal(await page.getByText('正在缓冲…').count() + await page.getByText('正在加载音频…').count(), 0);
      assert.equal(await page.getByRole('button', { name: '暂停', exact: true }).count(), 1, 'buffering retains the shared active playback controls');
      await page.evaluate(() => window.simulatePlayer({ status: 'failed', error: '音频失败测试' }));
      // A native failure stays visible through Web's ActionNotice toast (fixed; no layout shift).
      await page.locator('.action-notice').filter({ hasText: '音频失败测试' }).waitFor();
      await page.getByRole('button', { name: '播放', exact: true }).click();
      await page.getByRole('button', { name: '暂停', exact: true }).waitFor();
      await page.getByLabel('播放进度').focus();
      await page.getByLabel('播放进度').press('ArrowRight');
      await page.waitForFunction(() => Number(document.querySelector('[aria-label="播放进度"]').value) > 15);
      await page.getByRole('button', { name: '收起播放器', exact: true }).click();
      await openLibraryActions(page, '第二集');
      await page.getByRole('button', { name: '加入队尾', exact: true }).evaluate(button => { button.click(); button.click(); });
      await page.locator('.library-episode-control-dialog').waitFor({ state: 'detached' });
      await page.locator('.compact-player-queue').click();
      const second = page.locator('[data-queue-episode="2"] .queue-episode-button');
      await second.waitFor();
      assert.equal(await page.evaluate(() => window.feedTest.calls.filter(c => c.method === 'queueCommand').length), 1);
      await second.click();
      await page.getByRole('button', { name: '立即播放', exact: true }).click();
      await page.locator('.queue-drawer').waitFor({ state: 'detached' });
      await page.waitForFunction(() => document.querySelector('.compact-player-title')?.textContent === '第二集');
      await page.locator('.compact-player-queue').click();
      await page.locator('[data-queue-episode="1"] .queue-episode-button').click();
      await page.getByRole('button', { name: '立即播放', exact: true }).click();
      await page.locator('.queue-drawer').waitFor({ state: 'detached' });
      await page.waitForFunction(() => document.querySelector('.compact-player-title')?.textContent === '隔离测试节目');
      await page.locator('.compact-player-queue').click();
      await second.click();
      await page.evaluate(() => { window.feedTest.queueFail = true; });
      await page.getByRole('button', { name: '移出队列', exact: true }).click();
      await page.locator('.library-episode-control-error').filter({ hasText: '无法更新队列，请重试。' }).waitFor();
      assert.equal(await second.count(), 1);
      await page.evaluate(() => { window.feedTest.queueFail = false; });
      await page.getByRole('button', { name: '移出队列', exact: true }).click();
      await second.waitFor({ state: 'detached' });
      await page.locator('.library-episode-control-dialog').waitFor({ state: 'detached' });
      await page.evaluate(() => window.publishQueue({ revision: 0, episodeIDs: [1, 2], currentEpisodeID: 2 }));
      assert.equal(await second.count(), 0);
      await page.keyboard.press('Escape');
      await page.locator('.queue-drawer').waitFor({ state: 'detached' });
      await runLibraryAction(page, '第二集', '接着播放');
      await page.locator('.compact-player-queue').click();
      await second.waitFor();
      await page.reload();
      await page.getByText('隔离测试节目', { exact: true }).first().waitFor();
      assert.equal(await page.evaluate(() => window.feedTest.calls.filter(c => ['startDownload', 'cancelDownload', 'removeDownload'].includes(c.method)).length), 0);
      await page.getByRole('button', { name: '暂停', exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.feedTest.calls.filter(c => ['addFeed', 'importFeed', 'refreshFeed', 'refreshSubscriptions', 'playEpisode', 'playerCommand', 'queueCommand'].includes(c.method)).length), 0, 'reload must not request RSS or restart playback');
      await page.locator('.compact-player-queue').click();
      await second.waitFor();
      await page.keyboard.press('Escape');
      await page.locator('.queue-drawer').waitFor({ state: 'detached' });
      await page.evaluate(() => { window.feedTest.readFail = true; });
      await refresh.click();
      await page.getByRole('alert').filter({ hasText: '读取失败测试' }).waitFor();
      // Web `library-list-resource`: a failed re-read keeps the last list beside the error.
      await page.getByText('隔离测试节目', { exact: true }).first().waitFor();
      assert.equal(await page.getByText('这里还没有节目', { exact: true }).count(), 0);
      await page.evaluate(() => { window.feedTest.readFail = false; });
      // As on Web, the toolbar refresh is the retry.
      await refresh.click();
      await page.getByText('隔离测试节目', { exact: true }).first().waitFor();
      await page.getByRole('alert').waitFor({ state: 'detached' });
      const upload = await verifyAudioImport(page);
      await verifyMobileRouter(page);
      const libraryNav = await verifyLibraryNav(page);
      await verifyLibraryReturn(page);
      await verifyLibraryActions(page);
      await verifyLibraryPartitions(page);
      const geometry = await page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth, visual: visualViewport.width }));
      assert.equal(geometry.client, geometry.scroll);
      assert.equal(Math.round(geometry.visual), width);
      const rowGeometry = await page.locator('.library-episode-row').first().evaluate(row => {
        const rect = element => { const box = element.getBoundingClientRect(); return { x: box.x, width: box.width }; };
        return { row: rect(row), cover: rect(row.querySelector('.library-row-placeholder, img')),
          more: rect(row.querySelector('.library-row-more')), transition: getComputedStyle(row).transition };
      });
      if (width < 640) {
        assert.equal(rowGeometry.row.x, 0, 'shared mobile row starts at viewport edge');
        assert.equal(rowGeometry.row.width, width, 'shared mobile row spans viewport');
        assert.equal(rowGeometry.cover.x, 16);
        assert.equal(rowGeometry.cover.width, 48);
        assert.equal(rowGeometry.more.width, 44);
      } else assert.equal(rowGeometry.cover.width, 64);
      assert.deepEqual(errors, []);
      await page.screenshot({ path: new URL(`${width}.png`, out).pathname });
      results.push({ width, passed: true, geometry, rowGeometry, libraryNav, upload });
      console.log('PASS', width);
    } catch (error) { results.push({ width, passed: false, error: String(error) }); console.error('FAIL', width, error); }
    writeFileSync(new URL('report.json', out), JSON.stringify({ fixtureBridge: true, results }, null, 2));
    await context.close();
  }
} finally { await browser.close(); }
writeFileSync(new URL('report.json', out), JSON.stringify({ fixtureBridge: true, results }, null, 2));
console.log(out.pathname);
if (results.some(result => !result.passed)) process.exitCode = 1;
