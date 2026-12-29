import assert from 'node:assert/strict';
import test from 'node:test';
import { optimizeArtworkFieldsInPayload, optimizeMobileArtworkUrl } from '../src/cloud/cloud-artwork-url.ts';
import {
  createCloudEpisodeDetailStore,
  MAX_PERSISTED_EPISODE_DETAILS,
  MAX_RAM_EPISODE_DETAILS,
  type CloudEpisodeDetail,
} from '../src/cloud/cloud-episode-detail.ts';
import { mapCloudEpisodeBridgeRow } from '../src/cloud/cloud-library-mappers.ts';
import {
  createPersistentCacheDriver,
  syncCloudPersistentScope,
  type StorageLike,
} from '../src/cloud/cloud-persistent-cache.ts';
import {
  asrSnapshotCacheSize,
  clearAllEpisodeRamCaches,
  episodeClipsCacheSize,
  knowledgeCacheSize,
  MAX_ASR_SNAPSHOT_ENTRIES,
  MAX_EPISODE_CLIPS_CACHE,
  MAX_KNOWLEDGE_ENTRIES,
  MAX_TRANSCRIPT_DOC_ENTRIES,
  readCachedSentences,
  transcriptDocCacheSize,
  writeASRSnapshot,
  writeCachedEpisodeClips,
  writeCachedKnowledge,
  writeCachedSentences,
} from '../src/episodes/episode-ram-caches.ts';
import type { CatalogEpisode } from '../src/library/catalog.ts';
import {
  createActivePlayerPersistenceScheduler,
  createActivePlayerSnapshotStore,
  POSITION_PERSIST_INTERVAL_MS,
} from '../src/player/active-player-snapshot.ts';
import {
  createMobilePlayerClockStore,
  hasStructuralPlayerStateChanged,
  readMobileEpisodeSecond,
} from '../src/player/mobile-player-clock.ts';
import { idlePlayer, type NativePlayerState } from '../src/player/player-contract.ts';
import { createSurfaceLayoutLoop } from '../src/player/video-surface-loop.ts';
import {
  processingPollDelayMs,
  startVisibilityAwarePoll,
} from '../../../web/app/dashboard/episodes/[id]/episode-processing-poll.ts';

function createInstrumentedStorage() {
  const backing = new Map<string, string>();
  let setCalls = 0;
  let getCalls = 0;
  let removeCalls = 0;

  const storage: StorageLike = {
    get length() {
      return backing.size;
    },
    key: index => Array.from(backing.keys())[index] ?? null,
    getItem(key) {
      getCalls += 1;
      return backing.get(key) ?? null;
    },
    setItem(key, value) {
      setCalls += 1;
      backing.set(key, value);
    },
    removeItem(key) {
      removeCalls += 1;
      backing.delete(key);
    },
  };

  return {
    storage,
    backing,
    counts: () => ({ setCalls, getCalls, removeCalls }),
    resetCounts() {
      setCalls = 0;
      getCalls = 0;
      removeCalls = 0;
    },
  };
}

const sampleEpisode = (id: number): CatalogEpisode => ({
  id,
  podcastID: 88,
  title: `Episode ${id}`,
  podcastTitle: '疯投圈',
  artworkUrl: 'https://cdn.example/ep.jpg',
  podcastArtworkUrl: 'https://cdn.example/pod.jpg',
  durationSeconds: 3600,
  positionSeconds: 120,
  remoteAudioUrl: `https://cdn.example/ep-${id}.mp3`,
  hasLocalAudio: false,
  audioOrigin: 'rss',
});

test('hotkeys read the latest whole second and never reuse a different episode position', () => {
  const clock = createMobilePlayerClockStore();
  const read = () => readMobileEpisodeSecond(clock, 7);
  assert.equal(read(), 0);
  clock.update({ ...idlePlayer, episodeID: 7, position: 42.75 });
  assert.equal(read(), 42);
  clock.update({ ...idlePlayer, episodeID: 7, position: 0 });
  assert.equal(read(), 0);
  clock.update({ ...idlePlayer, episodeID: 8, position: 57.25 });
  assert.equal(read(), 0);
});

