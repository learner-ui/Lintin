import type { EpisodeExportPort } from '../../../../web/app/dashboard/episodes/[id]/episode-export-dialog-surface';
import { isYouTubeUrl, readYouTubeVideo, youtubeVideoId } from '../../../../web/lib/youtube-oembed';
import {
  activeCloudCacheScope,
  activeCloudOrigin,
  cloudApi,
  cloudExportEpisode,
  cloudPlugin,
  cloudShareItem,
  requireCloudDevice,
} from '../cloud/cloud-client';
import { library } from './native-library-plugin';
import {
  clearCloudEpisodeDetailCache,
  fetchCloudEpisodeDetail,
  fetchCloudEpisodeSummaryDetail,
  invalidateCloudEpisodeDetailAfterMutation,
  patchCloudEpisodeDetailState,
  peekCloudEpisodeDetail,
  readCloudEpisodeAccess,
  type CloudEpisodeDetail,
} from '../cloud/cloud-episode-detail';
import { registerCloudScopeClearHandler } from '../cloud/cloud-persistent-cache';
import {
  cloudEpisodeRevisions,
  mapCloudEpisodeBridgeRow,
  mapCloudEpisodesSnapshot,
  mapCloudEpisodeUserState,
  recordCloudEpisodeStreamability,
} from '../cloud/cloud-library-mappers';
import { createAudioImporter } from '../imports/audio-import-client';
import { createFeedImportClient } from '../imports/feed-import';
import type { CatalogEpisode } from './catalog';
import {
  createCloudLibraryRuntime,
  persistCloudEpisodeState,
} from './cloud-library-cache';
import { createEpisodeReader, readEpisodeResponse, type EpisodeMetadata } from './episode-reader';
import { normalizeFeedURL, readFeedPreview, readFeedResult, readSubscriptionRefresh } from './feed-contract';
import { createLibraryStateClient, type LibraryPartition } from './library-user-state';
import { presentCatalogRefreshError } from '../podcasts/podcast-refresh-errors';

const JOB_TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'STALE', 'STOPPED', 'CANCELLED']);
const patchedListeners = new Set<() => void>();
const podcastCatalogRefreshedListeners = new Set<(podcastID?: number) => void>();

const cloudLibraryRuntime = createCloudLibraryRuntime({
  readScope: activeCloudCacheScope,
  scanRows: ({ signal }) => scanUnlockedAndProcessedRows(signal),
});

registerCloudScopeClearHandler(() => {
  cloudLibraryRuntime.clear({ memoryOnly: true });
});

export function clearCloudLibraryCache(options?: { memoryOnly?: boolean }) {
  cloudLibraryRuntime.clear(options);
}

export function notifyLibraryChanged() {
  cloudLibraryRuntime.notifyChanged();
}

export function notifyLibraryPatched() {
  patchedListeners.forEach(listener => listener());
}

export function onLibraryChanged(callback: () => void) {
  return cloudLibraryRuntime.onChanged(callback);
}

export function onLibraryPatched(callback: () => void) {
  patchedListeners.add(callback);
  return () => {
    patchedListeners.delete(callback);
  };
}

export function notifyPodcastCatalogRefreshed(podcastID?: number) {
  podcastCatalogRefreshedListeners.forEach(listener => listener(podcastID));
}

export function onPodcastCatalogRefreshed(callback: (podcastID?: number) => void) {
  podcastCatalogRefreshedListeners.add(callback);
  return () => {
    podcastCatalogRefreshedListeners.delete(callback);
  };
}

export function recordUnlockedEpisodeDetail(episodeID: number, detail: CloudEpisodeDetail | null | undefined): void {
  if (!detail || !Number.isSafeInteger(episodeID) || episodeID <= 0) return;
  if (readCloudEpisodeAccess(detail).locked) return;
  const base = detail.episode ?? {};
  cloudLibraryRuntime.upsertUnlockedEpisode({
    ...base,
    id: Number(base.id ?? episodeID),
    media: detail.media,
    starred: detail.state?.starred,
    completed: detail.state?.completed,
    is_read: detail.state?.is_read,
    in_library: true,
    in_inbox: false,
    play_position_seconds: detail.state?.play_position_seconds,
    workspace_ready: true,
    has_corrected: true,
  });
  notifyLibraryPatched();
}

