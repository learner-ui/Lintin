import { activeCloudCacheScope, cloudApi } from './cloud-client.ts';
import { readEpisodeAccess, type EpisodeAccess } from './cloud-library-mappers.ts';
import { seedCloudAIProvidersFromDetail } from './cloud-provider-config.ts';
import {
  createPersistentCacheDriver,
  defaultPersistentCache,
  isValidCloudCacheScope,
  racePromiseWithAbort,
  registerCloudScopeClearHandler,
} from './cloud-persistent-cache.ts';

export type CloudHighlightItem = {
  id: number;
  episode_id: number;
  start_seconds: number;
  end_seconds: number;
  selected_text: string;
  note?: string | null;
  created_at: string;
};

export type CloudEpisodeDetail = {
  episode: Record<string, unknown>;
  title?: string;
  media?: Record<string, unknown>;
  transcript_markdown?: string;
  sections?: Array<Record<string, unknown>>;
  sentences?: Array<Record<string, unknown>>;
  segments?: Array<Record<string, unknown>>;
  insights?: Record<string, unknown>;
  ai?: {
    knowledge?: Record<string, unknown> | null;
    review?: Record<string, unknown> | null;
    cleanup?: Record<string, unknown> | null;
    settings?: Record<string, unknown>;
  };
  state?: Record<string, unknown>;
  highlights?: CloudHighlightItem[];
  clips?: Array<Record<string, unknown>>;
  navigation?: {
    previous?: { id: number; title: string } | null;
    next?: { id: number; title: string } | null;
  };
  related?: Array<Record<string, unknown>>;
  quality?: Record<string, unknown>;
  access?: { locked?: boolean; unlock_cost?: number; preview?: string | null };
};

export const DETAIL_CACHE_TTL_MS = 180_000;
export const DETAIL_SWR_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
export const MAX_PERSISTED_EPISODE_DETAILS = 15;
export const MAX_RAM_EPISODE_DETAILS = 4;
const EPISODE_DETAIL_NAMESPACE = 'episode-detail';
const MAX_EPISODE_DETAIL_CHARS = 280_000;

type CompactSentenceTuple = [number, number, string, string | null];

type PersistedEpisodeDetail = Omit<CloudEpisodeDetail, 'sentences' | 'segments' | 'sections' | 'transcript_markdown'> & {
  compactSentences?: CompactSentenceTuple[];
  sentences?: Array<Record<string, unknown>>;
  segments?: Array<Record<string, unknown>>;
  sections?: Array<Record<string, unknown>>;
  transcript_markdown?: string;
};

type DetailCacheEntry = {
  detail: CloudEpisodeDetail;
  scope: string;
  freshUntil: number;
  staleUntil: number;
  stale: boolean;
};

function abortError(): DOMException {
  return new DOMException('Cancelled', 'AbortError');
}

function serializeDetailForStorage(detail: CloudEpisodeDetail): PersistedEpisodeDetail {
  const hasSentences = Array.isArray(detail.sentences) && detail.sentences.length > 0;
  const compactSentences: CompactSentenceTuple[] | undefined = hasSentences
    ? detail.sentences!.flatMap(row => {
        if (!row || typeof row !== 'object') return [];
        const text = typeof row.text === 'string' ? row.text : '';
        if (!text) return [];
        const start = Number(row.start_seconds ?? row.start ?? 0);
        const end = Number(row.end_seconds ?? row.end ?? start);
        const speaker = typeof row.speaker === 'string' && row.speaker.trim() ? row.speaker.trim() : null;
        return [[
          Number.isFinite(start) && start >= 0 ? start : 0,
          Number.isFinite(end) && end >= 0 ? end : 0,
          text,
          speaker,
        ] as CompactSentenceTuple];
      })
    : undefined;

  let compactAI = detail.ai;
  if (detail.ai?.knowledge && typeof detail.ai.knowledge === 'object') {
    const k = detail.ai.knowledge;
    if (k.display_output && k.output) {
      const restKnowledge = { ...k };
      delete restKnowledge.output;
      compactAI = { ...detail.ai, knowledge: restKnowledge };
    }
  }

  const clone: PersistedEpisodeDetail = {
    episode: detail.episode,
    ...(detail.title !== undefined ? { title: detail.title } : {}),
    ...(detail.media !== undefined ? { media: detail.media } : {}),
    ...(detail.insights !== undefined ? { insights: detail.insights } : {}),
    ...(compactAI !== undefined ? { ai: compactAI } : {}),
    ...(detail.state !== undefined ? { state: detail.state } : {}),
    ...(detail.highlights !== undefined ? { highlights: detail.highlights } : {}),
    ...(detail.clips !== undefined ? { clips: detail.clips } : {}),
    ...(detail.navigation !== undefined ? { navigation: detail.navigation } : {}),
    ...(detail.related !== undefined ? { related: Array.isArray(detail.related) ? detail.related.slice(0, 12) : detail.related } : {}),
    ...(detail.quality !== undefined ? { quality: detail.quality } : {}),
    ...(detail.access !== undefined ? { access: detail.access } : {}),
  };

  if (compactSentences && compactSentences.length > 0) {
    clone.compactSentences = compactSentences;
  } else if (Array.isArray(detail.segments) && detail.segments.length > 0) {
    clone.segments = detail.segments;
  } else if (Array.isArray(detail.sections) && detail.sections.length > 0) {
    clone.sections = detail.sections;
  } else if (typeof detail.transcript_markdown === 'string' && detail.transcript_markdown) {
    clone.transcript_markdown = detail.transcript_markdown;
  }

  return clone;
}