test('1. active-player-snapshot throttles steady 4Hz position ticks (0 localStorage writes in 10s) and flushes immediately on pause, episode switch, and visibility hidden', () => {
  assert.equal(POSITION_PERSIST_INTERVAL_MS >= 15_000, true);
  const mem = createInstrumentedStorage();
  let clock = 1_000;
  const persistent = createPersistentCacheDriver({
    storage: () => mem.storage,
    now: () => clock,
  });
  const store = createActivePlayerSnapshotStore({ persistent, now: () => clock });
  const scheduler = createActivePlayerPersistenceScheduler({
    persist: (scope, ep, opts) => store.persistEpisode(scope, ep, opts),
    now: () => clock,
    intervalMs: POSITION_PERSIST_INTERVAL_MS,
  });

  const scope = 'cloud:https://lintin.top:user-42';
  const ep1 = sampleEpisode(12209);

  // Initial play start persists active session + episode history immediately.
  scheduler.record({
    scope,
    episode: ep1,
    status: 'playing',
    positionSeconds: 120,
    durationSeconds: 3600,
  });
  assert.equal(store.readActiveSession(scope)?.positionSeconds, 120);

  // Simulate 10 seconds of 4Hz playback (40 ticks at 250ms intervals): MUST perform 0 localStorage operations!
  mem.resetCounts();
  for (let tick = 1; tick <= 40; tick += 1) {
    clock += 250;
    scheduler.record({
      scope,
      episode: ep1,
      status: 'playing',
      positionSeconds: 120 + tick * 0.25,
      durationSeconds: 3600,
    });
  }
  assert.deepEqual(mem.counts(), { setCalls: 0, getCalls: 0, removeCalls: 0 });
  // In-memory session stays up-to-the-tick (130.0s) with 0 IPC cost!
  assert.equal(store.readActiveSession(scope)?.positionSeconds, 130);

  // Reaching >= 25s interval writes positionOnly once (only active-session + index, skipping episode-history rewrite and 0 removeItem).
  clock += 16_000;
  scheduler.record({
    scope,
    episode: ep1,
    status: 'playing',
    positionSeconds: 146,
    durationSeconds: 3600,
  });
  assert.equal(mem.counts().setCalls, 2);
  assert.equal(mem.counts().removeCalls, 0);

  // Rapid tick + immediate pause flushes to disk immediately even within 1s of last write.
  mem.resetCounts();
  clock += 500;
  scheduler.record({
    scope,
    episode: ep1,
    status: 'playing',
    positionSeconds: 146.5,
    durationSeconds: 3600,
  });
  assert.equal(mem.counts().setCalls, 0);

  clock += 250;
  scheduler.record({
    scope,
    episode: ep1,
    status: 'paused',
    positionSeconds: 146.75,
    durationSeconds: 3600,
  });
  assert.equal(mem.counts().setCalls, 2);

  // Cold-reload store reads exact paused position (146.75s) from localStorage.
  const coldStore = createActivePlayerSnapshotStore({ persistent, now: () => clock });
  assert.equal(coldStore.readActiveSession(scope)?.positionSeconds, 146.75);

  // Visibility hidden / pagehide flushes pending mid-throttle position immediately.
  mem.resetCounts();
  clock += 1_000;
  scheduler.record({
    scope,
    episode: ep1,
    status: 'playing',
    positionSeconds: 148.0,
    durationSeconds: 3600,
  });
  assert.equal(mem.counts().setCalls, 0);
  scheduler.flush();
  assert.equal(mem.counts().setCalls, 2);
  assert.equal(
    createActivePlayerSnapshotStore({ persistent, now: () => clock }).readActiveSession(scope)?.positionSeconds,
    148.0,
  );

  // Switching episodeID writes immediately even 100ms later.
  mem.resetCounts();
  clock += 100;
  const ep2 = sampleEpisode(12216);
  scheduler.record({
    scope,
    episode: ep2,
    status: 'playing',
    positionSeconds: 12.5,
    durationSeconds: 1800,
  });
  assert.equal(mem.counts().setCalls > 0, true);
  assert.equal(store.readActiveSession(scope)?.episode.id, 12216);
});

