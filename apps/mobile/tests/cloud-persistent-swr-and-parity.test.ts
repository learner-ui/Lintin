import assert from 'node:assert/strict';
import test from 'node:test';
import { createCloudClipsCache } from '../src/clips/cloud-clips-cache.ts';
import {
  activeCloudCacheScope,
  activeCloudScope,
  formatCloudCacheScope,
  setActiveCloudScope,
} from '../src/cloud/cloud-client.ts';
import {
  createCloudSwrStore,
  createPersistentCacheDriver,
  wipeCloudPersistentCache,
  type StorageLike,
} from '../src/cloud/cloud-persistent-cache.ts';
import { structureShownotesHtml } from '../../../web/app/dashboard/episodes/[id]/shownotes-structure.ts';
import type { CatalogEpisode } from '../src/library/catalog.ts';
import { createCloudLibraryRuntime } from '../src/library/cloud-library-cache.ts';
import { createMobileRouteIntentController } from '../src/navigation/mobile-route-intent-controller.ts';
import {
  createActivePlayerSnapshotStore,
  nextPlaybackNoticeState,
  resolveResumePosition,
  sanitizePlaybackErrorNotice,
  toggleMobileEpisodePlayback,
} from '../src/player/active-player-snapshot.ts';

function createMemoryStorage(options?: { quotaChars?: number }): {
  storage: StorageLike;
  backing: Map<string, string>;
} {
  const backing = new Map<string, string>();
  const quotaChars = options?.quotaChars ?? Infinity;
  const storage: StorageLike = {
    get length() {
      return backing.size;
    },
    key(index: number) {
      return Array.from(backing.keys())[index] ?? null;
    },
    getItem(key: string) {
      return backing.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      let total = value.length;
      for (const [k, v] of backing.entries()) {
        if (k !== key) total += v.length;
      }
      if (total > quotaChars) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      backing.set(key, value);
    },
    removeItem(key: string) {
      backing.delete(key);
    },
  };
  return { storage, backing };
}

function createMinimalTemplateDocument(): Document {
  type MiniNode = {
    nodeType: number;
    textContent?: string;
    localName?: string;
    namespaceURI?: string;
    attributes?: Map<string, string>;
    getAttribute?: (name: string) => string | null;
    childNodes: MiniNode[];
  };

  function decodeEntities(text: string): string {
    return text
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&quot;', '"')
      .replaceAll('&#x27;', "'")
      .replaceAll('&#39;', "'")
      .replaceAll('&amp;', '&');
  }

  function parseHtmlFragment(html: string): MiniNode[] {
    const root: MiniNode = { nodeType: 11, childNodes: [] };
    const stack: MiniNode[] = [root];
    const voidTags = new Set(['br', 'img', 'hr', 'meta', 'link', 'input']);
    const tagRegex = /<\/?([a-zA-Z0-9-]+)([^>]*)>/g;
    let cursor = 0;

    for (const match of html.matchAll(tagRegex)) {
      const index = match.index ?? 0;
      if (index > cursor) {
        stack[stack.length - 1].childNodes.push({
          nodeType: 3,
          textContent: decodeEntities(html.slice(cursor, index)),
          childNodes: [],
        });
      }
      const full = match[0];
      const tagName = match[1].toLowerCase();
      const rawAttrs = match[2] ?? '';
      if (full.startsWith('</')) {
        for (let i = stack.length - 1; i > 0; i -= 1) {
          if (stack[i].localName === tagName) {
            stack.length = i;
            break;
          }
        }
      } else {
        const attrs = new Map<string, string>();
        for (const attrMatch of rawAttrs.matchAll(/([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))/g)) {
          const val = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? '';
          attrs.set(attrMatch[1].toLowerCase(), decodeEntities(val));
        }
        const element: MiniNode = {
          nodeType: 1,
          localName: tagName,
          namespaceURI: 'http://www.w3.org/1999/xhtml',
          attributes: attrs,
          getAttribute: (name: string) => attrs.get(name.toLowerCase()) ?? null,
          childNodes: [],
        };
        stack[stack.length - 1].childNodes.push(element);
        if (!voidTags.has(tagName) && !full.endsWith('/>')) {
          stack.push(element);
        }
      }
      cursor = index + full.length;
    }

    if (cursor < html.length) {
      stack[stack.length - 1].childNodes.push({
        nodeType: 3,
        textContent: decodeEntities(html.slice(cursor)),
        childNodes: [],
      });
    }
    return root.childNodes;
  }

  return {
    createElement(tag: string) {
      assert.equal(tag, 'template');
      let children: MiniNode[] = [];
      return {
        set innerHTML(value: string) {
          children = parseHtmlFragment(value);
        },
        get content() {
          return { childNodes: children };
        },
      };
    },
  } as unknown as Document;
}

