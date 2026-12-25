import assert from 'node:assert/strict';
import test from 'node:test';
import { readCachedTranscriptSnapshot } from '../src/asr/native-asr.ts';
import {
  clearCloudEpisodeDetailCache,
  createCloudEpisodeDetailStore,
  DETAIL_CACHE_TTL_MS,
  fetchCloudEpisodeDetail,
  getOrComputeEpisodeDerived,
  invalidateCloudEpisodeDetail,
  readCloudEpisodeAccess,
  readCloudSavedHighlights,
  type CloudEpisodeDetail,
} from '../src/cloud/cloud-episode-detail.ts';
import { createPersistentCacheDriver, type StorageLike } from '../src/cloud/cloud-persistent-cache.ts';
import { readCachedKnowledgeSnapshot } from '../src/knowledge/native-knowledge.ts';

test('readCloudEpisodeAccess and readCloudSavedHighlights filter valid payloads safely', () => {
  const detail: CloudEpisodeDetail = {
    episode: { id: 9, title: 'Cloud Ep' },
    access: { locked: true, unlock_cost: 3, preview: 'Preview text...' },
    highlights: [
      { id: 101, episode_id: 9, start_seconds: 12, end_seconds: 24, selected_text: 'Key sentence', note: 'note', created_at: '2026-11-16T00:00:00Z' },
      { id: -1, episode_id: 9, start_seconds: 0, end_seconds: 1, selected_text: 'Invalid negative id', created_at: '2026-11-16T00:00:00Z' },
      { id: 102, episode_id: 9, start_seconds: 1, end_seconds: 2, selected_text: 42 as unknown as string, created_at: '2026-11-16T00:00:00Z' },
    ],
  };

  assert.deepEqual(readCloudEpisodeAccess(detail), {
    locked: true,
    unlock_cost: 3,
    preview: 'Preview text...',
  });
  const saved = readCloudSavedHighlights(detail);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].id, 101);
  assert.equal(saved[0].selected_text, 'Key sentence');
  assert.deepEqual(readCloudSavedHighlights({ episode: { id: 9 } }), []);
});

test('fetchCloudEpisodeDetail rejects invalid IDs and already-aborted requests before calling native bridge', async () => {
  clearCloudEpisodeDetailCache();
  await assert.rejects(() => fetchCloudEpisodeDetail(0), /单集标识无效/);
  await assert.rejects(() => fetchCloudEpisodeDetail(-3), /单集标识无效/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => fetchCloudEpisodeDetail(10, { signal: controller.signal }), { name: 'AbortError' });
  invalidateCloudEpisodeDetail(10);
});

