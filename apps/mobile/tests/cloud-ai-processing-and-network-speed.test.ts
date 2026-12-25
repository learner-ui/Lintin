import assert from 'node:assert/strict';
import test from 'node:test';
import { createLibraryAskClient } from '../src/ask/library-ask-client.ts';
import { createClipClient } from '../src/clips/clip-client.ts';
import {
  activeCloudOrigin,
  setActiveCloudScope,
} from '../src/cloud/cloud-client.ts';
import {
  createCloudEpisodeDetailStore,
  type CloudEpisodeDetail,
} from '../src/cloud/cloud-episode-detail.ts';
import {
  createCloudSwrStore,
  createPersistentCacheDriver,
  type StorageLike,
} from '../src/cloud/cloud-persistent-cache.ts';
import {
  createCloudProviderConfigRuntime,
  isProviderConfigStaleError,
  type CloudAIProvider,
  type CloudASRProfile,
} from '../src/cloud/cloud-provider-config.ts';
import { createDiscoveryClient } from '../src/discovery/discovery-client.ts';
import {
  createCloudEpisodeProcessingStore,
  isNonTransientJobRouteError,
  jobFromSubmitResponse,
  mobileProcessingPollDelayMs,
  startMobileVisibilityAwarePoll,
} from '../src/episodes/cloud-episode-processing-store.ts';
import { presentCatalogRefreshError } from '../src/podcasts/podcast-refresh-errors.ts';
import {
  clearAllEpisodeRamCaches,
  evictEpisodeRamCaches,
  readASRSnapshot,
  readCachedEpisodeClips,
  readCachedKnowledge,
  readCachedSentences,
  writeASRSnapshot,
  writeCachedEpisodeClips,
  writeCachedKnowledge,
  writeCachedSentences,
} from '../src/episodes/episode-ram-caches.ts';
import { createKnowledgeClient } from '../src/knowledge/knowledge-client.ts';
import { createTranslationClient } from '../src/knowledge/translation-client.ts';
import { createCloudLibraryRuntime } from '../src/library/cloud-library-cache.ts';
import { createSavedListsClient } from '../src/lists/saved-lists-client.ts';
import { createMobileRouteIntentController } from '../src/navigation/mobile-route-intent-controller.ts';
import { createSearchClient } from '../src/search/search-client.ts';

const text = (zh: string, _en: string) => zh;

function createMockStorage(): { storage: StorageLike; backing: Map<string, string> } {
  const backing = new Map<string, string>();
  return {
    backing,
    storage: {
      get length() {
        return backing.size;
      },
      key: idx => Array.from(backing.keys())[idx] ?? null,
      getItem: key => backing.get(key) ?? null,
      setItem: (key, val) => { backing.set(key, val); },
      removeItem: key => { backing.delete(key); },
    },
  };
}

test('1. cloud-provider-config pre-warms once, serves 0ms hits across AI entry points, strips sensitive URLs in storage, seeds from episode detail, and isolates accounts', async () => {
  const { storage, backing } = createMockStorage();
  let clock = 10_000;
  let scope: string | null = 'cloud:https://lintin.top:user-10';
  const persistent = createPersistentCacheDriver({
    storage: () => storage,
    now: () => clock,
  });

  let asrFetches = 0;
  let aiFetches = 0;
  const sampleASR: CloudASRProfile[] = [{
    id: 2,
    provider_type: 'elevenlabs',
    display_name: 'ElevenLabs Scribe v2',
    base_url: 'https://internal-asr.example',
    enabled: true,
    adapter_status: 'available',
    selected_model: 'scribe_v2',
    active_for_tasks: ['episode_processing'],
    ready_credential_count: 3,
    credentials: [{ id: 1, label: 'k1' }],
  }];
  const sampleAI: CloudAIProvider[] = [{
    id: 5,
    provider_name: 'Gemini Cloud',
    base_url: 'https://internal-llm.example',
    enabled: true,
    is_active: true,
    has_api_key: true,
    model: 'gemini-2.5-pro',
  }];

  const runtime = createCloudProviderConfigRuntime({
    readScope: () => scope,
    readOrigin: () => 'https://lintin.top',
    isNative: () => true,
    persistent,
    now: () => clock,
    fetchASRProfiles: async () => {
      asrFetches += 1;
      return sampleASR;
    },
    fetchAIProviders: async () => {
      aiFetches += 1;
      return sampleAI;
    },
  });

  // Warm on login: triggers 1 ASR + 1 AI fetch in background.
  runtime.warm();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(asrFetches, 1);
  assert.equal(aiFetches, 1);

  // Subsequent resolveProcessingProviders & readKnowledgeModels (Episode AI, Chat, Ask, Translate, Clip) hit RAM in 0ms with 0 extra network calls!
  const resolved = await runtime.resolveProcessingProviders({ transcriptReady: false });
  assert.equal(resolved.asrProfile?.id, 2);
  assert.equal(resolved.aiProvider?.id, 5);
  const models = await runtime.readKnowledgeModels();
  assert.equal(models.length, 1);
  assert.equal(models[0].capabilityID, '5');
  assert.equal(models[0].destination, 'https://lintin.top');
  assert.equal(asrFetches, 1);
  assert.equal(aiFetches, 1);

  // Verify persisted storage never writes base_url or credentials arrays:
  const persistedRaw = Array.from(backing.values()).join('\n');
  assert.doesNotMatch(persistedRaw, /internal-asr\.example/);
  assert.doesNotMatch(persistedRaw, /internal-llm\.example/);

  // Cold restart: brand-new runtime instance hits localStorage SWR in 0ms before network resolves!
  let coldNetworkBlocked = true;
  const coldRuntime = createCloudProviderConfigRuntime({
    readScope: () => scope,
    readOrigin: () => 'https://lintin.top',
    isNative: () => true,
    persistent,
    now: () => clock + 1_000,
    fetchASRProfiles: () => new Promise(resolve => {
      asrFetches += 1;
      if (!coldNetworkBlocked) resolve(sampleASR);
    }),
    fetchAIProviders: () => new Promise(resolve => {
      aiFetches += 1;
      if (!coldNetworkBlocked) resolve(sampleAI);
    }),
  });
  const instantCold = await coldRuntime.resolveProcessingProviders({ transcriptReady: false });
  assert.equal(instantCold.asrProfile?.id, 2);
  assert.equal(instantCold.aiProvider?.id, 5);
  coldNetworkBlocked = false;

  // Detail seeding populates empty AI cache without calling /api/ai/providers:
  let detailSeededFetches = 0;
  const seededRuntime = createCloudProviderConfigRuntime({
    readScope: () => 'cloud:https://lintin.top:user-77',
    readOrigin: () => 'https://lintin.top',
    isNative: () => true,
    fetchASRProfiles: async () => sampleASR,
    fetchAIProviders: async () => {
      detailSeededFetches += 1;
      return sampleAI;
    },
  });
  seededRuntime.seedAIFromDetail({
    ai: {
      settings: {
        providers: [{ id: 9, provider_name: 'Seeded LLM', enabled: true, is_active: true, has_api_key: true, model: 'gpt-4.1' }],
      },
    },
  });
  const seededModels = await seededRuntime.readKnowledgeModels();
  assert.equal(seededModels[0]?.capabilityID, '9');
  assert.equal(detailSeededFetches, 0);

  // Sign-out wipes persistent cache & activeCloudOrigin resets cleanly:
  setActiveCloudScope('uuid-1', { id: 10, email: 'a@b.c', role: 'member', status: 'active' }, 'https://lintin.top/');
  assert.equal(activeCloudOrigin(), 'https://lintin.top');
  setActiveCloudScope('uuid-2', { id: 10, email: 'a@b.c', role: 'member', status: 'active' }, 'https://pod.example.org');
  assert.equal(activeCloudOrigin(), 'https://pod.example.org');
  setActiveCloudScope(null);
  assert.equal(activeCloudOrigin(), 'https://unconfigured.invalid');
  scope = null;
  persistent.syncScope(null);
  assert.equal(backing.size, 0);
});

