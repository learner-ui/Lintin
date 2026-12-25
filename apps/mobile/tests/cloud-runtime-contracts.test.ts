import assert from 'node:assert/strict';
import test from 'node:test';
import { createCloudClipsCache } from '../src/clips/cloud-clips-cache.ts';
import type { CloudAuthState } from '../src/cloud/cloud-client.ts';
import {
  resolveUploadedEpisodeID,
  restoreCloudSessionWithRetry,
  shouldHandleSessionExpired,
} from '../src/cloud/cloud-session-restore.ts';
import {
  collectPodcastIDsWithEpisodes,
  collectPublicFeedPodcastIDs,
  createCloudLibraryRuntime,
  isCloudAdminUser,
  persistCloudEpisodeState,
} from '../src/library/cloud-library-cache.ts';

test('P1-B: isCloudAdminUser checks role === admin strictly and never promotes user.id === 1 member', () => {
  assert.equal(isCloudAdminUser({ id: 1, role: 'member' }), false);
  assert.equal(isCloudAdminUser({ id: 1, role: null }), false);
  assert.equal(isCloudAdminUser({ id: 42, role: 'admin' }), true);
  assert.equal(isCloudAdminUser(null), false);
  assert.equal(isCloudAdminUser(undefined), false);
});

test('P0-1: podcast catalog pruning skips zero-episode podcasts and uses only podcast_id on public feeds', () => {
  const podcastIDs = new Set<number>();
  collectPodcastIDsWithEpisodes(
    [
      { id: 10, episode_count: 0 },
      { id: 11, episodes: 0 },
      { id: 12, episode_count: 8 },
      { id: 13, episodes: 3 },
      { id: 14 }, // Unknown count stays included conservatively.
    ],
    podcastIDs,
  );
  collectPublicFeedPodcastIDs(
    [
      { id: 999, podcast_id: null }, // Feed PK 999 must NOT be treated as a podcast_id.
      { id: 1000, podcast_id: 25 },
    ],
    podcastIDs,
  );
  assert.deepEqual(Array.from(podcastIDs).sort((a, b) => a - b), [12, 13, 14, 25]);
});

test('P0-1 & P1-4: cloud library runtime uses 60s TTL, single-flight dedup, SWR on notifyChanged, and debounced listeners', async () => {
  let now = 5_000;
  let scans = 0;
  let scanPayload: Array<Record<string, unknown>> = [
    { id: 101, workspace_ready: true, has_corrected: true, import_source_type: 'local_upload' },
  ];

  const runtime = createCloudLibraryRuntime({
    readScope: () => 'scope-1',
    now: () => now,
    ttlMs: 60_000,
    debounceMs: 20,
    scanRows: async () => {
      scans += 1;
      await new Promise(resolve => setTimeout(resolve, 10));
      return scanPayload.map(row => ({ ...row }));
    },
  });

  let notifications = 0;
  const unsub = runtime.onChanged(() => { notifications += 1; });

  // Cold concurrent reads share 1 single-flight scan.
  const [r1, r2] = await Promise.all([runtime.readUnlockedRows(), runtime.readUnlockedRows()]);
  assert.equal(scans, 1);
  assert.equal(r1.length, 1);
  assert.equal(r2.length, 1);
  assert.equal(runtime.isUploadedEpisode(101), true);

  // Within 60s TTL: 0 new scans.
  now += 45_000;
  const warm = await runtime.readUnlockedRows();
  assert.equal(scans, 1);
  assert.equal(warm[0].id, 101);

  // Burst of notifyChanged() calls coalesces listener notification and marks cache stale (SWR, not null wipe!).
  scanPayload = [
    { id: 101, workspace_ready: true, has_corrected: true, import_source_type: 'local_upload' },
    { id: 202, workspace_ready: true, has_corrected: true },
  ];
  runtime.notifyChanged();
  runtime.notifyChanged();
  runtime.notifyChanged();

  // Immediate SWR read returns cached [101] without blocking on scan #2, while starting background scan #2.
  const staleImmediate = await runtime.readUnlockedRows();
  assert.deepEqual(staleImmediate.map(r => r.id), [101]);

  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(scans, 2);
  // Listener fired once for the debounced burst + once when background scan discovered new episode 202.
  assert.equal(notifications >= 1 && notifications <= 2, true);

  const afterSWR = await runtime.readUnlockedRows();
  assert.deepEqual(afterSWR.map(r => r.id), [101, 202]);

  // Explicit clear() performs a hard reset for account switches / tests.
  runtime.clear();
  assert.equal(runtime.isUploadedEpisode(101), false);
  unsub();
});

