import { createPodcastDetailFixture } from './podcast-detail-fixture.mjs';

const iso = value => new Date(value).toISOString();

/** Native DTOs converted from the Web Podcast Detail fixture, so both runtimes render identical facts. */
export function podcastDetailNativeData() {
  const web = createPodcastDetailFixture();
  const podcast = {
    id: web.detail.id, title: web.detail.title, image_url: web.detail.image_url, feed_url: web.detail.feed_url,
    following: Boolean(web.detail.following), starred: Boolean(web.detail.starred), episode_count: web.episodes.length,
    latest_published_at: web.detail.latest_published_at, list_id: web.detail.list_id, list_name: web.detail.list_name,
    author: web.detail.author, description: web.detail.description,
    notifications_enabled: Boolean(web.detail.notifications_enabled), library_episode_count: web.episodes.length,
  };
  const episodes = web.episodes.map(episode => ({
    id: episode.id, title: episode.title, podcastTitle: episode.podcast_title, artworkUrl: null,
    podcastArtworkUrl: episode.podcast_image_url, durationSeconds: episode.duration_seconds,
    positionSeconds: episode.play_position_seconds, remoteAudioUrl: `https://fixture.invalid/audio/${episode.id}.mp3`,
    hasLocalAudio: false, audioOrigin: 'rss', podcastID: podcast.id, publishedAt: iso(episode.published_at),
    description: episode.description, lastPlayedAt: null,
    userState: { episodeID: episode.id, starred: Boolean(episode.starred), completed: Boolean(episode.completed), isRead: false,
      inLibrary: true, inInbox: false, revision: 0 },
    workspaceReady: false, hasTranscript: episode.transcript_status === 'succeeded',
  }));
  return { web, podcast, episodes, libraryPodcasts: [], lists: [{ id: 918_290, name: 'Matrix Podcast List', kind: 'podcasts', icon: 'book',
    description: 'In-memory list fixture', episodeIDs: [], podcastIDs: [] }] };
}

/** Library / Podcasts rows in both transports. Web gets desktop numbers, Native its booleans; values are identical. */
export function libraryPodcastsData() {
  const rows = [
    ['Alpha Morning Brief', 1, 0, '2026-09-20T09:00:00Z', '2026-08-01T00:00:00.000Z', null],
    ['Beta Deep Dive', 1, 1, '2026-09-25T09:00:00Z', '2026-07-01T00:00:00.000Z', 'Matrix Podcast List'],
    ['Gamma Interviews', 1, 0, '2026-09-10T09:00:00Z', null, null],
    ['Delta Starred Only', 0, 1, '2026-09-27T09:00:00Z', '2026-09-01T00:00:00.000Z', null],
    ['Epsilon Weekly', 1, 1, '2026-08-30T09:00:00Z', '2026-06-01T00:00:00.000Z', null],
  ].map(([title, following, starred, latest, resolved, listName], index) => ({
    id: 930_001 + index, title, image_url: null, author: `Host ${index + 1}`,
    description: `<p>${title} description for the shared podcast row.</p>`, episode_count: 3 + index,
    latest_published_at: latest, resolved_at: resolved, following, starred,
    list_id: listName ? 918_290 : null, list_name: listName, feed_url: `https://fixture.invalid/feeds/${index + 1}.xml`,
  }));
  const native = rows.map(row => ({ ...row, following: Boolean(row.following), starred: Boolean(row.starred),
    notifications_enabled: false, library_episode_count: row.episode_count }));
  return { web: rows, native };
}