test('2. episode processing store enters 0ms pending state, clears stale FAILED job, survives route unmount without aborting POST, fences late /processing null probes, and aborts on logout', async () => {
  let scope: string | null = 'cloud:https://lintin.top:user-1';
  let postCalls = 0;
  let postAborted = false;
  let releasePost!: (reply: { job_id: string; kind: string }) => void;
  let releaseInitialProbe!: (job: null) => void;
  let creditsEvents = 0;

  const store = createCloudEpisodeProcessingStore({
    readScope: () => scope,
    resolveProviders: async () => ({
      asrProfile: { id: 2, enabled: true, adapter_status: 'available', selected_model: 'scribe_v2', active_for_tasks: ['episode_processing'], ready_credential_count: 1 },
      aiProvider: { id: 5, enabled: true, is_active: true, has_api_key: true, model: 'gemini-2.5-pro' },
    }),
    fetchEpisodeProcessing: () => new Promise(resolve => {
      releaseInitialProbe = resolve;
    }),
    submitProcess: (_episodeID, _body, signal) => {
      postCalls += 1;
      signal?.addEventListener('abort', () => { postAborted = true; }, { once: true });
      return new Promise(resolve => {
        releasePost = resolve;
      });
    },
    makeConfirmationID: id => `confirm-fixed-${id}`,
    onCreditsUpdated: () => { creditsEvents += 1; },
  });

  // Start an initial /api/episodes/500/processing probe that lags behind user click:
  const probeController = new AbortController();
  const probePromise = store.probeInitialStatus(500, probeController.signal);

  // User taps "AI 处理" at t=0ms:
  const transitions: Array<{ starting: boolean; status: string | null }> = [];
  const unsubMount1 = store.subscribe(500, () => {
    const snap = store.getSnapshot(500);
    transitions.push({ starting: snap.starting, status: snap.job?.status ?? null });
  });

  const req1 = store.request(500, { transcriptReady: false, text });
  // Synchronous 0ms optimistic state BEFORE microtasks run:
  assert.equal(store.getSnapshot(500).starting, true);
  assert.equal(store.getSnapshot(500).job, null);

  // Duplicate rapid tap is ignored (single-flight):
  const req2 = store.request(500, { transcriptReady: false, text });
  assert.equal(req1, req2);

  await Promise.resolve();
  assert.equal(postCalls, 1);

  // Late initial /processing probe resolves with `null` while POST is in flight -> MUST NOT clobber starting=true!
  releaseInitialProbe(null);
  await probePromise;
  assert.equal(store.getSnapshot(500).starting, true);

  // Simulate user obeying "你可以离开此页" and navigating back (component unmounts while server is downloading audio):
  probeController.abort();
  unsubMount1();
  assert.equal(postAborted, false, 'Unmounting episode page MUST NOT cancel in-flight POST /process');

  // User navigates back into episode 500 while POST is still in flight -> 0ms instant `starting: true`!
  assert.equal(store.getSnapshot(500).starting, true);

  // Server finishes creating job and returns `{ job_id: 'job-500' }` while user is away or watching:
  releasePost({ job_id: 'job-500', kind: 'ASR_EPISODE_TRANSCRIPTION' });
  await req1;

  const afterPost = store.getSnapshot(500);
  assert.equal(afterPost.starting, false);
  assert.equal(afterPost.job?.job_id, 'job-500');
  assert.equal(afterPost.job?.status, 'PENDING');
  assert.equal(creditsEvents, 1);
  assert.equal(transitions[0]?.starting, true);

  // Now simulate a FAILED job followed by Retry: clicking Retry MUST clear stale FAILED job at 0ms!
  let failOnce = true;
  let holdRetryPost!: (reply: { job_id: string }) => void;
  const retryStore = createCloudEpisodeProcessingStore({
    readScope: () => scope,
    resolveProviders: async () => ({
      asrProfile: { id: 2, enabled: true, adapter_status: 'available', selected_model: 'scribe_v2', active_for_tasks: ['episode_processing'], ready_credential_count: 1 },
      aiProvider: { id: 5, enabled: true, is_active: true, has_api_key: true, model: 'gemini-2.5-pro' },
    }),
    submitProcess: async () => {
      if (failOnce) {
        failOnce = false;
        throw new Error('上游连接中断');
      }
      return await new Promise<{ job_id: string }>(resolve => { holdRetryPost = resolve; });
    },
  });

  await retryStore.request(601, { transcriptReady: false, text });
  assert.equal(retryStore.getSnapshot(601).job?.status, 'FAILED');

  // Tap Retry: at t=0ms synchronously, stale FAILED job is cleared to null while starting=true!
  const retryPromise = retryStore.request(601, { transcriptReady: false, text });
  assert.equal(retryStore.getSnapshot(601).starting, true);
  assert.equal(retryStore.getSnapshot(601).job, null, 'Stale FAILED job must be cleared on retry start');

  // Logout / account switch (`clear()`) DOES abort in-flight POST and wipes state cleanly:
  let logoutAborted = false;
  const logoutStore = createCloudEpisodeProcessingStore({
    readScope: () => scope,
    resolveProviders: async () => ({
      asrProfile: { id: 2, enabled: true, adapter_status: 'available', selected_model: 'scribe_v2', active_for_tasks: ['episode_processing'], ready_credential_count: 1 },
      aiProvider: { id: 5, enabled: true, is_active: true, has_api_key: true, model: 'gemini-2.5-pro' },
    }),
    submitProcess: (_id, _body, signal) => new Promise(() => {
      signal?.addEventListener('abort', () => { logoutAborted = true; }, { once: true });
    }),
  });
  void logoutStore.request(707, { transcriptReady: false, text });
  await Promise.resolve();
  scope = null;
  logoutStore.clear();
  assert.equal(logoutAborted, true);
  assert.equal(logoutStore.getSnapshot(707).starting, false);
  assert.equal(logoutStore.getSnapshot(707).job, null);

  holdRetryPost({ job_id: 'job-601-ok' });
  await retryPromise;
});