function abortError() {
  return new DOMException('Cancelled', 'AbortError');
}

function waitPollDelay(signal?: AbortSignal, delayMs = 900) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    function onAbort() {
      window.clearTimeout(timer);
      reject(abortError());
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

type CloudJobStatus = {
  job_id: string;
  status: string;
  error_message?: string | null;
  podcast_id?: number | null;
  result_podcast_id?: number | null;
  result_episode_id?: number | null;
};

const MAX_CLOUD_JOB_POLLS = 180;

function cloudJobPollDelayMs(attempt: number): number {
  if (attempt < 15) return 900;
  if (attempt < 45) return 1800;
  return 3000;
}

async function pollCloudJob(jobID: string, signal?: AbortSignal, failureMessage = '云端任务失败，请重试。'): Promise<CloudJobStatus> {
  for (let attempt = 0; attempt < MAX_CLOUD_JOB_POLLS; attempt += 1) {
    if (signal?.aborted) throw abortError();
    const job = await cloudApi<CloudJobStatus>(`/api/jobs/${encodeURIComponent(jobID)}`, { signal });
    if (job.status === 'SUCCEEDED') return job;
    if (JOB_TERMINAL.has(job.status)) throw new Error(job.error_message || failureMessage);
    await waitPollDelay(signal, cloudJobPollDelayMs(attempt));
  }
  throw new Error('云端任务处理超时，请稍后刷新查看。');
}

export async function deleteDeviceUpload(episodeID: number, signal?: AbortSignal): Promise<void> {
  requireCloudDevice();
  if (!Number.isSafeInteger(episodeID) || episodeID <= 0) {
    throw new Error('单集标识无效。');
  }
  await cloudApi(`/api/uploads/${episodeID}`, { method: 'DELETE', signal });
  cloudLibraryRuntime.unmarkUploadedEpisode(episodeID);
  cloudLibraryRuntime.removeCachedEpisode(episodeID);
  invalidateCloudEpisodeDetailAfterMutation(episodeID);
  notifyLibraryPatched();
}

export const deviceLibraryState = createLibraryStateClient({
  async setEpisodeState({ episodeID, field, value, expectedRevision }) {
    const isUploaded = cloudLibraryRuntime.isUploadedEpisode(episodeID);
    const { removed, rawState } = await persistCloudEpisodeState(
      { episodeID, field, value, isUploaded },
      (path, options) => cloudApi<Record<string, unknown>>(path, options),
    );
    if (removed) {
      if (isUploaded) cloudLibraryRuntime.unmarkUploadedEpisode(episodeID);
      cloudLibraryRuntime.removeCachedEpisode(episodeID);
      invalidateCloudEpisodeDetailAfterMutation(episodeID);
    } else {
      cloudLibraryRuntime.patchCachedEpisode(episodeID, rawState);
      patchCloudEpisodeDetailState(episodeID, rawState);
    }
    const state = mapCloudEpisodeUserState(episodeID, rawState, {
      revision: cloudEpisodeRevisions.bump(episodeID, expectedRevision),
    });
    notifyLibraryPatched();
    return { state };
  },
  async dismissInbox() {
    const result = await cloudApi<{ dismissed: number }>('/api/episodes/inbox/dismiss', { method: 'POST' });
    cloudLibraryRuntime.dismissCachedInbox();
    notifyLibraryPatched();
    return result;
  },
}, requireCloudDevice);

export const importDeviceFeed = createFeedImportClient({
  async importFeed({ requestID, url, limit, visibility }) {
    const youtube = isYouTubeUrl(url) ? await readYouTubeForCloud(url) : undefined;
    const queued = await cloudApi<{ job_id: string; status: string }>('/api/podcasts/import', {
      method: 'POST',
      body: { url, limit, visibility, ...(youtube ? { youtube } : {}) },
    });
    const completed = queued.status === 'SUCCEEDED'
      ? (queued as unknown as CloudJobStatus)
      : await pollCloudJob(queued.job_id, undefined, '无法导入 RSS，请重试。');
    const podcastID = Number(completed.result_podcast_id ?? completed.podcast_id ?? 0);
    if (!Number.isSafeInteger(podcastID) || podcastID <= 0) {
      throw new Error('云端导入未返回有效的播客标识。');
    }
    let episodeIDs: number[] = [];
    if (completed.result_episode_id && Number.isSafeInteger(completed.result_episode_id) && limit === 1) {
      episodeIDs = [completed.result_episode_id];
    } else {
      const episodes = await cloudApi<Array<{ id: number }>>(
        `/api/episodes?scope=catalog&podcast_id=${podcastID}&sort=newest&limit=${limit}`,
      );
      episodeIDs = Array.from(new Set(episodes.map(item => Number(item.id)).filter(id => Number.isSafeInteger(id) && id > 0)))
        .slice(0, limit);
    }
    if (!episodeIDs.length) {
      throw new Error('该订阅源暂时没有可导入的单集。');
    }
    notifyLibraryChanged();
    return { result: { schemaVersion: 1, requestID, podcastID, episodeIDs } };
  },
}, requireCloudDevice);

async function readYouTubeForCloud(url: string) {
  const videoID = youtubeVideoId(url);
  if (!videoID) {
    throw new Error('服务器暂不支持导入 YouTube 频道或播放列表，请粘贴单个视频链接。');
  }
  return await readYouTubeVideo(videoID);
}

function projectEpisodeReaderPayload(episodeID: number, detail: CloudEpisodeDetail) {
  const access = readCloudEpisodeAccess(detail);
  const baseEpisode = detail.episode ?? {};
  if (typeof detail.quality?.can_stream === 'boolean') {
    recordCloudEpisodeStreamability(episodeID, detail.quality.can_stream);
  }
  const hasUnlockedContent = !access.locked && Boolean(
    detail.quality?.workspace_ready || detail.quality?.has_corrected || detail.ai?.knowledge,
  );
  const flatEpisode = mapCloudEpisodeBridgeRow({
    ...baseEpisode,
    id: baseEpisode.id ?? episodeID,
    media: detail.media,
    starred: detail.state?.starred,
    completed: detail.state?.completed,
    is_read: detail.state?.is_read,
    in_library: detail.state?.in_library !== undefined ? Boolean(detail.state.in_library) || hasUnlockedContent : true,
    in_inbox: false,
    play_position_seconds: detail.state?.play_position_seconds,
    workspace_ready: hasUnlockedContent,
    has_corrected: !access.locked && Boolean(detail.quality?.has_corrected),
  });
  if (flatEpisode.audioOrigin === 'imported') {
    cloudLibraryRuntime.recordUploadedRows([flatEpisode]);
  }
  const prev = detail.navigation?.previous;
  const next = detail.navigation?.next;
  const cleanPrev = prev && Number.isSafeInteger(prev.id) && prev.id > 0 && prev.id !== episodeID
    ? { id: prev.id, title: String(prev.title ?? '') }
    : null;
  const cleanNext = next && Number.isSafeInteger(next.id) && next.id > 0 && next.id !== episodeID && next.id !== cleanPrev?.id
    ? { id: next.id, title: String(next.title ?? '') }
    : null;
  const podcastID = Number(baseEpisode.podcast_id ?? 0);
  const seenRelated = new Set<number>([episodeID]);
  const related = (detail.related ?? []).flatMap(item => {
    const id = Number(item.id ?? 0);
    if (!Number.isSafeInteger(id) || id <= 0 || seenRelated.has(id)) return [];
    seenRelated.add(id);
    try {
      return [mapCloudEpisodeBridgeRow({
        ...item,
        podcast_id: Number(item.podcast_id ?? 0) > 0 ? item.podcast_id : podcastID,
      })];
    } catch {
      return [];
    }
  });
  return {
    schemaVersion: 1,
    episode: flatEpisode,
    navigation: { previous: cleanPrev, next: cleanNext },
    related,
  };
}

export function deriveEpisodeMetadataFromDetail(episodeID: number, detail: CloudEpisodeDetail): EpisodeMetadata | null {
  try {
    return readEpisodeResponse(projectEpisodeReaderPayload(episodeID, detail), episodeID);
  } catch {
    return null;
  }
}

export const readDeviceEpisode = createEpisodeReader({
  async getEpisode({ episodeID }) {
    const detail: CloudEpisodeDetail = await fetchCloudEpisodeDetail(episodeID);
    return projectEpisodeReaderPayload(episodeID, detail);
  },
}, requireCloudDevice);

type CloudCreditsResponse = {
  recent_transactions?: Array<{
    action_type?: string;
    reference_id?: string | null;
  }>;
};

function extractUnlockedEpisodeIDs(credits: CloudCreditsResponse | null | undefined): number[] {
  const rows = Array.isArray(credits?.recent_transactions) ? credits.recent_transactions : [];
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const action = row.action_type;
    if (action !== 'read_unlock' && action !== 'transcribe_process') continue;
    const ref = typeof row.reference_id === 'string' ? row.reference_id : '';
    const match = /^episode:(\d+):(?:unlock|asr:)/.exec(ref);
    if (!match) continue;
    const id = Number(match[1]);
    if (Number.isSafeInteger(id) && id > 0 && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

const PAGE_FETCH_LIMIT = 500;
const MAX_PAGINATED_EPISODES = 2500;

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  if (!items.length) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const count = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (nextIndex < items.length) {
        const current = nextIndex++;
        results[current] = await worker(items[current]);
      }
    }),
  );
  return results;
}