function deserializeDetailFromStorage(stored: PersistedEpisodeDetail): CloudEpisodeDetail | null {
  if (!stored || typeof stored !== 'object' || !stored.episode || typeof stored.episode !== 'object') {
    return null;
  }
  const { compactSentences, ...rest } = stored;
  if (Array.isArray(compactSentences)) {
    return {
      ...rest,
      sentences: compactSentences.map(tuple => ({
        start_seconds: Number(tuple[0] ?? 0),
        end_seconds: Number(tuple[1] ?? 0),
        text: typeof tuple[2] === 'string' ? tuple[2] : '',
        ...(tuple[3] ? { speaker: tuple[3] } : {}),
      })),
    };
  }
  return rest;
}

let derivedCache = new WeakMap<CloudEpisodeDetail, Map<string, unknown>>();

export function getOrComputeEpisodeDerived<T>(
  detail: CloudEpisodeDetail,
  key: string,
  compute: () => T,
): T {
  let bucket = derivedCache.get(detail);
  if (!bucket) {
    bucket = new Map<string, unknown>();
    derivedCache.set(detail, bucket);
  }
  if (bucket.has(key)) {
    return bucket.get(key) as T;
  }
  const value = compute();
  bucket.set(key, value);
  return value;
}

export function createCloudEpisodeDetailStore(deps: {
  fetchDetail?: (episodeID: number) => Promise<CloudEpisodeDetail>;
  readScope?: () => string | null;
  persistent?: ReturnType<typeof createPersistentCacheDriver>;
  now?: () => number;
  ttlMs?: number;
  swrMaxAgeMs?: number;
  maxPersistedEntries?: number;
  maxRamEntries?: number;
} = {}) {
  const fetchDetail = deps.fetchDetail ?? (id => cloudApi<CloudEpisodeDetail>(`/api/episodes/${id}`));
  const readScope = deps.readScope ?? activeCloudCacheScope;
  const persistent = deps.persistent ?? defaultPersistentCache;
  const now = deps.now ?? Date.now;
  const ttlMs = deps.ttlMs ?? DETAIL_CACHE_TTL_MS;
  const swrMaxAgeMs = deps.swrMaxAgeMs ?? DETAIL_SWR_MAX_AGE_MS;
  const maxPersistedEntries = deps.maxPersistedEntries ?? MAX_PERSISTED_EPISODE_DETAILS;
  const maxRamEntries = deps.maxRamEntries ?? MAX_RAM_EPISODE_DETAILS;

  const inFlight = new Map<string, Promise<CloudEpisodeDetail>>();
  const cache = new Map<number, DetailCacheEntry>();
  const mutationEpochs = new Map<number, number>();

  function scopeKey(): string {
    return readScope() ?? 'none';
  }

  function touchRamEntry(episodeID: number, entry: DetailCacheEntry): void {
    cache.delete(episodeID);
    cache.set(episodeID, entry);
    while (cache.size > maxRamEntries) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = cache.get(oldestKey);
      if (oldest) derivedCache.delete(oldest.detail);
      cache.delete(oldestKey);
    }
  }

  function persistDetail(scope: string, episodeID: number, detail: CloudEpisodeDetail, savedAt: number): void {
    if (!isValidCloudCacheScope(scope)) return;
    persistent.write({
      scope,
      namespace: EPISODE_DETAIL_NAMESPACE,
      key: String(episodeID),
      data: serializeDetailForStorage(detail),
      savedAt,
      maxNamespaceEntries: maxPersistedEntries,
      maxEntryChars: MAX_EPISODE_DETAIL_CHARS,
    });
  }

  function hydratePersisted(scope: string, episodeID: number): DetailCacheEntry | null {
    if (!isValidCloudCacheScope(scope)) return null;
    const stored = persistent.read<PersistedEpisodeDetail>({
      scope,
      namespace: EPISODE_DETAIL_NAMESPACE,
      key: String(episodeID),
      maxAgeMs: swrMaxAgeMs,
    });
    if (!stored) return null;
    const detail = deserializeDetailFromStorage(stored.data);
    if (!detail) return null;
    const entry: DetailCacheEntry = {
      detail,
      scope,
      freshUntil: 0,
      staleUntil: stored.savedAt + swrMaxAgeMs,
      stale: true,
    };
    touchRamEntry(episodeID, entry);
    return entry;
  }

  function evictEntry(episodeID: number, removePersisted = true): void {
    const existing = cache.get(episodeID);
    if (existing) {
      derivedCache.delete(existing.detail);
      cache.delete(episodeID);
    }
    if (removePersisted) {
      const scope = scopeKey();
      if (isValidCloudCacheScope(scope)) {
        persistent.remove({ scope, namespace: EPISODE_DETAIL_NAMESPACE, key: String(episodeID) });
      }
    }
  }

  function invalidate(episodeID: number): void {
    evictEntry(episodeID, true);
  }

  function invalidateAfterMutation(episodeID: number): void {
    mutationEpochs.set(episodeID, (mutationEpochs.get(episodeID) ?? 0) + 1);
    evictEntry(episodeID, true);
    const key = `${scopeKey()}:${episodeID}`;
    inFlight.delete(key);
  }

  function patchState(episodeID: number, statePatch: Record<string, unknown>): void {
    const scope = scopeKey();
    const existing = cache.get(episodeID) ?? hydratePersisted(scope, episodeID);
    if (!existing || existing.scope !== scope) return;

    mutationEpochs.set(episodeID, (mutationEpochs.get(episodeID) ?? 0) + 1);
    inFlight.delete(`${scope}:${episodeID}`);

    const previousDetail = existing.detail;
    const nextDetail: CloudEpisodeDetail = {
      ...previousDetail,
      state: {
        ...(previousDetail.state ?? {}),
        ...statePatch,
      },
    };
    const existingDerived = derivedCache.get(previousDetail);
    if (existingDerived) {
      derivedCache.set(nextDetail, existingDerived);
      derivedCache.delete(previousDetail);
    }
    const timestamp = now();
    touchRamEntry(episodeID, {
      detail: nextDetail,
      scope,
      freshUntil: existing.freshUntil > timestamp ? existing.freshUntil : timestamp + ttlMs,
      staleUntil: timestamp + swrMaxAgeMs,
      stale: existing.stale,
    });
    persistDetail(scope, episodeID, nextDetail, timestamp);
  }

  function clear(options?: { memoryOnly?: boolean }): void {
    const scope = scopeKey();
    cache.clear();
    inFlight.clear();
    mutationEpochs.clear();
    derivedCache = new WeakMap<CloudEpisodeDetail, Map<string, unknown>>();
    if (!options?.memoryOnly && isValidCloudCacheScope(scope)) {
      persistent.clearNamespace({ scope, namespace: EPISODE_DETAIL_NAMESPACE });
    }
  }

  function startFetch(episodeID: number, scope: string): Promise<CloudEpisodeDetail> {
    const key = `${scope}:${episodeID}`;
    const existing = inFlight.get(key);
    if (existing) return existing;

    const epochAtStart = mutationEpochs.get(episodeID) ?? 0;
    const pending = fetchDetail(episodeID)
      .then(detail => {
        if ((mutationEpochs.get(episodeID) ?? 0) === epochAtStart && scopeKey() === scope) {
          const timestamp = now();
          const prev = cache.get(episodeID);
          if (prev && prev.detail !== detail) {
            derivedCache.delete(prev.detail);
          }
          touchRamEntry(episodeID, {
            detail,
            scope,
            freshUntil: timestamp + ttlMs,
            staleUntil: timestamp + swrMaxAgeMs,
            stale: false,
          });
          persistDetail(scope, episodeID, detail, timestamp);
          seedCloudAIProvidersFromDetail(detail);
        }
        return detail;
      })
      .finally(() => {
        if (inFlight.get(key) === pending) {
          inFlight.delete(key);
        }
      });

    inFlight.set(key, pending);
    return pending;
  }

  function peek(episodeID: number): CloudEpisodeDetail | null {
    if (!Number.isSafeInteger(episodeID) || episodeID <= 0) return null;
    const scope = scopeKey();
    const timestamp = now();
    const cached = cache.get(episodeID);
    if (cached && cached.scope === scope && timestamp < cached.staleUntil) {
      return cached.detail;
    }
    if (cached) evictEntry(episodeID, false);
    const hydrated = hydratePersisted(scope, episodeID);
    return hydrated ? hydrated.detail : null;
  }

  function warm(episodeID: number): void {
    if (!Number.isSafeInteger(episodeID) || episodeID <= 0) return;
    const scope = scopeKey();
    if (!isValidCloudCacheScope(scope)) return;
    const timestamp = now();
    const cached = cache.get(episodeID) ?? hydratePersisted(scope, episodeID);
    if (cached && cached.scope === scope && !cached.stale && timestamp < cached.freshUntil) {
      return;
    }
    void startFetch(episodeID, scope).catch(() => {});
  }

  async function fetch(
    episodeID: number,
    options?: { signal?: AbortSignal; force?: boolean },
  ): Promise<CloudEpisodeDetail> {
    if (!Number.isSafeInteger(episodeID) || episodeID <= 0) {
      throw new Error('单集标识无效。');
    }
    if (options?.signal?.aborted) throw abortError();
    if (options?.force) invalidate(episodeID);

    const scope = scopeKey();
    const timestamp = now();
    let cached = cache.get(episodeID);
    if (cached && cached.scope !== scope) {
      evictEntry(episodeID, false);
      cached = undefined;
    }
    if (!cached) {
      cached = hydratePersisted(scope, episodeID) ?? undefined;
    }
    if (cached && cached.scope === scope) {
      if (!cached.stale && timestamp < cached.freshUntil) {
        return cached.detail;
      }
      if (timestamp < cached.staleUntil) {
        void startFetch(episodeID, scope).catch(() => {});
        return cached.detail;
      }
      evictEntry(episodeID, true);
    }

    return await racePromiseWithAbort(startFetch(episodeID, scope), options?.signal);
  }

  return {
    fetch,
    peek,
    warm,
    patchState,
    invalidate,
    invalidateAfterMutation,
    clear,
    ramSize: () => cache.size,
  };
}