test('P0-A: resolveUploadedEpisodeID polls async upload job and falls back to newest uploads list when job omits episode_id', async () => {
  const polls: string[] = [];
  let pollCount = 0;

  const resolvedFromUploads = await resolveUploadedEpisodeID(
    { job_id: 'job-upload-1', status: 'PENDING' },
    {
      pollJob: async jobID => {
        polls.push(jobID);
        pollCount += 1;
        return pollCount < 2
          ? { job_id: jobID, status: 'RUNNING', episode_id: null, result_episode_id: null }
          : { job_id: jobID, status: 'SUCCEEDED', episode_id: null, result_episode_id: null };
      },
      listRecentUploads: async () => [
        { id: 8802, title: 'Other Upload' },
        { id: 8801, title: 'My Cloud Recording' },
      ],
    },
    { expectedTitle: 'My Cloud Recording', pollIntervalMs: 5 },
  );
  assert.equal(resolvedFromUploads, 8801);
  assert.deepEqual(polls, ['job-upload-1', 'job-upload-1']);

  const resolvedFromJobField = await resolveUploadedEpisodeID(
    { job_id: 'job-upload-2', status: 'PENDING' },
    {
      pollJob: async jobID => ({ job_id: jobID, status: 'SUCCEEDED', result_episode_id: 9905 }),
      listRecentUploads: async () => {
        assert.fail('should not query uploads list when job carries result_episode_id');
      },
    },
    { pollIntervalMs: 5 },
  );
  assert.equal(resolvedFromJobField, 9905);

  await assert.rejects(
    () => resolveUploadedEpisodeID(
      { job_id: 'job-fail', status: 'PENDING' },
      {
        pollJob: async () => ({ status: 'FAILED', error_message: '音频解码失败' }),
        listRecentUploads: async () => [],
      },
      { pollIntervalMs: 5 },
    ),
    /音频解码失败/,
  );
});

test('P0-A & P1-A: persistCloudEpisodeState deletes uploads via /api/uploads/{id} and persists in_library=true on r57', async () => {
  const calls: Array<{ path: string; method: string; body?: unknown }> = [];

  // 1. Uploaded episode removal calls DELETE /api/uploads/{id}
  const uploadRemoved = await persistCloudEpisodeState(
    { episodeID: 501, field: 'inLibrary', value: false, isUploaded: true },
    async (path, options) => {
      calls.push({ path, ...options });
      return {};
    },
  );
  assert.equal(uploadRemoved.removed, true);
  assert.deepEqual(calls, [{ path: '/api/uploads/501', method: 'DELETE' }]);

  // 2. Regular episode removal calls DELETE /api/episodes/{id}/library
  calls.length = 0;
  await persistCloudEpisodeState(
    { episodeID: 502, field: 'inLibrary', value: false, isUploaded: false },
    async (path, options) => {
      calls.push({ path, ...options });
      return {};
    },
  );
  assert.deepEqual(calls, [{ path: '/api/episodes/502/library', method: 'DELETE' }]);

  // 3. Adding to library on r57 (where bare `{ in_library: true }` returns `in_library: 0`) uses starred toggle fallback
  calls.length = 0;
  let serverStarred = 0;
  let serverInLibrary = 0;
  const addedR57 = await persistCloudEpisodeState(
    { episodeID: 600, field: 'inLibrary', value: true, isUploaded: false },
    async (path, options) => {
      calls.push({ path, ...options });
      const body = (options.body ?? {}) as Record<string, unknown>;
      if (body.starred === true) {
        serverStarred = 1;
        serverInLibrary = 1;
      } else if (body.starred === false) {
        serverStarred = 0;
      }
      return { starred: serverStarred, in_library: serverInLibrary };
    },
  );
  assert.equal(addedR57.rawState.in_library, true);
  assert.equal(serverInLibrary, 1);
  assert.equal(serverStarred, 0);
  assert.equal(calls.length, 3);

  // 4. Adding to library on updated server (supporting `in_library: true` directly) completes in 1 PUT
  calls.length = 0;
  await persistCloudEpisodeState(
    { episodeID: 601, field: 'inLibrary', value: true, isUploaded: false },
    async (path, options) => {
      calls.push({ path, ...options });
      return { starred: 0, in_library: 1 };
    },
  );
  assert.equal(calls.length, 1);
});

