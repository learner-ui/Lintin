// Clip fixtures shared by the Web (HTTP routes) and iOS (fake Native transport) sides of the Clip matrix.
// Test data only; the generated WAV is silent test media for the Web review element, never product content.
const CLIP_IDS = ['a1'.repeat(16), 'b2'.repeat(16), 'c3'.repeat(16)];
export const clipIDs = CLIP_IDS;

export function clipData() {
  const clips = [
    { id: CLIP_IDS[0], episode_id: 7001, podcast_id: 70, start_seconds: 12, end_seconds: 14.5, title: '第一个片段标题', status: 'SUCCEEDED',
      created_at: '2026-09-27T10:00:00.000Z', episode_title: '片段测试单集甲', podcast_title: '片段测试播客', episode_image_url: null,
      podcast_image_url: null, list_id: null, added_at: null, list_name: null, excerpt: '这是第一个片段的原文摘录，用于核对卡片排版。' },
    { id: CLIP_IDS[1], episode_id: 7001, podcast_id: 70, start_seconds: 40, end_seconds: 42.5, title: '第二个片段标题', status: 'SUCCEEDED',
      created_at: '2026-09-26T10:00:00.000Z', episode_title: '片段测试单集甲', podcast_title: '片段测试播客', episode_image_url: null,
      podcast_image_url: null, list_id: 7100, added_at: '2026-09-26T11:00:00.000Z', list_name: '片段列表', excerpt: '第二个片段的原文。' },
    { id: CLIP_IDS[2], episode_id: 7002, podcast_id: 70, start_seconds: 5, end_seconds: 7.5, title: '另一集的片段', status: 'SUCCEEDED',
      created_at: '2026-09-25T10:00:00.000Z', episode_title: '片段测试单集乙', podcast_title: '片段测试播客', episode_image_url: null,
      podcast_image_url: null, list_id: null, added_at: null, list_name: null, excerpt: '乙集片段原文。' },
  ];
  const sentences = [{ id: 3, start_seconds: 12, end_seconds: 13.2, speaker: 'A', text: '第一句原文。' },
    { id: 4, start_seconds: 13.2, end_seconds: 14.5, speaker: 'A', text: '第二句原文。' }];
  const lists = [{ id: 7100, name: '片段列表', kind: 'clips', icon: 'book', description: null, episodeIDs: [], podcastIDs: [], clipIDs: [CLIP_IDS[1]] }];
  return { clips, sentences, lists };
}

/** 2.5 s of silence, 8 kHz mono 16-bit PCM WAV. */
export function silentWav(seconds = 2.5) {
  const rate = 8000, samples = Math.round(rate * seconds), bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(36 + samples * 2, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36);
  bytes.writeUInt32LE(samples * 2, 40);
  return bytes;
}

