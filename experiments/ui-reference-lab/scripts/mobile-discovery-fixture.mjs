import { libraryPodcastsData } from './mobile-podcast-detail-fixture.mjs';

// Home / Discovery fixtures shared by the Web (HTTP routes) and iOS (fake Native transport) matrix sides.
// Synthetic public metadata only: no network, no images, no personal data.
const day = (offset) => new Date(Date.UTC(2026, 8, 27, 8) - offset * 86_400_000).toISOString();

function publicEpisode(id, podcast, title, offset, extra = {}) {
  return { id, podcast_id: podcast, title, published_at: day(offset), description: `<p>${title} 的公开节目说明，用于核对卡片排版。</p>`,
    duration_seconds: 1500 + (id % 9) * 120, podcast_title: `公共播客 ${podcast - 940_000}`, podcast_image_url: null, episode_image_url: null,
    category: 'Technology', podcast_rank: podcast - 940_000, processing_status: 'CATALOGED', source_storefront: 'cn',
    source_rank: podcast - 940_000, source_provider: 'apple-marketing-tools', source_score: null, ...extra };
}

export function discoveryData() {
  const popular = Array.from({ length: 24 }, (_, index) => publicEpisode(950_001 + index, 940_001 + (index % 8),
    `热门单集 ${String(index + 1).padStart(2, '0')}：播客里的长期趋势`, Math.floor(index / 8)));
  const latest = Array.from({ length: 4 }, (_, index) => publicEpisode(951_001 + index, 940_009, `已处理单集 ${index + 1}`, index,
    { processing_status: 'SEARCHABLE', source_provider: 'local_upload', category: null, podcast_rank: null, source_storefront: null, source_rank: null }));
  const podcasts = Array.from({ length: 12 }, (_, index) => ({ id: 940_001 + index, title: `公共播客 ${index + 1}`,
    author: index % 3 ? `主播 ${index + 1}` : null, image_url: null, feed_url: `https://fixture.invalid/public/${index + 1}.xml`, episode_count: 8,
    latest_published_at: day(index), category: 'Technology', rank: index + 1, source_storefront: 'cn', source_rank: index + 1,
    source_provider: 'apple-marketing-tools', source_score: null }));
  const collection = (id, name, description, offset) => ({ id, name, description, image_url: null, curator_name: 'Local editorial rules',
    selection_basis: 'metadata_topic_editorial_v3', episode_count: 5,
    episodes: Array.from({ length: 5 }, (_, index) => publicEpisode(952_001 + offset * 10 + index, 940_001 + ((offset + index) % 8),
      `${name} · 第 ${index + 1} 期`, index, { category: null, podcast_rank: null, source_storefront: null, source_rank: null, source_provider: 'apple-top' })) });
  const collections = [collection('ai-agents-openclaw', 'AI Agent 与 OpenClaw', '从个人智能体到 Agentic 工作流：近期跨节目讨论精选', 0),
    collection('nvidia-ai-infrastructure', 'Nvidia 与 AI 基础设施', '芯片、算力、数据中心与 AI 产业链的关键对谈', 1),
    collection('space-exploration', '太空探索', '火箭、登月与深空探测的最新进展', 2)];
  const home = { collections: collections.map(item => ({ ...item, episodes: item.episodes.slice(0, 4) })), for_you: popular.slice(3, 21),
    popular_episodes: popular, popular_podcasts: podcasts.slice(0, 8), latest,
    metadata: { provider: 'apple-marketing-tools', storefront: 'cn', generated_at: '2026-09-28T00:00:00.000Z', public_podcast_count: 12,
      public_episode_count: 24, ranking_basis: { popular_podcasts: 'external_chart_rank_v1' }, storefronts: ['cn'], providers: ['apple-marketing-tools'],
      source_count: 1, source_snapshots: [] } };
  const library = libraryPodcastsData();
  const updates = Array.from({ length: 5 }, (_, index) => ({ id: 960_001 + index, podcast: library.native[index % 3], title: `关注更新 ${index + 1}`, offset: index }));
  return {
    home, popular, latest, podcasts, collections,
    web: { podcasts: library.web, updates: updates.map(item => ({ id: item.id, podcast_id: item.podcast.id, title: item.title,
      podcast_title: item.podcast.title, published_at: day(item.offset), description: '更新说明', duration_seconds: 1800,
      podcast_image_url: null, episode_image_url: null })) },
    native: { podcasts: library.native, updates: updates.map(item => ({ id: item.id, podcastID: item.podcast.id, title: item.title,
      podcastTitle: item.podcast.title, artworkUrl: null, podcastArtworkUrl: null, durationSeconds: 1800, positionSeconds: 0,
      remoteAudioUrl: `https://fixture.invalid/audio/${item.id}.mp3`, hasLocalAudio: false, audioOrigin: 'rss', publishedAt: day(item.offset),
      description: '更新说明', lastPlayedAt: null,
      userState: { episodeID: item.id, starred: false, completed: false, isRead: false, inLibrary: true, inInbox: true, revision: 0 } })) },
  };
}