test('detail store enforces 3m RAM TTL, SWR revalidation, in-flight dedup across invalidation, and derived memoization', async () => {
  assert.equal(DETAIL_CACHE_TTL_MS, 180_000);
  let clock = 1_000;
  let scope = 'cloud:https://lintin.top:user-1';
  let fetches = 0;
  let pendingResolve: ((detail: CloudEpisodeDetail) => void) | null = null;

  const store = createCloudEpisodeDetailStore({
    now: () => clock,
    readScope: () => scope,
    fetchDetail: id => {
      fetches += 1;
      const version = fetches;
      if (pendingResolve) {
        return new Promise<CloudEpisodeDetail>(resolve => {
          const prev = pendingResolve;
          pendingResolve = detail => {
            prev?.(detail);
            resolve(detail);
          };
        });
      }
      return Promise.resolve({
        episode: { id, title: `Ep v${version}`, language: 'zh', published_at: '2026-11-16T00:00:00Z' },
        quality: { has_corrected: true, workspace_ready: true, corrected_sha256: 'a'.repeat(64) },
        sentences: [
          { start_seconds: 0, end_seconds: 4, text: `First sentence v${version}`, speaker: 'Host' },
          { start_seconds: 4, end_seconds: 9, text: `Second sentence v${version}`, speaker: 'Guest' },
        ],
        ai: {
          knowledge: {
            run_id: `run-${version}`,
            provider: 'cloud',
            model: 'gpt-test',
            output: { summary: `Summary v${version}`, outline: [], takeaways: [], keywords: [], highlights: [], qa: [] },
          },
        },
      });
    },
  });

  const first = await store.fetch(42);
  const second = await store.fetch(42);
  assert.equal(fetches, 1);
  assert.equal(first, second);

  let derivedComputes = 0;
  const d1 = getOrComputeEpisodeDerived(first, 'custom', () => ++derivedComputes);
  const d2 = getOrComputeEpisodeDerived(first, 'custom', () => ++derivedComputes);
  assert.equal(d1, 1);
  assert.equal(d2, 1);
  assert.equal(derivedComputes, 1);

  const asr1 = readCachedTranscriptSnapshot(first, 42);
  const asr2 = readCachedTranscriptSnapshot(first, 42);
  assert.equal(asr1, asr2);
  assert.equal(asr1.segments.length, 2);

  const know1 = readCachedKnowledgeSnapshot(first, 42);
  const know2 = readCachedKnowledgeSnapshot(first, 42);
  assert.equal(know1, know2);
  assert.equal(know1.bundleID, 'run-1');

  // Within 3m (180s) TTL: still fresh in RAM, 0 background calls.
  clock += 150_000;
  assert.equal(await store.fetch(42), first);
  assert.equal(fetches, 1);

  // Past 3m TTL: returns cached immediately (0ms) and revalidates in background.
  clock += 40_000;
  const swrImmediate = await store.fetch(42);
  assert.equal(swrImmediate, first);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetches, 2);
  const refreshed = await store.fetch(42);
  assert.equal(refreshed.episode.title, 'Ep v2');
  assert.notEqual(readCachedTranscriptSnapshot(refreshed, 42), asr1);

  // In-place patchState preserves derived memoization without evicting episode cache (e.g. auto mark-read on visit).
  const refreshedAsr = readCachedTranscriptSnapshot(refreshed, 42);
  store.patchState(42, { is_read: true, starred: true });
  const patched = await store.fetch(42);
  assert.equal(fetches, 2);
  assert.equal(patched.state?.is_read, true);
  assert.equal(patched.state?.starred, true);
  assert.equal(readCachedTranscriptSnapshot(patched, 42), refreshedAsr);

  // Concurrent reads across invalidate() share a single in-flight request.
  let releaseInFlight!: (detail: CloudEpisodeDetail) => void;
  const gate = new Promise<CloudEpisodeDetail>(resolve => { releaseInFlight = resolve; });
  const dedupStore = createCloudEpisodeDetailStore({
    now: () => clock,
    readScope: () => scope,
    fetchDetail: () => {
      fetches += 1;
      return gate;
    },
  });
  const beforeFetches = fetches;
  const p1 = dedupStore.fetch(99);
  dedupStore.invalidate(99);
  const p2 = dedupStore.fetch(99);
  assert.equal(fetches - beforeFetches, 1);
  releaseInFlight({ episode: { id: 99, title: 'Shared' } });
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1, r2);

  // Scope isolation: switching scope never serves previous scope's cached detail.
  scope = 'cloud:https://lintin.top:user-2';
  const scoped = await store.fetch(42);
  assert.notEqual(scoped, patched);
});