test('formatCloudCacheScope & setActiveCloudScope survive ephemeral per-launch UUIDs and wipe on logout or user switch', () => {
  const user42 = { id: 42, email: 'u42@example.test', role: 'member' as const, status: 'active' };
  const user99 = { id: 99, email: 'u99@example.test', role: 'admin' as const, status: 'active' };

  const scopeLaunch1 = formatCloudCacheScope('11111111-1111-4111-8111-111111111111', user42, 'https://lintin.top/');
  const scopeLaunch2 = formatCloudCacheScope('22222222-2222-4222-8222-222222222222', user42, 'https://lintin.top');
  assert.equal(scopeLaunch1, 'cloud:https://lintin.top:user-42');
  assert.equal(scopeLaunch1, scopeLaunch2);

  setActiveCloudScope('11111111-1111-4111-8111-111111111111', user42, 'https://lintin.top');
  assert.equal(activeCloudScope(), '11111111-1111-4111-8111-111111111111');
  assert.equal(activeCloudCacheScope(), 'cloud:https://lintin.top:user-42');

  // Switching to another user changes cache scope cleanly.
  setActiveCloudScope('33333333-3333-4333-8333-333333333333', user99, 'https://lintin.top');
  assert.equal(activeCloudCacheScope(), 'cloud:https://lintin.top:user-99');

  // Sign-out clears both scopes.
  setActiveCloudScope(null);
  assert.equal(activeCloudScope(), null);
  assert.equal(activeCloudCacheScope(), null);
  wipeCloudPersistentCache();
});