test('2. structural playback state isolation causes 0 context updates across 40 steady 4Hz position ticks while updating live clock', () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const basePlaying: NativePlayerState = {
    ...idlePlayer,
    sessionId,
    sequence: 1,
    episodeID: 12209,
    title: '152 韩国考察回顾',
    status: 'playing',
    position: 10.0,
    duration: 3600,
    hasNext: true,
  };

  assert.equal(hasStructuralPlayerStateChanged(idlePlayer, basePlaying), true);

  const clock = createMobilePlayerClockStore(idlePlayer);
  let structuralRenders = 0;
  let livePlayerRenders = 0;
  let state = idlePlayer;

  const applyNativeTick = (incoming: NativePlayerState) => {
    clock.update(incoming);
    if (hasStructuralPlayerStateChanged(state, incoming)) {
      state = incoming;
      structuralRenders += 1;
    }
  };

  const unsubClock = clock.subscribe(() => {
    livePlayerRenders += 1;
  });

  // Initial transition idle -> playing triggers 1 structural render + 1 clock update.
  applyNativeTick(basePlaying);
  assert.equal(structuralRenders, 1);
  assert.equal(livePlayerRenders, 1);

  // Reset counters and run 40 ticks @ 4Hz (10 seconds of steady playback):
  structuralRenders = 0;
  livePlayerRenders = 0;
  for (let tick = 1; tick <= 40; tick += 1) {
    applyNativeTick({
      ...basePlaying,
      sequence: 1 + tick,
      position: 10.0 + tick * 0.25,
    });
  }

  // Route screens & MobilePlaybackContext experience ZERO structural updates; NativePlayerSurface receives all 40 clock ticks.
  assert.equal(structuralRenders, 0);
  assert.equal(livePlayerRenders, 40);
  assert.equal(clock.getPosition(), 20.0);

  // ClipReview position-only ticks ALSO produce 0 structural updates while updating clipPosition!
  const clipID = 'a'.repeat(32);
  const clipPlaying: NativePlayerState = {
    ...basePlaying,
    sequence: 50,
    status: 'paused',
    clipReview: {
      clipIDs: [clipID],
      index: 0,
      autoplayNext: true,
      clipID,
      status: 'playing',
      position: 1.0,
      duration: 30,
      error: null,
    },
  };
  applyNativeTick(clipPlaying);
  assert.equal(structuralRenders, 1);

  structuralRenders = 0;
  for (let tick = 1; tick <= 20; tick += 1) {
    applyNativeTick({
      ...clipPlaying,
      sequence: 50 + tick,
      clipReview: {
        ...clipPlaying.clipReview!,
        position: 1.0 + tick * 0.25,
      },
    });
  }
  assert.equal(structuralRenders, 0);
  assert.equal(clock.getClipPosition(), 6.0);

  // Pausing immediately triggers 1 structural update.
  applyNativeTick({
    ...basePlaying,
    sequence: 80,
    status: 'paused',
    position: 20.25,
  });
  assert.equal(structuralRenders, 1);
  unsubClock();
});