const defaultStore = createCloudEpisodeDetailStore();
registerCloudScopeClearHandler(() => {
  defaultStore.clear({ memoryOnly: true });
});

export function invalidateCloudEpisodeDetail(episodeID: number): void {
  defaultStore.invalidate(episodeID);
}

export function invalidateCloudEpisodeDetailAfterMutation(episodeID: number): void {
  defaultStore.invalidateAfterMutation(episodeID);
}

export function patchCloudEpisodeDetailState(episodeID: number, statePatch: Record<string, unknown>): void {
  defaultStore.patchState(episodeID, statePatch);
}

export function clearCloudEpisodeDetailCache(options?: { memoryOnly?: boolean }): void {
  defaultStore.clear(options);
}

export function peekCloudEpisodeDetail(episodeID: number): CloudEpisodeDetail | null {
  return defaultStore.peek(episodeID);
}

export function warmCloudEpisodeDetail(episodeID: number): void {
  defaultStore.warm(episodeID);
}

export async function fetchCloudEpisodeDetail(
  episodeID: number,
  options?: { signal?: AbortSignal; force?: boolean },
): Promise<CloudEpisodeDetail> {
  return await defaultStore.fetch(episodeID, options);
}

export async function fetchCloudEpisodeSummaryDetail(
  episodeID: number,
  signal?: AbortSignal,
): Promise<CloudEpisodeDetail> {
  const existing = defaultStore.peek(episodeID);
  if (existing) return existing;
  return await cloudApi<CloudEpisodeDetail>(`/api/episodes/${episodeID}?include_related=false`, { signal });
}