test('detail store persists last 15 episodes across cold app restart with compact sentence roundtrip', async () => {
  const backing = new Map<string, string>();
  const mockStorage: StorageLike = {
    get length() { return backing.size; },
    key: index => Array.from(backing.keys())[index] ?? null,
    getItem: key => backing.get(key) ?? null,
    setItem: (key, value) => { backing.set(key, value); },
    removeItem: key => { backing.delete(key); },
  };
  let clock = 10_000;
  const scope = 'cloud:https://lintin.top:user-42';
  const persistent = createPersistentCacheDriver({
    storage: () => mockStorage,
    now: () => clock,
  });

  let networkCalls = 0;
  const makeDetail = (id: number, version: number): CloudEpisodeDetail => ({
    episode: {
      id,
      podcast_id: 136,
      title: `Episode ${id} v${version}`,
      description: 'Plain text stripped description',
      description_html: `<p>Rich shownotes ${id}</p><ul><li>Point A</li><li>Point B</li></ul>`,
      published_at: '2026-11-16T00:00:00Z',
    },
    transcript_markdown: '# Duplicate markdown that should be stripped in localStorage',
    sections: [{ title: 'Sec', paragraphs: ['Duplicate section'] }],
    segments: [{ start_seconds: 0, end_seconds: 5, text: 'Duplicate segment' }],
    sentences: [
      { id: 1, start_seconds: 0, end_seconds: 5.2, text: `Hello ${id} v${version}`, speaker: 'Host' },
      { id: 2, start_seconds: 5.2, end_seconds: 11.4, text: 'Second line', speaker: null },
    ],
    quality: { has_corrected: true, workspace_ready: true, corrected_sha256: 'b'.repeat(64) },
    ai: {
      knowledge: {
        run_id: `k-${id}-${version}`,
        display_output: { summary: `Display summary ${id} v${version}`, takeaways: ['T1'], outline: [] },
        output: { summary: 'Duplicate raw output' },
      },
    },
  });

  // Launch 1: open 16 episodes (1..16); LRU cap 15 evicts episode 1 from persistent storage.
  const launch1Store = createCloudEpisodeDetailStore({
    now: () => clock,
    readScope: () => scope,
    persistent,
    maxPersistedEntries: 15,
    fetchDetail: async id => {
      networkCalls += 1;
      return makeDetail(id, 1);
    },
  });

  for (let id = 1; id <= 16; id += 1) {
    clock += 100;
    await launch1Store.fetch(id);
  }
  assert.equal(networkCalls, 16);

  // Launch 2 (cold restart: brand-new RAM store, slow network):
  let releaseRevalidation: (() => void) | null = null;
  const launch2Store = createCloudEpisodeDetailStore({
    now: () => clock,
    readScope: () => scope,
    persistent,
    maxPersistedEntries: 15,
    fetchDetail: id => new Promise<CloudEpisodeDetail>(resolve => {
      networkCalls += 1;
      releaseRevalidation = () => resolve(makeDetail(id, 2));
    }),
  });

  // Episode 16 is in the 15-entry persistent LRU -> peek & fetch return synchronously/0ms before network resolves!
  const peeked16 = launch2Store.peek(16);
  assert.ok(peeked16);
  assert.equal(peeked16.episode.description_html, '<p>Rich shownotes 16</p><ul><li>Point A</li><li>Point B</li></ul>');
  assert.equal('transcript_markdown' in peeked16, false);

  const coldHit16 = await launch2Store.fetch(16);
  assert.equal(coldHit16.episode.title, 'Episode 16 v1');
  const asrSnapshot = readCachedTranscriptSnapshot(coldHit16, 16);
  assert.equal(asrSnapshot.segments.length, 2);
  assert.equal(asrSnapshot.segments[0].text, 'Hello 16 v1');
  assert.equal(asrSnapshot.segments[0].speaker, 'Host');
  const knowledgeSnapshot = readCachedKnowledgeSnapshot(coldHit16, 16);
  assert.ok(knowledgeSnapshot.content?.json.includes('Display summary 16 v1'));

  // Background SWR revalidation started in single-flight; once it finishes, v2 becomes active in RAM.
  assert.equal(networkCalls, 17);
  releaseRevalidation!();
  await new Promise(resolve => setImmediate(resolve));
  const updated16 = await launch2Store.fetch(16);
  assert.equal(updated16.episode.title, 'Episode 16 v2');

  // Episode 1 was evicted by 15-entry LRU -> peek returns null.
  assert.equal(launch2Store.peek(1), null);
});
