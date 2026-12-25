export async function nativeFixture(page, { id, title, description }) {
  await page.addInitScript(({ id, title, description }) => {
    window.CapacitorCustomPlatform = { name: 'ios' };
    const test = window.episodeTest = { calls: [], failState: false, failPlay: false, delay: 0, failRead: false, failProvider: false };
    const listeners = new Map(); let count = 0;
    const user = { episodeID: id, revision: 0, starred: false, completed: false, isRead: false, inLibrary: true, inInbox: false };
    const player = { schemaVersion: 1, sessionId: '11111111-1111-4111-8111-111111111111', sequence: 1, episodeID: null,
      title: null, status: 'idle', position: 0, duration: null, rate: 1, volume: 1, error: null };
    const queue = { revision: 0, episodeIDs: [], currentEpisodeID: null };
    test.lists = [{ id: 1, name: '节目收藏', kind: 'episodes', description: null, icon: 'book', episodeIDs: [], podcastIDs: [] }];
    const metadata = episodeID => ({ id: episodeID, title: episodeID === id ? title : episodeID < id ? '上一集' : '下一集',
      podcastID: 3, podcastTitle: '测试播客', positionSeconds: 42, hasLocalAudio: false, remoteAudioUrl: 'https://example.com/audio.mp3',
      publishedAt: '2026-09-27T00:00:00.000Z', description, durationSeconds: 600, userState: { ...user, episodeID } });
    const emit = (event, value) => { for (const listener of listeners.values()) if (listener.event === event) listener.callback(structuredClone(value)); };
    window.Capacitor = {
      PluginHeaders: [
        { name: 'LintinSavedLists', methods: ['all', 'moveEpisode', 'removeEpisode', 'create'].map(name => ({ name, rtype: 'promise' })) },
        { name: 'LintinLibrary', methods: [...['capabilities', 'getEpisode', 'listEpisodes', 'listSubscriptions', 'playerState', 'playEpisode', 'playerCommand', 'queueState', 'queueMetadata', 'queueCommand', 'setEpisodeState', 'listDownloads', 'shareEpisode', 'exportEpisode', 'printEpisode', 'removeListener'].map(name => ({ name, rtype: 'promise' })), { name: 'addListener', rtype: 'callback' }] },
        { name: 'LintinProviders', methods: [{ name: 'listProviders', rtype: 'promise' }] },
        { name: 'LintinASR', methods: [{ name: 'episodeState', rtype: 'promise' }] },
        { name: 'LintinKnowledge', methods: ['episodeState', 'models', 'translations'].map(name => ({ name, rtype: 'promise' })) },
        { name: 'LintinClips', methods: [{ name: 'episodeClips', rtype: 'promise' }] },
      ],
      nativeCallback: (_, __, options, callback) => { const key = String(++count); listeners.set(key, { event: options.eventName, callback }); return key; },
      nativePromise: async (plugin, method, options) => {
        test.calls.push({ plugin, method, options });
        if (plugin === 'LintinSavedLists') {
          const reply = value => ({ valueJSON: JSON.stringify(value) });
          if (method === 'all') return reply(test.lists);
          if (method === 'moveEpisode' || method === 'removeEpisode') {
            const list = test.lists.find(list => list.id === options.listID);
            test.lists.forEach(item => { item.episodeIDs = item.episodeIDs.filter(value => value !== options.episodeID); });
            if (method === 'moveEpisode') list.episodeIDs.push(options.episodeID);
            return reply(list);
          }
          if (method === 'create') { const list = { ...options, id: test.lists.length + 1, episodeIDs: [], podcastIDs: [] }; test.lists.push(list); return reply(list); }
        }
        if (plugin === 'LintinKnowledge' && method === 'episodeState') return { state: { episodeID: options.episodeID, generation: 0, sourceAvailable: false, sourceKind: 'canonical_asr', status: 'EMPTY' } };
        if (plugin === 'LintinKnowledge' && method === 'models') return { models: [] };
        if (plugin === 'LintinKnowledge' && method === 'translations') return { valueJSON: JSON.stringify([['en','English','EN'],['zh-Hans','简体中文','简'],['zh-Hant','繁體中文','繁'],['ja','日本語','JP'],['ko','한국어','KO']].map(([language_code, language_label, short_code]) => ({ language_code, language_label, short_code, status: 'MISSING' }))) };
        if (plugin === 'LintinClips' && method === 'episodeClips') return { valueJSON: '[]' };
        if (method === 'capabilities') return { schemaVersion: 1, capabilities: ['player.snapshot.session-sequence.v1', 'player.settings.v1'] };
        if (method === 'shareEpisode' || method === 'printEpisode') return { completed: test.shareCompleted ?? true };
        if (method === 'exportEpisode') {
          if (test.exportFail) throw Error('本集还没有逐字稿，暂无可导出的内容。');
          return { completed: test.exportCompleted ?? true };
        }
        if (method === 'removeListener') { listeners.delete(options.callbackId); return {}; }
        if (method === 'listProviders') { if (test.failProvider) throw Error('provider read failed'); return { profiles: [] }; }
        if (method === 'episodeState') return { state: { episodeID: options.episodeID, transcriptRevision: 0 } };
        if (method === 'getEpisode') { const snapshot = { schemaVersion: 1, episode: metadata(options.episodeID), navigation: {
          previous: { id: options.episodeID - 1, title: '上一集' }, next: { id: options.episodeID + 1, title: '下一集' } } };
          await new Promise(resolve => setTimeout(resolve, test.delay)); if (test.failRead) throw Error('read failed'); return snapshot; }
        if (method === 'listEpisodes') return { episodes: [metadata(id)] };
        if (method === 'listSubscriptions') return { subscriptions: [] };
        if (method === 'listDownloads') return { revision: 0, downloads: [], downloadedBytes: 0 };
        if (method === 'playerState') return { state: structuredClone(player) };
        if (method === 'queueState') return { queue: structuredClone(queue) };
        if (method === 'queueMetadata') return { schemaVersion: 1, queue: structuredClone(queue), episodes: queue.episodeIDs.map(metadata) };
        if (method === 'setEpisodeState') {
          await new Promise(resolve => setTimeout(resolve, test.delay));
          if (test.failState) throw Error('状态保存失败');
          if (options.expectedRevision !== user.revision) throw Error('版本冲突');
          user[options.field] = options.value; user.revision++; return { state: structuredClone(user) };
        }
        if (method === 'queueCommand') { queue.episodeIDs = [options.episodeID]; queue.revision++; emit('queueChanged', queue); return { queue: structuredClone(queue) }; }
        if (method === 'playEpisode') {
          if (test.failPlay) throw Error('播放失败');
          Object.assign(player, { episodeID: options.episodeID, title: metadata(options.episodeID).title, status: 'playing', position: 42, duration: 600, sequence: player.sequence + 1 });
          queue.episodeIDs = [options.episodeID]; queue.currentEpisodeID = options.episodeID; queue.revision++;
          emit('queueChanged', queue); emit('playerStateChanged', player); return { state: structuredClone(player) };
        }
        if (method === 'playerCommand') { player.sequence++; player.status = options.action === 'pause' ? 'paused' : 'playing'; emit('playerStateChanged', player); return { state: structuredClone(player) }; }
        throw Error(`Unexpected fixture method ${method}`);
      },
    };
  }, { id, title, description });
}