export function readCloudEpisodeAccess(detail: CloudEpisodeDetail): EpisodeAccess {
  return readEpisodeAccess(detail);
}

export function readCloudSavedHighlights(detail: CloudEpisodeDetail): CloudHighlightItem[] {
  if (!Array.isArray(detail.highlights)) return [];
  return detail.highlights.filter(item => (
    item
    && typeof item === 'object'
    && Number.isSafeInteger(item.id)
    && item.id > 0
    && typeof item.selected_text === 'string'
  ));
}

export async function unlockCloudEpisode(episodeID: number): Promise<void> {
  if (!Number.isSafeInteger(episodeID) || episodeID <= 0) {
    throw new Error('单集标识无效。');
  }
  const result = await cloudApi<{ credits?: unknown }>(`/api/episodes/${episodeID}/unlock`, { method: 'POST' });
  defaultStore.invalidateAfterMutation(episodeID);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pnlab:credits-updated', { detail: result }));
  }
}

export async function deleteCloudHighlight(highlightID: number, episodeID: number): Promise<void> {
  if (!Number.isSafeInteger(highlightID) || highlightID <= 0) {
    throw new Error('高亮标识无效。');
  }
  await cloudApi(`/api/highlights/${highlightID}`, { method: 'DELETE' });
  defaultStore.invalidateAfterMutation(episodeID);
}