/** Isolated Native transport for the formal Mobile route. It is not an iOS runtime or a device result. */
export async function podcastNativeFixture(page, data = podcastDetailNativeData()) {
  await page.addInitScript(({ podcast, episodes, lists, libraryPodcasts }) => {
    window.CapacitorCustomPlatform = { name: 'ios' };
    const test = window.podcastTest = { calls: [], podcast, episodes, lists, libraryPodcasts, failPodcast: false, failRefresh: false,
      shareCompleted: true, delay: 0, unexpected: [] };
    const listeners = new Map(); let callbacks = 0;
    const player = { schemaVersion: 1, sessionId: '22222222-2222-4222-8222-222222222222', sequence: 1, episodeID: null,
      title: null, status: 'idle', position: 0, duration: null, rate: 1, volume: 1, error: null };
    const queue = { revision: 0, episodeIDs: [], currentEpisodeID: null };
    const emit = (event, value) => { for (const listener of listeners.values()) if (listener.event === event) listener.callback(structuredClone(value)); };
    const reply = value => ({ valueJSON: JSON.stringify(value) });
    const wait = () => new Promise(resolve => setTimeout(resolve, test.delay));
    const byID = id => test.episodes.find(episode => episode.id === id);
    const methods = {
      LintinLibrary: ['capabilities', 'getEpisode', 'listPodcasts', 'getPodcast', 'podcastEpisodes', 'catalogHistory', 'loadCatalogHistory', 'refreshFeed', 'listEpisodes', 'listSubscriptions', 'refreshSubscriptions', 'previewFeed', 'importFeed',
        'playerState', 'playEpisode', 'playerCommand', 'queueState', 'queueMetadata', 'queueCommand', 'setEpisodeState', 'listDownloads', 'shareEpisode', 'exportEpisode', 'removeListener'],
      LintinSavedLists: ['all', 'podcastState', 'movePodcast', 'removePodcast', 'create', 'sharePodcast', 'copyPodcastFeed', 'moveEpisode', 'removeEpisode'],
      LintinProviders: ['listProviders'], LintinASR: ['episodeState'], LintinKnowledge: ['episodeState', 'models'],
    };
    window.Capacitor = {
      PluginHeaders: Object.entries(methods).map(([name, list]) => ({ name, methods: [
        ...list.map(method => ({ name: method, rtype: 'promise' })),
        ...(name === 'LintinLibrary' ? [{ name: 'addListener', rtype: 'callback' }] : []),
      ] })),
      nativeCallback: (_, __, options, callback) => { const key = String(++callbacks); listeners.set(key, { event: options.eventName, callback }); return key; },
      nativePromise: async (plugin, method, options = {}) => {
        test.calls.push({ plugin, method, options: structuredClone(options) });
        if (plugin === 'LintinLibrary') {
          if (method === 'listPodcasts') { await wait(); return { podcasts: structuredClone(test.libraryPodcasts) }; }
          if (method === 'getPodcast') {
            await wait(); if (test.failPodcast) throw Error('本机播客读取失败');
            const listed = test.libraryPodcasts.find(item => item.id === options.id);
            return { podcast: structuredClone(listed ?? test.podcast) };
          }
          if (method === 'catalogHistory' || method === 'loadCatalogHistory') return { history: { status: 'exhausted', has_more: false, added: 0 } };
          if (method === 'podcastEpisodes') {
            await wait();
            const ordered = options.oldestFirst ? [...test.episodes].reverse() : test.episodes;
            // Library rows reuse the same fixture episodes; tag them with the requested podcast identity.
            return { episodes: structuredClone(ordered.slice(options.offset, options.offset + options.limit)).map(episode => ({ ...episode, podcastID: options.id })) };
          }
          if (method === 'refreshFeed') {
            await new Promise(resolve => setTimeout(resolve, 240));
            if (test.failRefresh) throw Error('RSS temporarily unavailable');
            if (!byID(918_299)) test.episodes = [{ ...test.episodes[0], id: 918_299, title: 'Newly fetched public episode',
              publishedAt: '2026-09-15T09:00:00.000Z', hasTranscript: false, userState: { ...test.episodes[0].userState, episodeID: 918_299 } }, ...test.episodes];
            test.podcast.episode_count = test.episodes.length;
            return { result: { podcastID: options.podcastID, notModified: false, receivedEpisodes: test.episodes.length, skippedItems: 0 } };
          }
          if (method === 'getEpisode') {
            const episode = byID(options.episodeID);
            return { schemaVersion: 1, episode: structuredClone(episode), navigation: {} };
          }
          if (method === 'capabilities') return { schemaVersion: 1, capabilities: ['player.snapshot.session-sequence.v1', 'player.settings.v1'] };
          if (method === 'shareEpisode') return { completed: test.shareCompleted };
          if (method === 'exportEpisode') return { completed: true };
          if (method === 'removeListener') { listeners.delete(options.callbackId); return {}; }
          if (method === 'listEpisodes') return { episodes: structuredClone(test.episodes) };
          if (method === 'listSubscriptions') return { subscriptions: [] };
          if (method === 'refreshSubscriptions') return { checked: 0, changed: 0, failed: 0 };
          if (method === 'listDownloads') return { revision: 0, downloads: [], downloadedBytes: 0 };
          if (method === 'playerState') return { state: structuredClone(player) };
          if (method === 'queueState') return { queue: structuredClone(queue) };
          if (method === 'queueMetadata') return { schemaVersion: 1, queue: structuredClone(queue), episodes: queue.episodeIDs.map(id => structuredClone(byID(id))) };
          if (method === 'setEpisodeState') {
            const episode = byID(options.episodeID);
            if (options.expectedRevision !== episode.userState.revision) throw Error('版本冲突');
            episode.userState = { ...episode.userState, [options.field]: options.value, revision: episode.userState.revision + 1 };
            return { state: structuredClone(episode.userState) };
          }
          if (method === 'queueCommand') {
            queue.episodeIDs = [...queue.episodeIDs.filter(id => id !== options.episodeID), options.episodeID]; queue.revision++;
            emit('queueChanged', queue); return { queue: structuredClone(queue) };
          }
          if (method === 'playEpisode') {
            Object.assign(player, { episodeID: options.episodeID, title: byID(options.episodeID).title, status: 'playing', position: 0,
              duration: byID(options.episodeID).durationSeconds, sequence: player.sequence + 1 });
            queue.episodeIDs = [options.episodeID]; queue.currentEpisodeID = options.episodeID; queue.revision++;
            emit('queueChanged', queue); emit('playerStateChanged', player); return { state: structuredClone(player) };
          }
          if (method === 'playerCommand') { player.sequence++; player.status = options.action === 'pause' ? 'paused' : 'playing'; emit('playerStateChanged', player); return { state: structuredClone(player) }; }
        }
        if (plugin === 'LintinSavedLists') {
          if (method === 'all') return reply(test.lists);
          if (method === 'podcastState') {
            if (options.confirmed !== true) throw Error('unconfirmed');
            const target = test.libraryPodcasts.find(item => item.id === options.id) ?? test.podcast;
            for (const key of ['starred', 'following', 'notifications_enabled']) if (key in options) target[key] = options[key];
            return reply(options.id);
          }
          if (method === 'movePodcast') {
            test.lists.forEach(list => { list.podcastIDs = list.id === options.listID ? [options.podcastID] : list.podcastIDs.filter(id => id !== options.podcastID); });
            const list = test.lists.find(item => item.id === options.listID);
            Object.assign(test.podcast, { list_id: list.id, list_name: list.name }); return reply(list);
          }
          if (method === 'removePodcast') {
            const list = test.lists.find(item => item.id === options.listID);
            list.podcastIDs = list.podcastIDs.filter(id => id !== options.podcastID);
            Object.assign(test.podcast, { list_id: null, list_name: null }); return reply(list);
          }
          if (method === 'create') { const list = { name: options.name, kind: options.kind, icon: options.icon, description: options.description, id: 918_291 + test.lists.length, episodeIDs: [], podcastIDs: [] }; test.lists.push(list); return reply(list); }
          if (method === 'sharePodcast') return { completed: test.shareCompleted };
          if (method === 'copyPodcastFeed') return {};
          if (method === 'moveEpisode' || method === 'removeEpisode') {
            const list = test.lists.find(item => item.id === options.listID);
            test.lists.forEach(item => { item.episodeIDs = item.episodeIDs.filter(id => id !== options.episodeID); });
            if (method === 'moveEpisode') list.episodeIDs.push(options.episodeID);
            return reply(list);
          }
        }
        if (plugin === 'LintinProviders') return { profiles: [] };
        if (plugin === 'LintinASR') return { state: { episodeID: options.episodeID, transcriptRevision: 0 } };
        if (plugin === 'LintinKnowledge' && method === 'episodeState') return { state: { episodeID: options.episodeID, generation: 0, sourceAvailable: false, sourceKind: 'canonical_asr', status: 'EMPTY' } };
        if (plugin === 'LintinKnowledge' && method === 'models') return { models: [] };
        test.unexpected.push(`${plugin}.${method}`);
        throw Error(`Unexpected fixture method ${plugin}.${method}`);
      },
    };
  }, data);
}