test('persistent cache driver enforces LRU entry cap, byte budget, quota recovery, and complete scope wipe on logout', async () => {
  const { storage, backing } = createMemoryStorage({ quotaChars: 2_600 });
  let clock = 1_000;
  const driver = createPersistentCacheDriver({
    storage: () => storage,
    maxTotalChars: 2_200,
    now: () => clock,
  });

  const scopeA = 'cloud:https://lintin.top:user-42';
  driver.syncScope(scopeA);

  // Per-namespace LRU cap of 3 evicts key 'k1' when 'k4' is written.
  for (const k of ['k1', 'k2', 'k3', 'k4']) {
    clock += 10;
    assert.equal(driver.write({
      scope: scopeA,
      namespace: 'podcasts',
      key: k,
      data: { title: `Show ${k}` },
      maxNamespaceEntries: 3,
    }), true);
  }
  assert.equal(driver.read({ scope: scopeA, namespace: 'podcasts', key: 'k1' }), null);
  assert.deepEqual(driver.read<{ title: string }>({ scope: scopeA, namespace: 'podcasts', key: 'k4' })?.data, { title: 'Show k4' });

  // Byte budget + QuotaExceededError recovery evicts oldest entries so newer writes succeed without throwing.
  for (let i = 0; i < 8; i += 1) {
    clock += 10;
    assert.equal(driver.write({
      scope: scopeA,
      namespace: 'discovery',
      key: `page-${i}`,
      data: { blob: 'x'.repeat(450), i },
      maxNamespaceEntries: 10,
    }), true);
  }
  assert.deepEqual(driver.read<{ i: number }>({ scope: scopeA, namespace: 'discovery', key: 'page-7' })?.data.i, 7);

  // Cold-reopen SWR store hits persisted data in 0ms and silently refreshes in single-flight.
  let activeScope: string | null = scopeA;
  let fetches = 0;
  const swr1 = createCloudSwrStore<{ items: string[] }>({
    namespace: 'saved-lists',
    readScope: () => activeScope,
    persistent: driver,
    now: () => clock,
    fetcher: async () => {
      fetches += 1;
      return { items: [`list-v${fetches}`] };
    },
  });
  await swr1.read('all');
  assert.equal(fetches, 1);

  // Simulate cold app reopen (new RAM store instance, same persistent driver + same user scope):
  const swrColdReopen = createCloudSwrStore<{ items: string[] }>({
    namespace: 'saved-lists',
    readScope: () => activeScope,
    persistent: driver,
    now: () => clock,
    fetcher: async () => {
      fetches += 1;
      return { items: [`list-v${fetches}`] };
    },
  });
  assert.deepEqual(swrColdReopen.peek('all'), { items: ['list-v1'] });
  const coldImmediate = await swrColdReopen.read('all');
  assert.deepEqual(coldImmediate, { items: ['list-v1'] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetches, 2);
  assert.deepEqual(await swrColdReopen.read('all'), { items: ['list-v2'] });

  // Logout (`syncScope(null)`) wipes 100% of persistent storage keys!
  assert.equal(backing.size > 0, true);
  activeScope = null;
  driver.syncScope(null);
  assert.equal(backing.size, 0);
});

test('library runtime & clips cache serve 0ms cold-reload SWR and patch mutations in-place across partitions', async () => {
  const { storage } = createMemoryStorage();
  let clock = 5_000;
  const scope = 'cloud:https://lintin.top:user-7';
  const persistent = createPersistentCacheDriver({
    storage: () => storage,
    now: () => clock,
  });

  let inboxScans = 0;
  const runtime1 = createCloudLibraryRuntime({
    readScope: () => scope,
    persistent,
    now: () => clock,
    scanRows: async () => [{ id: 301, title: 'Unlocked Ep', workspace_ready: true, has_corrected: true }],
  });

  await runtime1.readPartitionRows('inbox', async () => {
    inboxScans += 1;
    return [
      { id: 201, title: 'Inbox Ep 1', in_inbox: true, starred: false, completed: false, is_read: false },
      { id: 202, title: 'Inbox Ep 2', in_inbox: true, starred: false, completed: false, is_read: false },
    ];
  });
  await runtime1.readPartitionRows('starred', async () => []);
  await runtime1.readUnlockedRows();
  assert.equal(inboxScans, 1);

  // In-place mutation: starring 201 adds it to `starred`; completing 201 removes it from `inbox`!
  runtime1.patchCachedEpisode(201, { starred: true, completed: true, is_read: true, in_inbox: false });
  assert.deepEqual(runtime1.peekPartitionRows('starred')?.map(r => r.id), [201]);
  assert.deepEqual(runtime1.peekPartitionRows('inbox')?.map(r => r.id), [202]);

  // Dismissing inbox empties `inbox` in-place immediately.
  runtime1.dismissCachedInbox();
  assert.deepEqual(runtime1.peekPartitionRows('inbox'), []);

  // Cold restart: new runtime2 hydrates starred & unlocked synchronously at t=0ms!
  const runtime2 = createCloudLibraryRuntime({
    readScope: () => scope,
    persistent,
    now: () => clock,
    scanRows: async () => [{ id: 301, title: 'Unlocked Ep', workspace_ready: true, has_corrected: true }],
  });
  assert.deepEqual(runtime2.peekPartitionRows('starred')?.map(r => r.id), [201]);
  assert.equal(runtime2.peekEpisodeRow(301)?.title, 'Unlocked Ep');

  // Clips cold-restart SWR + immediate clear on create/delete:
  const clipID = 'f'.repeat(32);
  let clipFetches = 0;
  const clips1 = createCloudClipsCache({
    readScope: () => scope,
    persistent,
    now: () => clock,
    fetchClips: async () => {
      clipFetches += 1;
      return [{
        id: clipID,
        episode_id: 301,
        podcast_id: 9,
        start_seconds: 5,
        end_seconds: 18,
        title: `Clip v${clipFetches}`,
        status: 'SUCCEEDED',
        created_at: '2026-11-18T00:00:00Z',
        episode_title: 'Unlocked Ep',
        podcast_title: 'Pod',
        excerpt: 'Quote',
      }];
    },
  });
  await clips1.read();
  assert.equal(clipFetches, 1);

  const clipsCold = createCloudClipsCache({
    readScope: () => scope,
    persistent,
    now: () => clock,
    fetchClips: async () => {
      clipFetches += 1;
      return [];
    },
  });
  assert.equal(clipsCold.episodeIDForClip(clipID), 301);
  const coldClips = await clipsCold.read();
  assert.equal(coldClips.list.length, 1);
  assert.equal(coldClips.list[0].title, 'Clip v1');

  // Delete/create invalidation wipes both RAM and persistent storage immediately.
  clipsCold.clear();
  assert.equal(clipsCold.episodeIDForClip(clipID), null);
});

test('Bug 1: cold-reopen active player snapshot hydrates synchronously at t=0ms, resumes at saved timestamp, and wipes on logout', () => {
  const { storage } = createMemoryStorage();
  let clock = 20_000;
  const persistent = createPersistentCacheDriver({
    storage: () => storage,
    now: () => clock,
  });
  const playerStore1 = createActivePlayerSnapshotStore({ persistent, now: () => clock });
  const scope = formatCloudCacheScope('uuid-launch-1', { id: 42, email: 'a@b.c', role: 'member', status: 'active' }, 'https://lintin.top');

  const activeEpisode: CatalogEpisode = {
    id: 12216,
    podcastID: 88,
    title: '国内方便面越卖越少，康师傅和统一怎么还更赚钱了？',
    podcastTitle: '声动早咖啡',
    artworkUrl: 'https://cdn.example/ep12216.jpg',
    podcastArtworkUrl: 'https://cdn.example/pod88.jpg',
    durationSeconds: 1420,
    positionSeconds: 342.5,
    remoteAudioUrl: 'https://cdn.example/ep12216.mp3',
    hasLocalAudio: false,
    audioOrigin: 'rss',
  };

  playerStore1.persistEpisode(scope, activeEpisode, { positionSeconds: 342.5, durationSeconds: 1420 });

  // Launch 2 with a brand-new launch UUID for the same user 42:
  const scopeLaunch2 = formatCloudCacheScope('uuid-launch-2', { id: 42, email: 'a@b.c', role: 'member', status: 'active' }, 'https://lintin.top');
  const playerStore2 = createActivePlayerSnapshotStore({ persistent, now: () => clock });

  const coldSession = playerStore2.readActiveSession(scopeLaunch2);
  assert.ok(coldSession);
  assert.equal(coldSession.episode.id, 12216);
  assert.equal(coldSession.episode.title, '国内方便面越卖越少，康师傅和统一怎么还更赚钱了？');
  assert.equal(coldSession.positionSeconds, 342.5);
  assert.equal(playerStore2.readEpisode(scopeLaunch2, 12216)?.podcastTitle, '声动早咖啡');

  // Tapping Play when cold-restored in `paused` state dispatches `command('resume')`:
  const calls: Array<{ kind: string; arg1?: unknown; arg2?: unknown }> = [];
  toggleMobileEpisodePlayback(coldSession.episode, {
    state: { episodeID: 12216, status: 'paused', position: 342.5 },
    play: async (id, startAt) => { calls.push({ kind: 'play', arg1: id, arg2: startAt }); },
    command: async (action, value) => { calls.push({ kind: 'command', arg1: action, arg2: value }); },
  });
  assert.deepEqual(calls, [{ kind: 'command', arg1: 'resume', arg2: undefined }]);

  // Tapping Play when cold-restored in `idle` or `failed` state dispatches `play(id, savedPosition)` (never resetting to 0:00!):
  calls.length = 0;
  toggleMobileEpisodePlayback(coldSession.episode, {
    state: { episodeID: null, status: 'idle', position: 0 },
    play: async (id, startAt) => { calls.push({ kind: 'play', arg1: id, arg2: startAt }); },
    command: async (action, value) => { calls.push({ kind: 'command', arg1: action, arg2: value }); },
  });
  assert.deepEqual(calls, [{ kind: 'play', arg1: 12216, arg2: 342.5 }]);

  calls.length = 0;
  toggleMobileEpisodePlayback(coldSession.episode, {
    state: { episodeID: 12216, status: 'failed', position: 518.2 },
    play: async (id, startAt) => { calls.push({ kind: 'play', arg1: id, arg2: startAt }); },
    command: async (action, value) => { calls.push({ kind: 'command', arg1: action, arg2: value }); },
  });
  assert.equal(resolveResumePosition(coldSession.episode, { episodeID: 12216, position: 518.2 }), 518.2);
  assert.deepEqual(calls, [{ kind: 'play', arg1: 12216, arg2: 518.2 }]);

  // Logout wipes active player session completely.
  persistent.syncScope(null);
  playerStore2.clear({ memoryOnly: true });
  assert.equal(playerStore2.readActiveSession(scopeLaunch2), null);
});

test('Bug 2: shownotes structure & descriptionHtml pipeline preserves Episode 12209 rich HTML and recovers collapsed inline bullets & timelines', () => {
  const doc = createMinimalTemplateDocument();
  assert.ok(doc);

  // 1. Rich Xiaoyuzhou `descriptionHtml` from `GET /api/episodes/12209` (`疯投圈`):
  const rich12209 = '<p>疯投圈首期韩国游学考察归来，韩流的「文化乘数」效应让韩国消费品牌获得了极大助益。</p><ul><li>文化影响力为什么是一门好生意？如何溢出到其他产业？</li><li>中国企业从韩流的影响力中，可以借用什么能力？</li></ul><h2>疯投圈韩国考察</h2><p>第二期计划于2027年春季进行。</p>';
  const renderedRich = structureShownotesHtml(rich12209);
  assert.match(renderedRich, /<ul><li>文化影响力为什么是一门好生意？如何溢出到其他产业？<\/li><li>中国企业从韩流的影响力中，可以借用什么能力？<\/li><\/ul>/);
  assert.match(renderedRich, /<h2>疯投圈韩国考察<\/h2>/);

  // 2. Collapsed single-line `<p>` ` * ` bullet fallback (e.g. pre-detail list row `description` in `ios_screenshot.png`):
  const collapsed12209 = '<p>疯投圈首期韩国游学考察归来，韩流的「文化乘数」效应让韩国消费品牌获得了极大助益。 * 文化影响力为什么是一门好生意？如何溢出到其他产业？ * 中国企业从韩流的影响力中，可以借用什么能力？ * 韩流四大娱乐公司营收加起来不如腾讯音乐，为何其影响力远超自身体量？</p>';
  const renderedCollapsed = structureShownotesHtml(collapsed12209);
  assert.match(renderedCollapsed, /<p>疯投圈首期韩国游学考察归来，韩流的「文化乘数」效应让韩国消费品牌获得了极大助益。<\/p>/);
  assert.match(renderedCollapsed, /<ul><li>文化影响力为什么是一门好生意？/);
  assert.doesNotMatch(renderedCollapsed, /获得了极大助益。\s*\*\s*文化影响力/);

  // 3. Collapsed single-<p> timeline (Episode 10732 `半拿铁` RSS/Apple):
  const collapsedTimeline = '<p>主播 | 刘飞 潇磊 本期聊聊星巴克。 —— 时间轴： 03:30 第一回：寒门立志闯江湖 09:21 舒尔茨的职业生涯转折 15:47 第二回：意式浓缩惊四座</p>';
  const renderedTimeline = structureShownotesHtml(collapsedTimeline);
  assert.match(renderedTimeline, /03:30 第一回[\s\S]*<br>[\s\S]*09:21 舒尔茨[\s\S]*<br>[\s\S]*15:47 第二回/);

  // 4. Literal Private Use Area sentinel text stays plain text and never duplicates anchors:
  const sentinelInput = '<p>Intro. * First \uE000T0\uE001 marker. * Second <a href="https://example.com">link</a></p>';
  const renderedSentinel = structureShownotesHtml(sentinelInput);
  assert.equal((renderedSentinel.match(/<a\b/gi) ?? []).length, 1);
  assert.ok(renderedSentinel.includes('\uE000T0\uE001'));
});

test('Bug 3: playback error notice ignores benign/transient states, deduplicates, and clears immediately on recovery', () => {
  assert.equal(sanitizePlaybackErrorNotice('Cancelled'), null);
  assert.equal(sanitizePlaybackErrorNotice('AbortError'), null);
  assert.equal(sanitizePlaybackErrorNotice('队列已变化，正在等待最新状态。'), null);
  assert.equal(sanitizePlaybackErrorNotice('The operation couldn’t be completed. (NSURLErrorDomain error -999.)'), null);
  assert.equal(
    sanitizePlaybackErrorNotice('队列元数据读取失败。', { isMetadataErrorOnly: true, queueDrawerOpen: false }),
    null,
  );
  assert.equal(
    sanitizePlaybackErrorNotice('队列元数据读取失败。', { isMetadataErrorOnly: true, queueDrawerOpen: true }),
    '队列元数据读取失败。',
  );
  assert.equal(
    sanitizePlaybackErrorNotice('播放进度未能同步到云端，请检查网络或重新登录；重新播放前请留意进度。', { playerStatus: 'playing' }),
    null,
  );

  let state = { message: '', sequence: 0, lastSeenKey: null as string | null };
  const realErr = sanitizePlaybackErrorNotice('本集音频暂时无法访问，请稍后重试。', { playerStatus: 'failed' });
  state = nextPlaybackNoticeState(state, realErr);
  assert.deepEqual(state, { message: '本集音频暂时无法访问，请稍后重试。', sequence: 1, lastSeenKey: '本集音频暂时无法访问，请稍后重试。' });

  // Duplicate emission does NOT increment sequence or re-flash banner.
  const sameRef = nextPlaybackNoticeState(state, realErr);
  assert.equal(sameRef, state);

  // Recovery (`error` -> null) clears `message` to '' and resets `lastSeenKey` to null!
  const cleared = nextPlaybackNoticeState(state, null);
  assert.deepEqual(cleared, { message: '', sequence: 1, lastSeenKey: null });

  // Subsequent new failure after recovery surfaces cleanly as sequence 2.
  const second = nextPlaybackNoticeState(cleared, realErr);
  assert.equal(second.sequence, 2);
});

test('Task 2: mobile click-intent controller pre-warms Bottom Nav, Episode, Podcast, Discovery, Lists, Clips & Ask with 4s cooldown', () => {
  let clock = 1_000;
  let loggedIn = true;
  const events: string[] = [];

  const intent = createMobileRouteIntentController({
    hasActiveScope: () => loggedIn,
    readLanguage: () => 'zh',
    warmHome: () => { events.push('home'); },
    warmAsk: () => { events.push('ask'); },
    warmSavedAsk: id => { events.push(`answer:${id}`); },
    warmLibraryEpisodes: state => { events.push(`library:${state}`); },
    warmLibraryPodcasts: () => { events.push('podcasts'); },
    warmSavedLists: () => { events.push('lists'); },
    warmSavedListDetail: id => { events.push(`list:${id}`); },
    warmClips: () => { events.push('clips'); },
    warmEpisode: id => { events.push(`episode:${id}`); },
    warmPodcast: id => { events.push(`podcast:${id}`); },
    warmCollections: () => { events.push('collections'); },
    warmCollection: slug => { events.push(`collection:${slug}`); },
    warmTrending: (kind, category, lang) => { events.push(`trending:${kind}:${category ?? ''}:${lang}`); },
    warmBilling: () => { events.push('billing'); },
  }, { warmCooldownMs: 4_000, now: () => clock });

  // Bottom Nav taps (`touchstart` -> `pointerdown` -> `click` within 4s deduplicate to 1 warm each!):
  assert.equal(intent.warm('/dashboard/home'), true);
  assert.equal(intent.warm('#/dashboard/home'), false); // Deduplicated within 4s!
  assert.equal(intent.warm('/dashboard/ask'), true);
  assert.equal(intent.warm('/dashboard/episodes'), true);
  assert.equal(intent.warm('/dashboard/episodes?view=process'), true);
  assert.equal(intent.warm('/dashboard/billing'), true);

  // Detail & secondary index links:
  assert.equal(intent.warm('/dashboard/episodes/12209'), true);
  assert.equal(intent.warm('/dashboard/podcasts/136'), true);
  assert.equal(intent.warm('/dashboard/podcasts'), true);
  assert.equal(intent.warm('/dashboard/lists'), true);
  assert.equal(intent.warm('/dashboard/lists/7'), true);
  assert.equal(intent.warm('/dashboard/clips'), true);
  assert.equal(intent.warm('/dashboard/collections'), true);
  assert.equal(intent.warm('/dashboard/collections/ai-weekly'), true);
  assert.equal(intent.warm('/dashboard/trending/latest?category=tech'), true);
  assert.equal(intent.warm('/dashboard/answer/run-abc'), true);
  assert.equal(intent.warm('https://external.example/foo'), false);

  assert.deepEqual(events, [
    'home',
    'ask',
    'library:inbox',
    'library:process',
    'billing',
    'episode:12209',
    'podcast:136',
    'podcasts',
    'lists',
    'list:7',
    'clips',
    'collections',
    'collection:ai-weekly',
    'trending:latest:tech:zh',
    'answer:run-abc',
  ]);

  // Past 4s cooldown: warming `/dashboard/home` fires again.
  clock += 4_500;
  assert.equal(intent.warm('/dashboard/home'), true);
  assert.equal(events.at(-1), 'home');

  // Logged out: never warms anything.
  loggedIn = false;
  clock += 5_000;
  assert.equal(intent.warm('/dashboard/home'), false);
});