export async function installWebDiscoveryRoutes(page, forbidden, data = discoveryData()) {
  const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url()), method = route.request().method(), path = url.pathname, query = url.searchParams;
    if (method === 'GET' && path === '/api/episodes' && ['queued', 'history'].includes(query.get('state'))) return json(route, []);
    if (method === 'GET' && path === '/api/episodes' && query.get('state') === 'updates') return json(route, data.web.updates.slice(0, Number(query.get('limit'))));
    if (method === 'GET' && path === '/api/podcasts') return json(route, data.web.podcasts);
    if (method === 'GET' && path === '/api/discovery/home') return json(route, data.home);
    if (method === 'GET' && path === '/api/discovery/podcasts') return json(route, data.podcasts.slice(0, Number(query.get('limit'))));
    if (method === 'GET' && path === '/api/discovery/episodes') {
      return json(route, (query.get('kind') === 'latest' ? data.latest : data.popular).slice(0, Number(query.get('limit'))));
    }
    if (method === 'GET' && path === '/api/discovery/collections') return json(route, data.collections);
    const collection = path.match(/^\/api\/discovery\/collections\/([a-z0-9_-]+)$/);
    if (method === 'GET' && collection) return json(route, data.collections.find(item => item.id === collection[1]) ?? { detail: 'missing' },
      data.collections.some(item => item.id === collection[1]) ? 200 : 404);
    forbidden.push(`${method} ${path}${url.search}`);
    return json(route, { detail: 'not in fixture' }, 418);
  });
}