async function fetchPaginatedEpisodes(
  basePath: string,
  signal?: AbortSignal,
  cap = MAX_PAGINATED_EPISODES,
): Promise<unknown[]> {
  const all: unknown[] = [];
  const separator = basePath.includes('?') ? '&' : '?';
  for (let offset = 0; offset < cap; offset += PAGE_FETCH_LIMIT) {
    signal?.throwIfAborted();
    const limit = Math.min(PAGE_FETCH_LIMIT, cap - offset);
    const page = await cloudApi<unknown[]>(`${basePath}${separator}limit=${limit}&offset=${offset}`, { signal });
    if (!Array.isArray(page) || page.length === 0) break;
    all.push(...page);
    if (page.length < limit) break;
  }
  return all;
}

function isProcessedOrUnlockedRow(
  row: Record<string, unknown>,
  knownUnlockedIDs: Set<number>,
): boolean {
  const id = Number(row.id ?? 0);
  return (
    knownUnlockedIDs.has(id)
    || Boolean(row.workspace_ready)
    || Boolean(row.has_corrected)
    || row.transcript_status === 'succeeded'
    || row.processed_at != null
    || row.processing_status === 'SEARCHABLE'
  );
}

const MAX_MISSING_UNLOCKED_HYDRATION = 24;

async function scanUnlockedAndProcessedRows(signal?: AbortSignal): Promise<Array<Record<string, unknown>>> {
  const [
    processRows,
    allLibraryRows,
    uploadRows,
    credits,
    aiRuns,
    jobs,
    publicSamples,
  ] = await Promise.all([
    cloudLibraryRuntime.readPartitionRows(
      'process',
      () => fetchPaginatedEpisodes('/api/episodes?state=process&sort=newest', signal),
      { signal },
    ).catch(() => []),
    cloudLibraryRuntime.readPartitionRows(
      'all',
      () => fetchPaginatedEpisodes('/api/episodes?sort=newest', signal),
      { signal },
    ).catch(() => []),
    cloudLibraryRuntime.readPartitionRows(
      'uploads',
      () => fetchPaginatedEpisodes('/api/episodes?state=uploads&sort=newest', signal),
      { signal },
    ).catch(() => []),
    cloudApi<CloudCreditsResponse>('/api/user/credits', { signal }).catch(() => null),
    cloudApi<Array<{ episode_id?: number | null; status?: string }>>('/api/ai/runs?limit=200', { signal }).catch(() => []),
    cloudApi<Array<{ episode_id?: number | null; status?: string }>>('/api/jobs', { signal }).catch(() => []),
    cloudApi<unknown[]>('/api/public/samples', { signal }).catch(() => []),
  ]);

  cloudLibraryRuntime.recordUploadedRows(uploadRows);

  const knownUnlockedIDs = new Set<number>(extractUnlockedEpisodeIDs(credits));
  for (const run of Array.isArray(aiRuns) ? aiRuns : []) {
    const id = Number(run?.episode_id ?? 0);
    if (run?.status === 'SUCCEEDED' && Number.isSafeInteger(id) && id > 0) knownUnlockedIDs.add(id);
  }
  for (const job of Array.isArray(jobs) ? jobs : []) {
    const id = Number(job?.episode_id ?? 0);
    if (job?.status === 'SUCCEEDED' && Number.isSafeInteger(id) && id > 0) knownUnlockedIDs.add(id);
  }
  for (const sample of Array.isArray(publicSamples) ? publicSamples : []) {
    if (sample && typeof sample === 'object') {
      const id = Number((sample as Record<string, unknown>).id ?? 0);
      if (Number.isSafeInteger(id) && id > 0) knownUnlockedIDs.add(id);
    }
  }

  const merged: Array<Record<string, unknown>> = [];
  const seen = new Set<number>();

  const pushRow = (raw: unknown, forceReady = false) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const row = raw as Record<string, unknown>;
    const id = Number(row.id ?? 0);
    if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) return;
    seen.add(id);
    const ready = forceReady
      || Boolean(row.workspace_ready)
      || row.transcript_status === 'succeeded'
      || Boolean(row.has_corrected)
      || row.processing_status === 'SEARCHABLE';
    merged.push({
      ...row,
      in_library: true,
      workspace_ready: ready,
      ...(ready ? { has_corrected: true } : {}),
    });
  };

  for (const item of processRows) pushRow(item, true);

  for (const sourceList of [
    allLibraryRows,
    uploadRows,
    publicSamples,
  ]) {
    if (!Array.isArray(sourceList)) continue;
    for (const item of sourceList) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const row = item as Record<string, unknown>;
      if (isProcessedOrUnlockedRow(row, knownUnlockedIDs)) {
        pushRow(row, true);
      }
    }
  }

  const missingUnlocked = Array.from(knownUnlockedIDs)
    .filter(id => !seen.has(id))
    .slice(0, MAX_MISSING_UNLOCKED_HYDRATION);
  if (missingUnlocked.length > 0) {
    const details = await mapWithConcurrency(
      missingUnlocked,
      4,
      id => fetchCloudEpisodeSummaryDetail(id, signal).catch(() => null),
    );
    for (const detail of details) {
      if (!detail || readCloudEpisodeAccess(detail).locked) continue;
      const hasContent = Boolean(
        detail.quality?.workspace_ready || detail.quality?.has_corrected || detail.ai?.knowledge,
      );
      if (!hasContent) continue;
      const base = detail.episode ?? {};
      pushRow({
        ...base,
        media: detail.media,
        starred: detail.state?.starred,
        completed: detail.state?.completed,
        is_read: detail.state?.is_read,
        in_library: true,
        play_position_seconds: detail.state?.play_position_seconds,
        workspace_ready: true,
        has_corrected: true,
      }, true);
    }
  }

  merged.sort((a, b) => {
    const timeA = Date.parse(String(a.published_at ?? '')) || 0;
    const timeB = Date.parse(String(b.published_at ?? '')) || 0;
    if (timeB !== timeA) return timeB - timeA;
    return Number(b.id ?? 0) - Number(a.id ?? 0);
  });

  return merged;
}