test('3. 409 stale provider self-healing retries once when admin rotates provider ID, but never retries quota, unlock, or concurrency conflicts', async () => {
  assert.equal(isProviderConfigStaleError(new Error('AI provider must match the current Developer profile')), true);
  assert.equal(isProviderConfigStaleError(new Error('ASR profile is not assigned to episode processing in Developer settings')), true);
  assert.equal(isProviderConfigStaleError(new Error('这期节目已有人处理完成，解锁需要 2 积分。')), false);
  assert.equal(isProviderConfigStaleError(new Error('积分不足，请先签到或查看额度。')), false);
  assert.equal(isProviderConfigStaleError(new Error('当前最多可同时发起 3 个单集处理任务')), false);

  const submittedProviderIDs: number[] = [];
  const store = createCloudEpisodeProcessingStore({
    readScope: () => 'cloud:https://lintin.top:user-1',
    resolveProviders: async () => ({
      asrProfile: { id: 2, enabled: true, adapter_status: 'available', selected_model: 'scribe_v2', active_for_tasks: ['episode_processing'], ready_credential_count: 1 },
      aiProvider: { id: 1, enabled: true, is_active: true, has_api_key: true, model: 'old-model' },
    }),
    refreshProvidersAfterConflict: async () => ({
      asrProfile: { id: 2, enabled: true, adapter_status: 'available', selected_model: 'scribe_v2', active_for_tasks: ['episode_processing'], ready_credential_count: 1 },
      aiProvider: { id: 8, enabled: true, is_active: true, has_api_key: true, model: 'new-model' },
    }),
    submitProcess: async (_episodeID, body) => {
      submittedProviderIDs.push(body.provider_id);
      if (body.provider_id === 1) {
        throw new Error('AI provider must match the current Developer profile');
      }
      return { job_id: 'job-healed-1', kind: 'ASR_EPISODE_TRANSCRIPTION' };
    },
  });

  await store.request(888, { transcriptReady: false, text });
  assert.deepEqual(submittedProviderIDs, [1, 8]);
  assert.equal(store.getSnapshot(888).job?.job_id, 'job-healed-1');
  assert.equal(store.getSnapshot(888).job?.status, 'PENDING');

  // Business 409 ("已有人处理完成") must NEVER retry:
  let unlockConflictSubmissions = 0;
  const noRetryStore = createCloudEpisodeProcessingStore({
    readScope: () => 'cloud:https://lintin.top:user-1',
    resolveProviders: async () => ({
      asrProfile: { id: 2, enabled: true, adapter_status: 'available', selected_model: 'scribe_v2', active_for_tasks: ['episode_processing'], ready_credential_count: 1 },
      aiProvider: { id: 8, enabled: true, is_active: true, has_api_key: true, model: 'new-model' },
    }),
    submitProcess: async () => {
      unlockConflictSubmissions += 1;
      throw new Error('这期节目已有人处理完成，解锁需要 2 积分。');
    },
  });
  await noRetryStore.request(889, { transcriptReady: false, text });
  assert.equal(unlockConflictSubmissions, 1);
  assert.equal(noRetryStore.getSnapshot(889).job?.status, 'FAILED');
  assert.match(noRetryStore.getSnapshot(889).job?.error_message ?? '', /解锁需要 2 积分/);
});