test('P0-2 & P1-5: restoreCloudSessionWithRetry retries transient failures, enforces timeout, skips 401 retry, and guards sessionExpired', async () => {
  const okState: CloudAuthState = {
    mode: 'cloud',
    authenticated: true,
    scope: 'scope-ok',
    user: { id: 2, email: 'u@example.com', role: 'member', status: 'active' },
  };

  let attempts = 0;
  const recovered = await restoreCloudSessionWithRetry(
    async () => {
      attempts += 1;
      if (attempts < 3) throw new Error('Network connection lost');
      return okState;
    },
    { timeoutMs: 200, backoffMs: [5, 10] },
  );
  assert.equal(attempts, 3);
  assert.equal(recovered.authenticated, true);

  let authAttempts = 0;
  await assert.rejects(
    () => restoreCloudSessionWithRetry(
      async () => {
        authAttempts += 1;
        throw new Error('401 登录已过期，请重新登录');
      },
      { timeoutMs: 200, backoffMs: [5, 10] },
    ),
    /401/,
  );
  assert.equal(authAttempts, 1);

  for (const pluginCode of ['CLOUD_SIGNED_OUT', 'CLOUD_LOGIN_FAILED', 'CLOUD_FORBIDDEN', 'CLOUD_KEYCHAIN_UNAVAILABLE'] as const) {
    let codeAttempts = 0;
    await assert.rejects(
      () => restoreCloudSessionWithRetry(
        async () => {
          codeAttempts += 1;
          throw Object.assign(new Error('Plugin auth failure'), { code: pluginCode });
        },
        { timeoutMs: 200, backoffMs: [5, 10] },
      ),
      /Plugin auth failure/,
    );
    assert.equal(codeAttempts, 1, `Expected ${pluginCode} to skip transient network retries`);
  }

  await assert.rejects(
    () => restoreCloudSessionWithRetry(
      () => new Promise<CloudAuthState>(() => {}),
      { timeoutMs: 15, backoffMs: [] },
    ),
    /超时/,
  );

  assert.equal(shouldHandleSessionExpired({ alive: true, restoring: true, authenticated: true }), false);
  assert.equal(shouldHandleSessionExpired({ alive: true, restoring: false, authenticated: false }), false);
  assert.equal(shouldHandleSessionExpired({ alive: false, restoring: false, authenticated: true }), false);
  assert.equal(shouldHandleSessionExpired({ alive: true, restoring: false, authenticated: true }), true);
});

test('P2-A: createCloudClipsCache deduplicates concurrent /api/clips?limit=500 reads and invalidates cleanly', async () => {
  let clock = 10_000;
  let scope = 'scope-clips-1';
  let fetches = 0;
  const clipID = 'c'.repeat(32);

  const cache = createCloudClipsCache({
    now: () => clock,
    readScope: () => scope,
    fetchClips: async () => {
      fetches += 1;
      await new Promise(resolve => setTimeout(resolve, 5));
      return [{
        id: clipID,
        episode_id: 77,
        podcast_id: 3,
        start_seconds: 10,
        end_seconds: 22,
        title: `Clip #${fetches}`,
        status: 'SUCCEEDED',
        created_at: '2026-11-16 00:00:00',
        episode_title: 'Ep 77',
        podcast_title: 'Pod 3',
        excerpt: 'Text',
      }];
    },
  });

  const [a, b, c] = await Promise.all([cache.read(), cache.read(), cache.read()]);
  assert.equal(fetches, 1);
  assert.equal(a.list.length, 1);
  assert.equal(b.byID.get(clipID)?.episode_id, 77);
  assert.equal(c.list[0].title, 'Clip #1');
  assert.equal(cache.episodeIDForClip(clipID), 77);

  clock += 20_000;
  await cache.read();
  assert.equal(fetches, 1);

  cache.clear();
  assert.equal(cache.episodeIDForClip(clipID), null);
  const afterClear = await cache.read();
  assert.equal(fetches, 2);
  assert.equal(afterClear.list[0].title, 'Clip #2');

  scope = 'scope-clips-2';
  await cache.read();
  assert.equal(fetches, 3);
});