function mergeEpisodeRowLists(...lists: Array<unknown[]>): Array<Record<string, unknown>> {
  const merged: Array<Record<string, unknown>> = [];
  const seen = new Set<number>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const row = item as Record<string, unknown>;
      const id = Number(row.id ?? 0);
      if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) continue;
      seen.add(id);
      merged.push({ ...row, in_library: true });
    }
  }
  return merged;
}

function partitionCacheKey(partition: LibraryPartition, limit?: number): string {
  return limit !== undefined ? `${partition}:${limit}` : partition;
}

export function peekCachedDeviceEpisodes(
  partition: LibraryPartition = 'all',
  limit?: number,
): CatalogEpisode[] | null {
  const cap = limit ?? MAX_PAGINATED_EPISODES;
  const key = partitionCacheKey(partition, limit);
  const primaryRows = cloudLibraryRuntime.peekPartitionRows(key);
  if (!primaryRows) return null;

  try {
    if (partition === 'process' || partition === 'all') {
      const unlockedRows = cloudLibraryRuntime.peekUnlockedRows() ?? [];
      const combined = mergeEpisodeRowLists(primaryRows, unlockedRows).slice(0, cap);
      return mapCloudEpisodesSnapshot(combined);
    }
    return mapCloudEpisodesSnapshot(primaryRows.slice(0, cap));
  } catch {
    return null;
  }
}