test('4. startMobileVisibilityAwarePoll aborts in-flight GET when hidden and resumes in 0ms even if visible fires before aborted step unwinds', async () => {
  let visibilityState: DocumentVisibilityState = 'visible';
  const visibilityListeners = new Set<() => void>();
  const fakeDoc = {
    get visibilityState() {
      return visibilityState;
    },
    addEventListener(_type: 'visibilitychange', listener: () => void) {
      visibilityListeners.add(listener);
    },
    removeEventListener(_type: 'visibilitychange', listener: () => void) {
      visibilityListeners.delete(listener);
    },
  };

  let polls = 0;
  let step1Aborted = false;
  let resolveAbortedStep1!: () => void;
  const timers = new Map<number, () => void>();
  let nextId = 1;

  const stop = startMobileVisibilityAwarePoll({
    doc: fakeDoc,
    aborted: () => false,
    setTimer: ((fn: () => void) => {
      const id = nextId++;
      timers.set(id, fn);
      return id as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout,
    clearTimer: (id => {
      timers.delete(id as unknown as number);
    }) as typeof clearTimeout,
    step: signal => {
      const currentPoll = ++polls;
      if (currentPoll === 1) {
        return new Promise<boolean>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            step1Aborted = true;
            // Delay rejection unwinding until AFTER visibility flips back to 'visible'!
            resolveAbortedStep1 = () => reject(new DOMException('Cancelled', 'AbortError'));
          }, { once: true });
        });
      }
      return Promise.resolve(false);
    },
  });

  assert.equal(polls, 1);

  // Flip to hidden: aborts step 1 immediately, but step 1's Promise hasn't settled yet (`inFlight === true`)!
  visibilityState = 'hidden';
  visibilityListeners.forEach(cb => cb());
  assert.equal(step1Aborted, true);

  // Rapid screen wake (`visible`) BEFORE step 1 finishes unwinding `finally`:
  visibilityState = 'visible';
  visibilityListeners.forEach(cb => cb());

  // Now let step 1 unwind its rejection: poll #2 MUST fire immediately (0ms, without waiting on a timer)!
  resolveAbortedStep1();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(polls, 2);
  assert.equal(timers.size, 0);
  stop();
});

test('5. incremental upsertUnlockedEpisode, invalidateAfterMutation epoch fence, and evictEpisodeRamCaches keep caches consistent with 0 storm scans', async () => {
  const { storage } = createMockStorage();
  let clock = 5_000;
  const scope = 'cloud:https://lintin.top:user-3';
  const persistent = createPersistentCacheDriver({
    storage: () => storage,
    now: () => clock,
  });

  let fullScans = 0;
  const runtime = createCloudLibraryRuntime({
    readScope: () => scope,
    persistent,
    now: () => clock,
    scanRows: async () => {
      fullScans += 1;
      return [{ id: 100, title: 'Existing Ready Ep', published_at: '2026-11-10T00:00:00Z', workspace_ready: true, has_corrected: true }];
    },
  });

  await runtime.readPartitionRows('process', async () => [
    { id: 100, title: 'Existing Ready Ep', published_at: '2026-11-10T00:00:00Z', workspace_ready: true, has_corrected: true },
  ]);
  await runtime.readUnlockedRows();
  assert.equal(fullScans, 1);

  // Episode 250 finishes AI processing or is unlocked -> inserted incrementally with ZERO new full scans!
  runtime.upsertUnlockedEpisode({
    id: 250,
    podcast_id: 9,
    title: 'Newly Processed Episode',
    published_at: '2026-11-23T00:00:00Z',
  });
  assert.equal(fullScans, 1);
  assert.deepEqual(runtime.peekUnlockedRows()?.map(r => r.id), [250, 100]);
  assert.deepEqual(runtime.peekPartitionRows('process')?.map(r => r.id), [250, 100]);

  // Verify `invalidateAfterMutation` fences out a stale pre-completion SWR fetch while deduplicating post-completion reads:
  let detailCalls = 0;
  let resolveStalePreMutation!: (detail: CloudEpisodeDetail) => void;
  let resolveFreshPostMutation!: (detail: CloudEpisodeDetail) => void;
  const detailStore = createCloudEpisodeDetailStore({
    readScope: () => scope,
    now: () => clock,
    fetchDetail: id => {
      const callNum = ++detailCalls;
      if (callNum === 1) {
        return new Promise(resolve => { resolveStalePreMutation = resolve; });
      }
      return new Promise(resolve => {
        resolveFreshPostMutation = detail => resolve({ ...detail, episode: { ...detail.episode, id } });
      });
    },
  });

  const preMutationPromise = detailStore.fetch(250);
  // Processing completes -> `invalidateAfterMutation(250)` bumps epoch & drops stale `inFlight`:
  detailStore.invalidateAfterMutation(250);

  // Simultaneous `asr.refresh()` and `knowledge.refresh()` call `fetch(250)` -> share 1 post-mutation request!
  const postReadA = detailStore.fetch(250);
  const postReadB = detailStore.fetch(250);
  assert.equal(detailCalls, 2);

  // Stale pre-mutation response arrives late with empty transcript -> MUST NOT poison cache!
  resolveStalePreMutation({ episode: { id: 250, title: 'Stale Unprocessed' }, quality: { workspace_ready: false } });
  await preMutationPromise;
  assert.equal(detailStore.peek(250), null);

  resolveFreshPostMutation({ episode: { id: 250, title: 'Fresh Processed' }, quality: { workspace_ready: true, has_corrected: true } });
  const [freshA, freshB] = await Promise.all([postReadA, postReadB]);
  assert.equal(freshA.episode.title, 'Fresh Processed');
  assert.equal(freshB.episode.title, 'Fresh Processed');
  assert.equal(detailStore.peek(250)?.quality?.workspace_ready, true);

  // `evictEpisodeRamCaches` evicts only target episode 250 without touching episode 100:
  clearAllEpisodeRamCaches();
  writeASRSnapshot('s1', 100, { episode: null, state: null, access: { locked: false, unlock_cost: 0, preview: null }, savedHighlights: [] });
  writeASRSnapshot('s1', 250, { episode: null, state: null, access: { locked: true, unlock_cost: 2, preview: null }, savedHighlights: [] });
  writeCachedSentences('s1:250:task:1:sha:raw:canonical', [{ id: 0, start_seconds: 0, end_seconds: 1, text: 'Old' }]);
  writeCachedSentences('s1:100:task:1:sha:raw:canonical', [{ id: 0, start_seconds: 0, end_seconds: 1, text: 'Keep' }]);
  writeCachedKnowledge('s1', 250, { episodeID: 250, generation: 0, sourceAvailable: false, sourceKind: 'canonical_asr', status: 'EMPTY' }, null);
  writeCachedEpisodeClips('s1', 250, []);

  evictEpisodeRamCaches('s1', 250);
  assert.equal(readASRSnapshot('s1', 250), null);
  assert.equal(readCachedSentences('s1:250:task:1:sha:raw:canonical'), null);
  assert.equal(readCachedKnowledge('s1', 250), null);
  assert.deepEqual(readCachedEpisodeClips('s1', 250), []);
  assert.notEqual(readASRSnapshot('s1', 100), null);
  assert.equal(readCachedSentences('s1:100:task:1:sha:raw:canonical')?.[0]?.text, 'Keep');
  clearAllEpisodeRamCaches();
});