test('3. heavy transcript & episode detail RAM caches enforce strict LRU bounds (<= 4 details, <= 3 docs) while preserving 15-episode persistent SWR', async () => {
  assert.equal(MAX_RAM_EPISODE_DETAILS, 4);
  assert.equal(MAX_TRANSCRIPT_DOC_ENTRIES, 3);
  assert.equal(MAX_ASR_SNAPSHOT_ENTRIES, 4);
  assert.equal(MAX_KNOWLEDGE_ENTRIES, 4);
  assert.equal(MAX_EPISODE_CLIPS_CACHE, 5);
  assert.equal(MAX_PERSISTED_EPISODE_DETAILS, 15);

  const mem = createInstrumentedStorage();
  let now = 5_000;
  const scope = 'cloud:https://lintin.top:user-1';
  const persistent = createPersistentCacheDriver({
    storage: () => mem.storage,
    now: () => now,
  });

  let networkCalls = 0;
  const store = createCloudEpisodeDetailStore({
    now: () => now,
    readScope: () => scope,
    persistent,
    fetchDetail: async id => {
      networkCalls += 1;
      return {
        episode: { id, title: `Heavy Episode ${id}`, published_at: '2026-11-18T00:00:00Z' },
        sentences: Array.from({ length: 200 }, (_, idx) => ({
          id: idx + 1,
          start_seconds: idx * 3,
          end_seconds: idx * 3 + 2.8,
          text: `Sentence ${idx} of episode ${id}`,
          speaker: 'Speaker A',
        })),
      } satisfies CloudEpisodeDetail;
    },
  });

  // Open 10 heavy episodes sequentially: RAM cache must never exceed 4 entries!
  for (let id = 1; id <= 10; id += 1) {
    now += 100;
    await store.fetch(id);
    assert.equal(store.ramSize() <= 4, true);
  }
  assert.equal(store.ramSize(), 4);
  assert.equal(networkCalls, 10);

  // Re-opening evicted episode #1 rehydrates from persistent localStorage SWR immediately without blocking!
  const rehydrated1 = store.peek(1);
  assert.ok(rehydrated1);
  assert.equal(rehydrated1.episode.title, 'Heavy Episode 1');
  assert.equal(store.ramSize(), 4);

  // Transcript sentence, ASR snapshot, Knowledge, and Episode Clips RAM caches enforce strict LRU caps and wipe on scope clear.
  clearAllEpisodeRamCaches();
  for (let i = 1; i <= 8; i += 1) {
    writeCachedSentences(`scope:ep-${i}`, [{ id: 1, start_seconds: 0, end_seconds: 2, text: `Doc ${i}` }]);
    writeASRSnapshot('scope', i, { episode: null, state: null, access: null, savedHighlights: [] });
    writeCachedKnowledge('scope', i, {
      episodeID: i,
      generation: 1,
      bundleID: `b-${i}`,
      sourceAvailable: true,
      sourceKind: 'transcript_corrected_ai',
      status: 'COMPLETED',
    }, null);
    writeCachedEpisodeClips('scope', i, []);
    assert.equal(transcriptDocCacheSize() <= 3, true);
    assert.equal(asrSnapshotCacheSize() <= 4, true);
    assert.equal(knowledgeCacheSize() <= 4, true);
    assert.equal(episodeClipsCacheSize() <= 5, true);
  }
  assert.equal(transcriptDocCacheSize(), 3);
  assert.equal(asrSnapshotCacheSize(), 4);
  assert.equal(knowledgeCacheSize(), 4);
  assert.equal(episodeClipsCacheSize(), 5);
  assert.equal(readCachedSentences('scope:ep-1'), null);
  assert.equal(readCachedSentences('scope:ep-8')?.[0]?.text, 'Doc 8');

  syncCloudPersistentScope(null);
  assert.equal(transcriptDocCacheSize(), 0);
  assert.equal(asrSnapshotCacheSize(), 0);
  assert.equal(knowledgeCacheSize(), 0);
  assert.equal(episodeClipsCacheSize(), 0);
});

test('4. optimizeMobileArtworkUrl downscales 3000x3000 & 100000x100000 Apple mzstatic covers to 600x600bb without touching signed or BBC URLs', () => {
  assert.equal(
    optimizeMobileArtworkUrl('https://is1-ssl.mzstatic.com/image/thumb/Podcasts116/v4/aa/bb/cc/cover/3000x3000bb.jpg'),
    'https://is1-ssl.mzstatic.com/image/thumb/Podcasts116/v4/aa/bb/cc/cover/600x600bb.jpg',
  );
  assert.equal(
    optimizeMobileArtworkUrl('https://is4-ssl.mzstatic.com/image/thumb/Podcasts221/v4/11/22/33/art/100000x100000-999.jpg'),
    'https://is4-ssl.mzstatic.com/image/thumb/Podcasts221/v4/11/22/33/art/600x600bb.jpg',
  );
  assert.equal(
    optimizeMobileArtworkUrl('https://is2-ssl.mzstatic.com/image/thumb/Podcasts126/v4/dd/ee/ff/art/1400x1400bb.png'),
    'https://is2-ssl.mzstatic.com/image/thumb/Podcasts126/v4/dd/ee/ff/art/600x600bb.png',
  );

  // Already <= 600, signed URLs, BBC URLs, and Xiaoyuzhou URLs stay untouched:
  const smallApple = 'https://is1-ssl.mzstatic.com/image/thumb/Podcasts116/v4/aa/bb/cc/600x600bb.jpg';
  const signedApple = 'https://is1-ssl.mzstatic.com/image/thumb/Podcasts116/v4/aa/bb/cc/3000x3000bb.jpg?token=sig123';
  const bbcHttp = 'http://ichef.bbci.co.uk/images/ic/3000x3000/p0hxqkd0.jpg';
  const xyz = 'https://image.xyzcdn.net/Fabc123.jpg';
  assert.equal(optimizeMobileArtworkUrl(smallApple), smallApple);
  assert.equal(optimizeMobileArtworkUrl(signedApple), signedApple);
  assert.equal(optimizeMobileArtworkUrl(bbcHttp), bbcHttp);
  assert.equal(optimizeMobileArtworkUrl(xyz), xyz);

  // Mapper & discovery payload integration:
  const mappedRow = mapCloudEpisodeBridgeRow({
    id: 501,
    podcast_id: 12,
    title: 'Ep',
    podcast_title: 'Pod',
    episode_image_url: 'https://is1-ssl.mzstatic.com/image/thumb/Podcasts116/v4/aa/bb/cc/3000x3000bb.jpg',
    podcast_image_url: 'https://is1-ssl.mzstatic.com/image/thumb/Podcasts116/v4/dd/ee/ff/100000x100000-999.jpg',
  });
  assert.equal(mappedRow.artworkUrl, 'https://is1-ssl.mzstatic.com/image/thumb/Podcasts116/v4/aa/bb/cc/600x600bb.jpg');
  assert.equal(mappedRow.podcastArtworkUrl, 'https://is1-ssl.mzstatic.com/image/thumb/Podcasts116/v4/dd/ee/ff/600x600bb.jpg');

  const discoveryOptimized = optimizeArtworkFieldsInPayload({
    popular_episodes: [
      { id: 1, podcast_image_url: 'https://is3-ssl.mzstatic.com/image/thumb/Podcasts116/v4/x/y/z/3000x3000bb.jpg' },
    ],
  });
  assert.equal(
    discoveryOptimized.popular_episodes[0].podcast_image_url,
    'https://is3-ssl.mzstatic.com/image/thumb/Podcasts116/v4/x/y/z/600x600bb.jpg',
  );
});