/** Isolated Native transport for the formal iOS routes. Not an iOS runtime, device or network source. */
export async function discoveryNativeFixture(page, data = discoveryData()) {
  await page.addInitScript(data => {
    window.CapacitorCustomPlatform = { name: 'ios' };
    const test = window.discoveryTest = { calls: [], unexpected: [], failHome: false, shareCompleted: true, data };
    const listeners = new Map(); let callbacks = 0;
    const player = { schemaVersion: 1, sessionId: '44444444-4444-4444-8444-444444444444', sequence: 1, episodeID: null, title: null,
      status: 'idle', position: 0, duration: null, rate: 1, volume: 1, error: null };
    const queue = { revision: 0, episodeIDs: [], currentEpisodeID: null };
    const emit = (event, value) => { for (const listener of listeners.values()) if (listener.event === event) listener.callback(structuredClone(value)); };
    test.emit = emit;
    const reply = value => ({ valueJSON: JSON.stringify(value) });
    const everyEpisode = () => [...data.popular, ...data.latest, ...data.collections.flatMap(item => item.episodes)];
    const methods = {
      SystemBars: ['setStyle'],
      Keyboard: ['setResizeMode', 'setAccessoryBarVisible', 'removeListener'],
      LintinLibrary: ['capabilities', 'playerState', 'playerCommand', 'playEpisode', 'queueState', 'queueMetadata', 'queueCommand', 'listDownloads',
        'listEpisodes', 'listSubscriptions', 'listPodcasts', 'removeListener'],
      LintinDiscovery: ['home', 'refresh', 'podcasts', 'episodes', 'collections', 'collection', 'shareCollection', 'removeListener'],
    };
    window.Capacitor = {
      PluginHeaders: Object.entries(methods).map(([name, list]) => ({ name, methods: [...list.map(method => ({ name: method, rtype: 'promise' })),
        { name: 'addListener', rtype: 'callback' }] })),
      nativeCallback: (plugin, _, options, callback) => { const key = String(++callbacks); listeners.set(key, { event: options.eventName, callback }); return key; },
      nativePromise: async (plugin, method, options = {}) => {
        test.calls.push({ plugin, method, options: structuredClone(options) });
        if (plugin === 'SystemBars' && method === 'setStyle') return {};
        if (plugin === 'Keyboard' && ['setResizeMode', 'setAccessoryBarVisible'].includes(method)) return {};
        if (method === 'removeListener') { listeners.delete(options.callbackId); return {}; }
        if (plugin === 'LintinDiscovery') {
          if (method === 'refresh') return {};
          if (method === 'home') { if (test.holdHome) await new Promise(resolve => { test.releaseHome = resolve; }); if (test.failHome) throw Error('本机发现内容读取失败，请重试。'); return reply(data.home); }
          if (method === 'podcasts') return reply(data.podcasts.slice(0, options.limit));
          if (method === 'episodes') return reply((options.kind === 'latest' ? data.latest : data.popular).slice(0, options.limit));
          if (method === 'collections') return reply(data.collections.slice(0, options.limit));
          if (method === 'collection') {
            const found = data.collections.find(item => item.id === options.id);
            if (!found) throw Error('没有找到这个合集'); return reply(found);
          }
          if (method === 'shareCollection') return { completed: test.shareCompleted };
        }
        if (plugin === 'LintinLibrary') {
          if (method === 'capabilities') return { schemaVersion: 1, capabilities: ['player.snapshot.session-sequence.v1', 'player.settings.v1'] };
          if (method === 'playerState') return { state: structuredClone(player) };
          if (method === 'queueState') return { queue: structuredClone(queue) };
          if (method === 'queueMetadata') return { schemaVersion: 1, queue: structuredClone(queue), episodes: data.native.updates.filter(item => queue.episodeIDs.includes(item.id)) };
          if (method === 'listDownloads') return { revision: 0, downloads: [], downloadedBytes: 0 };
          if (method === 'listSubscriptions') return { subscriptions: [] };
          if (method === 'listPodcasts') return { podcasts: structuredClone(data.native.podcasts) };
          if (method === 'listEpisodes' && options.state === 'updates') return { episodes: structuredClone(data.native.updates) };
          if (method === 'queueCommand') {
            queue.episodeIDs = [...queue.episodeIDs.filter(id => id !== options.episodeID), options.episodeID]; queue.revision++;
            emit('queueChanged', queue); return { queue: structuredClone(queue) };
          }
          if (method === 'playEpisode') {
            queue.episodeIDs = [...new Set([...queue.episodeIDs, options.episodeID])];
            queue.currentEpisodeID = options.episodeID; queue.revision++;
            emit('queueChanged', queue);
            const episode = everyEpisode().find(item => item.id === options.episodeID);
            Object.assign(player, { episodeID: options.episodeID, title: episode?.title ?? null, status: 'playing', position: 0,
              duration: episode?.duration_seconds ?? null, sequence: player.sequence + 1 });
            emit('playerStateChanged', player); return { state: structuredClone(player) };
          }
          if (method === 'playerCommand') { player.sequence++; player.status = options.action === 'pause' ? 'paused' : 'playing'; emit('playerStateChanged', player); return { state: structuredClone(player) }; }
        }
        test.unexpected.push(`${plugin}.${method}`);
        throw Error(`Unexpected fixture method ${plugin}.${method}`);
      },
    };
  }, data);
}