test('6. /dashboard/catalog/open click-intent pre-warms resolution & zero-copy bridge replies avoid redundant JSON roundtrips', async () => {
  let clock = 1_000;
  const catalogWarms: Array<{ kind: string; collectionId: string; trackId: string; country: string }> = [];
  const intent = createMobileRouteIntentController({
    hasActiveScope: () => true,
    readLanguage: () => 'zh',
    warmHome: () => {},
    warmAsk: () => {},
    warmSavedAsk: () => {},
    warmLibraryEpisodes: () => {},
    warmLibraryPodcasts: () => {},
    warmSavedLists: () => {},
    warmSavedListDetail: () => {},
    warmClips: () => {},
    warmEpisode: () => {},
    warmPodcast: () => {},
    warmCollections: () => {},
    warmCollection: () => {},
    warmTrending: () => {},
    warmBilling: () => {},
    warmCatalogOpen: item => { catalogWarms.push(item); },
  }, { warmCooldownMs: 4_000, now: () => clock });

  assert.equal(intent.warm('/dashboard/catalog/open?kind=episode&collection_id=12345&track_id=67890&country=cn'), true);
  assert.equal(intent.warm('#/dashboard/catalog/open?kind=episode&collection_id=12345&track_id=67890&country=cn'), false);
  assert.equal(intent.warm('/dashboard/catalog/open?kind=episode&collection_id=12345&country=cn'), false); // Missing track_id for episode
  assert.equal(intent.warm('/dashboard/catalog/open?kind=podcast&collection_id=12345&country=us'), true);
  assert.deepEqual(catalogWarms, [
    { kind: 'episode', collectionId: '12345', trackId: '67890', country: 'cn' },
    { kind: 'podcast', collectionId: '12345', trackId: '', country: 'us' },
  ]);

  // Verify zero-copy `{ value }` / `{ parsed }` bridge replies across all domain clients:
  const noopRequire = () => {};
  const sig = new AbortController().signal;

  const discovery = createDiscoveryClient({
    home: async () => ({
      value: {
        collections: [],
        for_you: [],
        popular_episodes: [],
        popular_podcasts: [],
        latest: [],
        metadata: { public_podcast_count: 1, public_episode_count: 1, source_count: 1, storefronts: ['cn'], providers: ['apple'], source_snapshots: [], ranking_basis: {} },
      },
    }),
    refresh: async () => {},
    podcasts: async () => ({ value: [] }),
    episodes: async () => ({ value: [] }),
    collections: async () => ({ value: [] }),
    collection: async () => ({ value: { id: 'c1', name: 'Col', selection_basis: 'ed', episode_count: 0, episodes: [] } }),
    shareCollection: async () => ({ completed: true }),
  }, noopRequire);
  const home = await discovery.home(sig);
  assert.equal(home.metadata.public_podcast_count, 1);

  const search = createSearchClient({
    searchLocal: async () => ({ value: { query: 'ai', counts: {}, episodes: [], podcasts: [], transcripts: [] } }),
    searchDirectory: async () => ({ value: { podcasts: [], episodes: [], errors: [] } }),
    resolveCatalog: async () => ({ value: { kind: 'episode', podcast_id: 10, episode_id: 99, catalog_status: 'ready' } }),
  }, noopRequire);
  const resolved = await search.resolve({ kind: 'episode', collectionId: '1', trackId: '2', country: 'cn' }, sig);
  assert.equal(resolved.episode_id, 99);

  const lists = createSavedListsClient({
    all: async () => ({ value: [{ id: 1, name: 'Favs', episodeIDs: [99], podcastIDs: [], clipIDs: [], kind: 'episodes', description: null, icon: 'star' }] }),
    podcasts: async () => ({ value: [] }),
    podcastState: async ({ id }) => ({ value: id }),
    read: async () => ({ value: { id: 1, name: 'Favs', episodeIDs: [99], podcastIDs: [], clipIDs: [], kind: 'episodes', description: null, icon: 'star' } }),
    create: async () => ({ value: { id: 2, name: 'New', episodeIDs: [], podcastIDs: [], clipIDs: [], kind: 'episodes', description: null, icon: 'star' } }),
    update: async ({ id }) => ({ value: { id, name: 'Up', episodeIDs: [], podcastIDs: [], clipIDs: [], kind: 'episodes', description: null, icon: 'star' } }),
    delete: async ({ id }) => ({ value: id }),
    moveEpisode: async ({ listID }) => ({ value: { id: listID, name: 'Favs', episodeIDs: [99], podcastIDs: [], clipIDs: [], kind: 'episodes', description: null, icon: 'star' } }),
    removeEpisode: async ({ listID }) => ({ value: { id: listID, name: 'Favs', episodeIDs: [], podcastIDs: [], clipIDs: [], kind: 'episodes', description: null, icon: 'star' } }),
    movePodcast: async ({ listID }) => ({ value: { id: listID, name: 'Favs', episodeIDs: [], podcastIDs: [1], clipIDs: [], kind: 'podcasts', description: null, icon: 'star' } }),
    removePodcast: async ({ listID }) => ({ value: { id: listID, name: 'Favs', episodeIDs: [], podcastIDs: [], clipIDs: [], kind: 'podcasts', description: null, icon: 'star' } }),
    reorder: async ({ id }) => ({ value: { id, name: 'Favs', episodeIDs: [], podcastIDs: [], clipIDs: [], kind: 'episodes', description: null, icon: 'star' } }),
  }, noopRequire);
  assert.equal((await lists.all(sig))[0].name, 'Favs');

  const clips = createClipClient({
    list: async () => ({ value: [] }),
    byIDs: async () => ({ value: [] }),
    episodeClips: async () => ({ value: [] }),
    detail: async () => ({ value: null }),
    create: async () => ({ value: null }),
    delete: async ({ id }) => ({ value: id }),
    move: async ({ listID }) => ({ value: { id: listID } }),
    removeFromList: async ({ id }) => ({ value: id }),
    summaryState: async () => ({ value: { status: 'NOT_STARTED', summary: null } }),
    generateSummary: async () => ({ value: { status: 'RUNNING', summary: null } }),
    planRange: async () => ({ value: { start_seconds: 1, end_seconds: 12, run_id: 'r1' } }),
  }, noopRequire);
  assert.deepEqual(await clips.episodeClips(99, sig), []);

  const knowledge = createKnowledgeClient({
    episodeState: async ({ episodeID }) => ({
      state: { episodeID, generation: 2, bundleID: 'b1', sourceAvailable: true, sourceKind: 'transcript_corrected_ai', status: 'COMPLETED' },
    }),
    models: async () => ({ models: [] }),
    content: async ({ episodeID, bundleID }) => ({
      content: {
        episodeID,
        bundleID,
        providerID: 'cloud',
        model: 'gemini',
        promptVersion: 'v1',
        inputSHA256: 'abc',
        publishedAt: 1700000000,
        sourceAvailable: true,
        parsed: { summary: 'Direct zero-copy summary', outline: [], takeaways: [], mindmap: { name: 'Root', children: [] }, keywords: [], highlights: [], qa: [] },
      },
    }),
    start: async () => { throw new Error('unused'); },
    deleteContent: async () => { throw new Error('unused'); },
  }, noopRequire);
  const doc = await knowledge.document(99, 'b1', sig);
  assert.equal(doc.artifact.output.summary, 'Direct zero-copy summary');

  const translation = createTranslationClient({
    translations: async () => ({
      value: [{ language_code: 'zh-Hans', language_label: '简体中文', short_code: '简', status: 'MISSING' }],
    }),
    translate: async () => ({
      value: {
        language_code: 'zh-Hans',
        language_label: '简体中文',
        short_code: '简',
        status: 'SUCCEEDED',
        output: { summary: '译文', takeaways: [], outline: [], keywords: [], highlights: [], qa: [], sentences: [] },
      },
    }),
  }, noopRequire);
  assert.equal((await translation.list(99, sig))[0].language_code, 'zh-Hans');

  const ask = createLibraryAskClient({
    answer: async ({ requestID, question }) => ({
      requestID,
      result: { question, answer: 'Direct answer', citations: [], mode: 'saved' },
    }),
    cancel: async () => {},
    history: async () => ({ items: [{ id: 'run-1', task: 'ask', status: 'SUCCEEDED', question: 'Q?', started_at: '2026-11-23T00:00:00Z' }] }),
    saved: async () => ({ result: null }),
    share: async () => {},
  }, noopRequire);
  assert.equal((await ask.history(sig)).length, 1);
  assert.equal((await ask.saved({ id: 'missing' }, sig)), null);
});