test('5. processing poll & YouTube surface loop pause completely when document is hidden and resume immediately when visible', async () => {
  assert.equal(processingPollDelayMs(0), 1500);
  assert.equal(processingPollDelayMs(45_000), 3000);
  assert.equal(processingPollDelayMs(120_000), 5000);

  let visibilityState: DocumentVisibilityState = 'visible';
  const listeners = new Set<() => void>();
  const fakeDoc = {
    get visibilityState() {
      return visibilityState;
    },
    addEventListener(_type: 'visibilitychange', cb: () => void) {
      listeners.add(cb);
    },
    removeEventListener(_type: 'visibilitychange', cb: () => void) {
      listeners.delete(cb);
    },
  };

  let clock = 0;
  let nextTimerId = 1;
  const timers = new Map<number, { delay: number; fn: () => void }>();
  let polls = 0;
  let keepRunning = true;

  const stop = startVisibilityAwarePoll({
    doc: fakeDoc,
    now: () => clock,
    aborted: () => false,
    setTimer: ((fn: () => void, delay?: number) => {
      const id = nextTimerId++;
      timers.set(id, { delay: Number(delay ?? 0), fn });
      return id as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout,
    clearTimer: (id => {
      timers.delete(id as unknown as number);
    }) as typeof clearTimeout,
    step: async () => {
      polls += 1;
      return keepRunning;
    },
  });

  await Promise.resolve();
  assert.equal(polls, 1);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].delay, 1500);

  // Lock screen (visibilityState -> hidden): scheduled timer is cleared immediately, 0 polls while hidden!
  visibilityState = 'hidden';
  listeners.forEach(cb => cb());
  assert.equal(timers.size, 0);
  clock += 60_000;
  await Promise.resolve();
  assert.equal(polls, 1);

  // Unlock screen (visibilityState -> visible): resumes immediately and schedules 3000ms backoff!
  visibilityState = 'visible';
  listeners.forEach(cb => cb());
  await Promise.resolve();
  assert.equal(polls, 2);
  assert.equal([...timers.values()][0].delay, 3000);

  keepRunning = false;
  const pendingFn = [...timers.values()][0].fn;
  timers.clear();
  pendingFn();
  await Promise.resolve();
  assert.equal(polls, 3);
  assert.equal(timers.size, 0);
  stop();

  // YouTube layout loop pause() clears idle 500ms timer while hidden and wake() resumes cleanly:
  let loopFrames = 0;
  let loopTimers = 0;
  const loop = createSurfaceLayoutLoop({
    tick: () => false,
    requestFrame: () => ++loopFrames,
    cancelFrame: () => {},
    setTimer: () => ++loopTimers,
    clearTimer: () => { loopTimers -= 1; },
    now: () => 10_000,
  });
  loop.start();
  assert.equal(loopFrames > 0 || loopTimers > 0, true);
  loop.pause();
  loopTimers = 0;
  loopFrames = 0;
  loop.wake();
  assert.equal(loopFrames, 1);
  loop.stop();
});