export async function installWebClipRoutes(page, forbidden) {
  const data = clipData();
  const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url()), method = route.request().method(), path = url.pathname;
    if (method === 'GET' && path === '/api/clips') return json(route, data.clips.map(({ podcast_id, ...clip }) => clip));
    const match = path.match(/^\/api\/clips\/([0-9a-f]{32})(\/[a-z]+)?$/);
    if (match && method === 'GET') {
      const clip = data.clips.find(item => item.id === match[1]);
      if (!match[2]) return json(route, { ...clip, source_layer: 'raw', sentences: data.sentences, paragraph_ids: data.sentences.map(() => null), summary: null, summary_status: 'NOT_STARTED' });
      if (match[2] === '/summary') return json(route, { status: 'NOT_STARTED', summary: null });
      if (match[2] === '/share') return json(route, { enabled: false, path: null });
      if (match[2] === '/audio') {
        // Chrome only seeks media served with byte ranges; answer them like a real file response.
        const body = silentWav(), range = route.request().headers().range?.match(/^bytes=(\d+)-(\d*)$/);
        const headers = { 'accept-ranges': 'bytes', 'content-type': 'audio/wav' };
        if (!range) return route.fulfill({ status: 200, headers, body });
        const start = Number(range[1]), end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
        return route.fulfill({ status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${body.length}` }, body: body.subarray(start, end + 1) });
      }
    }
    // The Web player shell reads its queue and last history item; both are empty like the iOS fixture queue.
    if (method === 'GET' && path === '/api/episodes' && ['queued', 'history'].includes(url.searchParams.get('state'))) return json(route, []);
    if (method === 'GET' && path === '/api/lists') return json(route, data.lists.map(list => ({ ...list, episode_count: 0 })));
    if (method === 'GET' && path === '/api/lists/7100') {
      const { episodeIDs, podcastIDs, clipIDs: members, ...list } = data.lists[0];
      const clips = data.clips.filter(clip => members.includes(clip.id)).map(({ podcast_id, ...clip }) => clip);
      return json(route, { ...list, episode_count: 0, podcast_count: 0, podcasts: [], episodes: [], clips, clip_count: clips.length });
    }
    if (method === 'GET' && path === '/api/ai/providers') return json(route, [{ id: 1, provider_name: 'Fixture LLM', model: 'fixture-model',
      enabled: true, is_active: true, has_api_key: true, base_url: 'https://fixture.invalid/v1', api_mode: 'responses', reasoning_effort: 'medium' }]);
    forbidden.push(`${method} ${path}`);
    return json(route, { detail: 'not in fixture' }, 418);
  });
}

/** Isolated Native transport for the formal iOS routes. Not an iOS runtime, device or provider. */
export async function clipNativeFixture(page) {
  await page.addInitScript(data => {
    window.CapacitorCustomPlatform = { name: 'ios' };
    const test = window.clipTest = { calls: [], clips: data.clips, lists: data.lists, unexpected: [], summary: 'NOT_STARTED' };
    const listeners = new Map(); let callbacks = 0;
    const player = { schemaVersion: 1, sessionId: '33333333-3333-4333-8333-333333333333', sequence: 1, episodeID: null, title: null,
      status: 'idle', position: 0, duration: null, rate: 1, volume: 1, error: null, hasPrevious: false, hasNext: false, clipReview: null };
    const emit = () => { player.sequence++; for (const listener of listeners.values()) if (listener.event === 'playerStateChanged') listener.callback(structuredClone(player)); };
    const reply = value => ({ valueJSON: JSON.stringify(value) });
    const clipItem = id => { const clip = test.clips.find(item => item.id === id); return { ...clip, duration_seconds: clip.end_seconds - clip.start_seconds, byte_count: 1000 }; };
    const methods = {
      LintinLibrary: ['capabilities', 'playerState', 'playerCommand', 'clipReview', 'queueState', 'queueMetadata', 'listDownloads', 'listEpisodes',
        'listSubscriptions', 'getEpisode', 'removeListener'],
      LintinClips: ['list', 'episodeClips', 'detail', 'create', 'delete', 'move', 'removeFromList', 'summaryState', 'generateSummary', 'planRange',
        'shareAudio', 'shareImage', 'shareMarkdown'],
      LintinSavedLists: ['all', 'read', 'create'],
      LintinKnowledge: ['models', 'episodeState'], LintinProviders: ['listProviders'], LintinASR: ['episodeState', 'segments'],
      LintinEpisodeChat: ['history', 'saveHistory'],
    };
    window.Capacitor = {
      PluginHeaders: Object.entries(methods).map(([name, list]) => ({ name, methods: [...list.map(method => ({ name: method, rtype: 'promise' })),
        ...(name === 'LintinLibrary' ? [{ name: 'addListener', rtype: 'callback' }] : [])] })),
      nativeCallback: (_, __, options, callback) => { const key = String(++callbacks); listeners.set(key, { event: options.eventName, callback }); return key; },
      nativePromise: async (plugin, method, options = {}) => {
        test.calls.push({ plugin, method, options: structuredClone(options) });
        if (plugin === 'LintinClips') {
          if (method === 'list') return reply(test.clips.map(item => clipItem(item.id)));
          if (method === 'episodeClips') return reply(test.clips.filter(item => item.episode_id === options.episodeID).map(item => clipItem(item.id)));
          if (method === 'detail') return reply({ clip: clipItem(options.id), sentences: data.sentences, source_layer: 'raw' });
          if (method === 'summaryState') return reply(test.summary === 'SUCCEEDED'
            ? { status: 'SUCCEEDED', summary: { title: '模型摘要标题', points: ['要点一'] }, run_id: 'r', error: null }
            : { status: test.summary, summary: null, run_id: null, error: null });
          if (method === 'generateSummary') { test.summary = 'SUCCEEDED'; return reply({ status: 'SUCCEEDED', summary: { title: '模型摘要标题', points: ['要点一'] }, run_id: 'r', error: null }); }
          if (method === 'delete') { test.clips = test.clips.filter(item => item.id !== options.id); return reply(options.id); }
          if (method === 'move') {
            // A Clip belongs to at most one list, like the Native repository.
            test.lists = test.lists.map(list => ({ ...list, clipIDs: list.id === options.listID ? [...new Set([...list.clipIDs, options.id])] : list.clipIDs.filter(id => id !== options.id) }));
            const list = test.lists.find(item => item.id === options.listID);
            test.clips = test.clips.map(item => item.id === options.id ? { ...item, list_id: list.id, list_name: list.name } : item);
            return reply(list);
          }
          if (method === 'removeFromList') {
            test.lists = test.lists.map(list => ({ ...list, clipIDs: list.clipIDs.filter(id => id !== options.id) }));
            test.clips = test.clips.map(item => item.id === options.id ? { ...item, list_id: null, list_name: null } : item); return reply(options.id);
          }
          if (method === 'planRange') return reply({ start_seconds: 12, end_seconds: 14.5, run_id: 'plan' });
          if (method === 'create') {
            const id = 'd4'.repeat(16);
            const clip = { ...test.clips[0], id, title: options.title, start_seconds: options.startSeconds, end_seconds: options.endSeconds, created_at: '2026-09-28T09:00:00.000Z', list_id: null, list_name: null };
            test.clips = [clip, ...test.clips];
            return reply({ clip: clipItem(id), summary_status: 'RUNNING', summary_error: null });
          }
          if (method.startsWith('share')) return { completed: true };
        }
        if (plugin === 'LintinLibrary') {
          if (method === 'capabilities') return { schemaVersion: 1, capabilities: ['player.snapshot.session-sequence.v1', 'player.settings.v1'] };
          if (method === 'playerState') return { state: structuredClone(player) };
          if (method === 'removeListener') { listeners.delete(options.callbackId); return {}; }
          if (method === 'queueState') return { queue: { revision: 0, episodeIDs: [], currentEpisodeID: null } };
          if (method === 'queueMetadata') return { schemaVersion: 1, queue: { revision: 0, episodeIDs: [], currentEpisodeID: null }, episodes: [] };
          if (method === 'listDownloads') return { revision: 0, downloads: [], downloadedBytes: 0 };
          if (method === 'listEpisodes') return { episodes: [] };
          if (method === 'listSubscriptions') return { subscriptions: [] };
          if (method === 'getEpisode') return { schemaVersion: 1, episode: { id: options.episodeID, podcastID: 70, title: '片段测试单集甲', podcastTitle: '片段测试播客',
            positionSeconds: 0, hasLocalAudio: true, audioOrigin: 'rss', remoteAudioUrl: 'https://fixture.invalid/a.mp3', publishedAt: '2026-09-20T00:00:00.000Z',
            description: '单集说明', durationSeconds: 600, userState: { episodeID: options.episodeID, starred: false, completed: false, isRead: false, inLibrary: true, inInbox: false, revision: 0 },
            workspaceReady: false, hasTranscript: true }, navigation: {} };
          if (method === 'clipReview') {
            const review = player.clipReview;
            if (options.action === 'start') player.clipReview = { clipIDs: options.clipIDs, index: options.index, autoplayNext: true, clipID: options.clipIDs[options.index], status: 'playing', position: 0, duration: 2.5, error: null };
            else if (options.action === 'move') Object.assign(review, { index: options.index, clipID: review.clipIDs[options.index], position: 0, status: 'playing' });
            else if (options.action === 'autoplay') review.autoplayNext = options.value;
            else if (options.action === 'pause') review.status = 'paused';
            else if (options.action === 'play') review.status = 'playing';
            else if (options.action === 'seek') review.position = options.value;
            else if (options.action === 'end') player.clipReview = null;
            emit(); return { state: structuredClone(player) };
          }
          if (method === 'playerCommand') { if (player.clipReview && ['pause', 'resume', 'seek'].includes(options.action)) player.clipReview = null; if (options.action === 'rate') player.rate = options.value; emit(); return { state: structuredClone(player) }; }
        }
        if (plugin === 'LintinSavedLists') {
          if (method === 'all') return reply(test.lists);
          if (method === 'read') return reply(test.lists.find(list => list.id === options.id));
          if (method === 'create') { const list = { ...options, id: 7101, episodeIDs: [], podcastIDs: [], clipIDs: [] }; test.lists.push(list); return reply(list); }
        }
        if (plugin === 'LintinKnowledge' && method === 'models') return { models: [{ capabilityID: '44444444-4444-4444-8444-444444444444', providerID: 'p',
          model: 'fixture-model', providerName: 'Fixture LLM', destination: 'fixture.invalid' }] };
        if (plugin === 'LintinKnowledge' && method === 'episodeState') return { state: { episodeID: options.episodeID, generation: 0, sourceAvailable: true, sourceKind: 'canonical_asr', status: 'EMPTY' } };
        if (plugin === 'LintinProviders') return { profiles: [] };
        if (plugin === 'LintinASR' && method === 'episodeState') return { state: { episodeID: options.episodeID, transcriptRevision: 1, task: null,
          transcript: { episodeID: options.episodeID, taskID: '55555555-5555-4555-8555-555555555555', revision: 1, rawSHA256: 'a'.repeat(64),
            language: 'zh', segmentCount: 6, contentBytes: 600 } } };
        if (plugin === 'LintinASR' && method === 'segments') return { episodeID: options.episodeID, taskID: options.taskID, offset: options.offset,
          segments: Array.from({ length: Math.min(options.limit, 6 - options.offset) }, (_, i) => {
            const index = options.offset + i;
            return { index, start: index * 5, end: index * 5 + 5, speaker: index < 3 ? 'A' : 'B', text: `第${index + 1}句逐字稿原文，用于剪切片段。` };
          }) };
        if (plugin === 'LintinEpisodeChat' && method === 'history') return { episodeID: options.episodeID, revision: 0, messagesJSON: '[]' };
        test.unexpected.push(`${plugin}.${method}`);
        throw Error(`Unexpected fixture method ${plugin}.${method}`);
      },
    };
  }, clipData());
}