test('9. POST /process & /process-ai adopt server RUNNING stage at 0ms without overwriting to PENDING, while preserving PENDING when genuinely queued behind an active job', async () => {
  const scope = 'cloud:https://lintin.top:user-1';
  const store = createCloudEpisodeProcessingStore({
    readScope: () => scope,
    resolveProviders: async () => ({
      asrProfile: { id: 2, enabled: true, adapter_status: 'available', selected_model: 'scribe_v2', active_for_tasks: ['episode_processing'], ready_credential_count: 1 },
      aiProvider: { id: 5, enabled: true, is_active: true, has_api_key: true, model: 'gemini-2.5-pro' },
    }),
    submitProcess: async episodeID => {
      if (episodeID === 12314) {
        return {
          job_id: 'asr_417b072b06668af4cd136f28118be7b2eb318eb909af45b0f7f307bb86b1',
          kind: 'ASR_EPISODE_TRANSCRIPTION',
          status: 'RUNNING',
          stage: 'preparing_audio',
          activity: 'preparing_audio',
          progress: 0,
          progress_is_estimate: true,
          queued_behind_active: false,
        };
      }
      return {
        job_id: 'asr_queued_behind_active_job',
        kind: 'ASR_EPISODE_TRANSCRIPTION',
        status: 'PENDING',
        stage: 'queued',
        queued_behind_active: true,
      };
    },
    submitProcessAI: async () => ({
      job_id: 'ai-job-900',
      kind: 'EPISODE_AI_PIPELINE',
      status: 'RUNNING',
      stage: 'cleaning_transcript',
      activity: 'cleaning_transcript',
      progress: 4,
    }),
  });

  await store.request(12314, { transcriptReady: false, text });
  const runningSnap = store.getSnapshot(12314);
  assert.equal(runningSnap.starting, false);
  assert.equal(runningSnap.job?.status, 'RUNNING');
  assert.equal(runningSnap.job?.stage, 'preparing_audio');
  assert.equal(runningSnap.job?.activity, 'preparing_audio');
  assert.equal(runningSnap.job?.progress, 0);

  await store.request(12315, { transcriptReady: false, text });
  const queuedSnap = store.getSnapshot(12315);
  assert.equal(queuedSnap.job?.status, 'PENDING');
  assert.equal(queuedSnap.job?.stage, 'queued');

  await store.request(12316, { transcriptReady: true, text });
  const aiSnap = store.getSnapshot(12316);
  assert.equal(aiSnap.job?.status, 'RUNNING');
  assert.equal(aiSnap.job?.stage, 'cleaning_transcript');
  assert.equal(aiSnap.job?.progress, 4);

  // Also verify uppercase DB stage normalization + queued_behind_active=false promotion:
  const promoted = jobFromSubmitResponse(
    12317,
    { job_id: 'asr_fast', status: 'PENDING', stage: 'PREPARING_AUDIO', queued_behind_active: false },
    'ASR_EPISODE_TRANSCRIPTION',
  );
  assert.equal(promoted.status, 'RUNNING');
  assert.equal(promoted.stage, 'preparing_audio');
  assert.equal(promoted.activity, 'preparing_audio');
});