export function peekCachedCatalogEpisode(episodeID: number): CatalogEpisode | null {
  if (!Number.isSafeInteger(episodeID) || episodeID <= 0) return null;
  try {
    const detail = peekCloudEpisodeDetail(episodeID);
    if (detail && detail.episode) {
      const access = readCloudEpisodeAccess(detail);
      const hasUnlockedContent = !access.locked && Boolean(
        detail.quality?.workspace_ready || detail.quality?.has_corrected || detail.ai?.knowledge,
      );
      const [mapped] = mapCloudEpisodesSnapshot([{
        ...detail.episode,
        id: detail.episode.id ?? episodeID,
        media: detail.media,
        starred: detail.state?.starred,
        completed: detail.state?.completed,
        is_read: detail.state?.is_read,
        in_library: detail.state?.in_library !== undefined ? Boolean(detail.state.in_library) || hasUnlockedContent : true,
        in_inbox: false,
        play_position_seconds: detail.state?.play_position_seconds,
        workspace_ready: hasUnlockedContent,
        has_corrected: !access.locked && Boolean(detail.quality?.has_corrected),
      }]);
      if (mapped) return mapped;
    }
    const row = cloudLibraryRuntime.peekEpisodeRow(episodeID);
    if (row) {
      const [mapped] = mapCloudEpisodesSnapshot([row]);
      return mapped ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

export async function listDeviceEpisodes(
  signal?: AbortSignal,
  partition: LibraryPartition = 'all',
  limit?: number,
): Promise<CatalogEpisode[]> {
  requireCloudDevice();
  const cap = limit ?? MAX_PAGINATED_EPISODES;
  const key = partitionCacheKey(partition, limit);
  const basePath = partition === 'all'
    ? '/api/episodes?sort=newest'
    : `/api/episodes?state=${encodeURIComponent(partition)}&sort=newest`;

  if (partition === 'process' || partition === 'all') {
    const [primaryRows, unlockedRows] = await Promise.all([
      cloudLibraryRuntime.readPartitionRows(key, () => fetchPaginatedEpisodes(basePath, undefined, cap), { signal }),
      cloudLibraryRuntime.readUnlockedRows({ signal }),
    ]);
    cloudLibraryRuntime.recordUploadedRows(primaryRows);
    const combined = mergeEpisodeRowLists(primaryRows, unlockedRows).slice(0, cap);
    return mapCloudEpisodesSnapshot(combined);
  }

  const rows = await cloudLibraryRuntime.readPartitionRows(
    key,
    () => fetchPaginatedEpisodes(basePath, undefined, cap),
    { signal },
  );
  cloudLibraryRuntime.recordUploadedRows(rows);
  return mapCloudEpisodesSnapshot(rows.slice(0, cap));
}

export async function refreshDeviceFeed(podcastID: number, signal?: AbortSignal) {
  requireCloudDevice();
  if (!Number.isSafeInteger(podcastID) || podcastID <= 0) throw new Error('播客标识无效。');
  try {
    const job = await cloudApi<{ job_id: string; status: string }>(`/api/podcasts/${podcastID}/catalog-refresh`, {
      method: 'POST',
      signal,
    });
    if (job.status !== 'SUCCEEDED') {
      await pollCloudJob(job.job_id, signal, '拉取最新节目失败，请重试。');
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new Error(presentCatalogRefreshError(error instanceof Error ? error.message : ''));
  }
  notifyPodcastCatalogRefreshed(podcastID);
  const detail = await cloudApi<{ episodes?: number }>(`/api/podcasts/${podcastID}`, { signal });
  clearCloudEpisodeDetailCache();
  notifyLibraryChanged();
  return readFeedResult({
    result: {
      podcastID,
      notModified: false,
      receivedEpisodes: Number.isFinite(Number(detail.episodes)) ? Number(detail.episodes) : 0,
      skippedItems: 0,
    },
  });
}

export async function refreshDeviceSubscriptions() {
  requireCloudDevice();
  try {
    const job = await cloudApi<{ job_id: string; status: string }>('/api/podcasts/refresh', { method: 'POST' });
    if (job.status !== 'SUCCEEDED') {
      await pollCloudJob(job.job_id, undefined, '刷新订阅失败，请重试。');
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new Error(
      presentCatalogRefreshError(
        error instanceof Error ? error.message : '',
        zh => zh,
        '刷新订阅失败，请重试。',
        'Could not refresh subscriptions. Please retry.',
      ),
    );
  }
  notifyPodcastCatalogRefreshed();
  const podcasts = await cloudApi<unknown[]>('/api/podcasts');
  clearCloudEpisodeDetailCache();
  notifyLibraryChanged();
  return readSubscriptionRefresh({ checked: podcasts.length, changed: 0, failed: 0 });
}

export async function previewDeviceFeed(url: string) {
  requireCloudDevice();
  const feedURL = normalizeFeedURL(url);
  const preview = await cloudApi<{ title: string; image_url: string | null }>('/api/podcasts/import-preview', {
    method: 'POST',
    body: { url: feedURL },
  });
  return readFeedPreview({ title: preview.title, imageURL: preview.image_url });
}

export async function shareDeviceEpisode(episodeID: number) {
  requireCloudDevice();
  if (!Number.isSafeInteger(episodeID) || episodeID <= 0) throw new Error('单集标识无效。');
  const detail = await fetchCloudEpisodeDetail(episodeID);
  const origin = activeCloudOrigin();
  const title = typeof detail.episode?.title === 'string' && detail.episode.title.trim()
    ? detail.episode.title.trim()
    : `Episode ${episodeID}`;
  const podcastTitle = typeof detail.episode?.podcast_title === 'string' ? detail.episode.podcast_title.trim() : '';
  const url = `${origin}/dashboard/episodes/${episodeID}`;
  const header = podcastTitle ? `${title} — ${podcastTitle}` : title;
  const completed = await cloudShareItem(`${header}\n${url}`, url);
  if (!completed) throw abortError();
}

export async function shareDeviceTextFile(text: string, fileName: string) {
  requireCloudDevice();
  const { completed } = await library.shareTextFile({ text, fileName });
  if (!completed) throw abortError();
}

export const deviceEpisodeExport: EpisodeExportPort = {
  exportFile: async (episodeID, kind) => {
    const completed = await cloudExportEpisode(episodeID, kind);
    if (!completed) throw abortError();
    return 'shared';
  },
  print: () => window.print(),
};

export const pickCloudAudioUpload = createAudioImporter({
  pickAudio: options => cloudPlugin.pickUploadAudio(options),
}, requireCloudDevice);