test('10. PENDING fast initial poll probes at 250ms -> 500ms before switching to 1500ms -> 3000ms -> 5000ms once RUNNING', async () => {
  assert.equal(mobileProcessingPollDelayMs(100, { isPending: true, pendingPollCount: 1 }), 250);
  assert.equal(mobileProcessingPollDelayMs(350, { isPending: true, pendingPollCount: 2 }), 500);
  assert.equal(mobileProcessingPollDelayMs(850, { isPending: true, pendingPollCount: 3 }), 1500);
  assert.equal(mobileProcessingPollDelayMs(500, { isPending: false, pendingPollCount: 0 }), 1500);

  let currentStatus: 'PENDING' | 'RUNNING' | 'SUCCEEDED' = 'PENDING';
  let nowMs = 0;
  const scheduledDelays: number[] = [];
  const pendingQueue: Array<() => void> = [];

  const stop = startMobileVisibilityAwarePoll({
    aborted: () => false,
    isPending: () => currentStatus === 'PENDING',
    doc: {
      visibilityState: 'visible',
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    now: () => nowMs,
    setTimer: ((cb: () => void, ms?: number) => {
      scheduledDelays.push(ms ?? 0);
      pendingQueue.push(cb);
      return scheduledDelays.length as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout,
    clearTimer: () => {},
    step: async () => currentStatus !== 'SUCCEEDED',
  });

  // Initial 0ms step ran; status is PENDING -> scheduled 250ms!
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(scheduledDelays, [250]);

  // Run 250ms tick while still PENDING -> schedules 500ms!
  nowMs = 250;
  pendingQueue.shift()?.();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(scheduledDelays, [250, 500]);

  // Transition to RUNNING on the 500ms tick -> immediately switches to 1500ms!
  nowMs = 750;
  currentStatus = 'RUNNING';
  pendingQueue.shift()?.();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(scheduledDelays, [250, 500, 1500]);

  stop();
});

test('11. pollStep never loops silently on /api/jobs/{id} rejection (CLOUD_INVALID_REQUEST / 404): immediately falls back to /api/episodes/{id}/processing in 0ms and pins subsequent polls', async () => {
  const scope = 'cloud:https://lintin.top:user-1';
  let jobEndpointCalls = 0;
  let episodeEndpointCalls = 0;

  const colonJobID = 'asr:417b072b06668af4cd136f28118be7b2eb318eb909af45b0f7f307bb86b10f0e';
  const bridgeError = Object.assign(new Error('Invalid cloud API request.'), {
    code: 'CLOUD_INVALID_REQUEST',
  });
  assert.equal(isNonTransientJobRouteError(bridgeError), true);

  const episodeResponses: Array<{
    job_id: string;
    kind: string;
    status: 'RUNNING' | 'SUCCEEDED';
    stage: 'downloading_audio' | 'completed';
    activity: 'downloading_audio' | 'completed';
    progress: number;
    finished_at?: string;
  }> = [
    {
      job_id: colonJobID,
      kind: 'ASR_EPISODE_TRANSCRIPTION',
      status: 'RUNNING',
      stage: 'downloading_audio',
      activity: 'downloading_audio',
      progress: 14,
    },
    {
      job_id: colonJobID,
      kind: 'ASR_EPISODE_TRANSCRIPTION',
      status: 'SUCCEEDED',
      stage: 'completed',
      activity: 'completed',
      progress: 100,
      finished_at: '2026-11-23T08:33:40Z',
    },
  ];

  const store = createCloudEpisodeProcessingStore({
    readScope: () => scope,
    resolveProviders: async () => ({
      asrProfile: { id: 2, enabled: true, adapter_status: 'available', selected_model: 'scribe_v2', active_for_tasks: ['episode_processing'], ready_credential_count: 1 },
      aiProvider: { id: 5, enabled: true, is_active: true, has_api_key: true, model: 'gemini-2.5-pro' },
    }),
    submitProcess: async () => ({ job_id: colonJobID, kind: 'ASR_EPISODE_TRANSCRIPTION', status: 'PENDING' }),
    fetchJob: async () => {
      jobEndpointCalls += 1;
      throw bridgeError;
    },
    fetchEpisodeProcessing: async () => {
      episodeEndpointCalls += 1;
      return episodeResponses.shift() ?? null;
    },
  });

  await store.request(12314, { transcriptReady: false, text });
  assert.equal(store.getSnapshot(12314).job?.status, 'PENDING');

  // Poll #1: fetchJob throws CLOUD_INVALID_REQUEST -> immediately falls back to /api/episodes/12314/processing in the SAME step!
  const sig = new AbortController().signal;
  const keepPolling1 = await store.pollStep(12314, colonJobID, text, sig);
  assert.equal(keepPolling1, true);
  assert.equal(jobEndpointCalls, 1);
  assert.equal(episodeEndpointCalls, 1);
  assert.equal(store.getSnapshot(12314).job?.status, 'RUNNING');
  assert.equal(store.getSnapshot(12314).job?.stage, 'downloading_audio');
  assert.equal(store.getSnapshot(12314).job?.progress, 14);

  // Poll #2: goes straight to /api/episodes/12314/processing without calling rejected fetchJob again!
  const keepPolling2 = await store.pollStep(12314, colonJobID, text, sig);
  assert.equal(keepPolling2, false);
  assert.equal(jobEndpointCalls, 1, 'Must not hit rejected /api/jobs/{id} route again for the same job');
  assert.equal(episodeEndpointCalls, 2);
  assert.equal(store.getSnapshot(12314).job?.status, 'SUCCEEDED');

  // Also verify: if BOTH /api/jobs/{id} and /api/episodes/{id}/processing fail with fatal client error, stops polling cleanly instead of infinite loop!
  const fatalStore = createCloudEpisodeProcessingStore({
    readScope: () => scope,
    resolveProviders: async () => ({
      asrProfile: { id: 2, enabled: true, adapter_status: 'available', selected_model: 'scribe_v2', active_for_tasks: ['episode_processing'], ready_credential_count: 1 },
      aiProvider: { id: 5, enabled: true, is_active: true, has_api_key: true, model: 'gemini-2.5-pro' },
    }),
    submitProcess: async () => ({ job_id: colonJobID, kind: 'ASR_EPISODE_TRANSCRIPTION' }),
    fetchJob: async () => { throw bridgeError; },
    fetchEpisodeProcessing: async () => { throw new Error('HTTP 403 Forbidden'); },
  });
  await fatalStore.request(99999, { transcriptReady: false, text });
  const shouldContinue = await fatalStore.pollStep(99999, colonJobID, text, sig);
  assert.equal(shouldContinue, false, 'Fatal client error on both endpoints must stop polling');
  assert.equal(fatalStore.getSnapshot(99999).job?.status, 'FAILED');
});

test('12. presentCatalogRefreshError normalizes raw XML/RSS parser exceptions and invalidatePrefix wipes both RAM and persistent cache for refreshed podcast only', async () => {
  // Exact error from user screenshot 1 (`16:31` CST):
  const screenshotError = 'post-processing failed: RSS parser failed: <unknown>:2:0: syntax error';
  const normalized = presentCatalogRefreshError(screenshotError, text);
  assert.equal(normalized, '播客源站返回了异常格式，暂时无法拉取最新节目，请稍后重试。');
  assert.doesNotMatch(normalized, /post-processing|syntax error|<unknown>/i);

  // Upstream HTTP 403/502 & timeout normalization:
  assert.equal(
    presentCatalogRefreshError('post-processing failed: HTTP 403 Forbidden', text),
    '播客源站暂时无法访问，未能拉取最新节目，请稍后重试。',
  );
  assert.equal(
    presentCatalogRefreshError('ConnectTimeout: timed out reading feed', text),
    '连接播客源站超时，请检查网络或稍后重试。',
  );

  // Preserves clean server-localized Chinese error message while stripping residual prefix:
  assert.equal(
    presentCatalogRefreshError('post-processing failed: 播客源站暂时无法访问，已有单集不受影响。', text),
    '播客源站暂时无法访问，已有单集不受影响。',
  );

  // Verify createCloudSwrStore.invalidatePrefix clears both RAM and cold persistent localStorage for podcast 91 without touching podcast 92:
  const { storage } = createMockStorage();
  const scope = 'cloud:https://lintin.top:user-1';
  const persistent = createPersistentCacheDriver({ storage: () => storage });
  persistent.syncScope(scope);
  let fetches = 0;
  const store = createCloudSwrStore<string[]>({
    namespace: 'podcast-episodes',
    readScope: () => scope,
    persistent,
    fetcher: async key => {
      fetches += 1;
      return [`fresh:${key}:${fetches}`];
    },
  });

  await store.read('podcast_id=91&sort=newest&limit=20&offset=0');
  await store.read('podcast_id=91&sort=oldest&limit=20&offset=0');
  await store.read('podcast_id=92&sort=newest&limit=20&offset=0');
  assert.equal(fetches, 3);

  // Clear RAM only to simulate cold-persisted entries in localStorage too, then re-read one into RAM:
  store.clear({ memoryOnly: true });
  await store.read('podcast_id=91&sort=newest&limit=20&offset=0');

  // Invalidate podcast 91 prefix -> wipes both RAM (`newest`) and persistent-only (`oldest`) for podcast 91, leaving podcast 92 intact!
  store.invalidatePrefix('podcast_id=91&');
  assert.equal(store.peek('podcast_id=91&sort=newest&limit=20&offset=0'), undefined);
  assert.equal(store.peek('podcast_id=91&sort=oldest&limit=20&offset=0'), undefined);
  assert.deepEqual(store.peek('podcast_id=92&sort=newest&limit=20&offset=0'), [
    'fresh:podcast_id=92&sort=newest&limit=20&offset=0:3',
  ]);
});
