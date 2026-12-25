import { activeCloudCacheScope, activeCloudScope } from '../cloud/cloud-client.ts';
import { mapCloudClip } from '../cloud/cloud-library-mappers.ts';
import {
  createPersistentCacheDriver,
  DEFAULT_STALE_MAX_AGE_MS,
  defaultPersistentCache,
  isValidCloudCacheScope,
  registerCloudScopeClearHandler,
} from '../cloud/cloud-persistent-cache.ts';
import type { DeviceClip } from './clip-client.ts';

export const CLIPS_CACHE_TTL_MS = 180_000;
const CLIPS_NAMESPACE = 'clips-list';
const MAX_CLIPS_CHARS = 240_000;

export function createCloudClipsCache(deps: {
  readScope: () => string | null;
  fetchClips: () => Promise<Array<Record<string, unknown>>>;
  persistent?: ReturnType<typeof createPersistentCacheDriver>;
  now?: () => number;
  ttlMs?: number;
}) {
  const persistent = deps.persistent ?? defaultPersistentCache;
  const now = deps.now ?? Date.now;
  const ttlMs = deps.ttlMs ?? CLIPS_CACHE_TTL_MS;

  let cache: {
    scope: string;
    list: DeviceClip[];
    byID: Map<string, DeviceClip>;
    expiresAt: number;
    stale: boolean;
  } | null = null;
  let inFlight: { scope: string; epoch: number; promise: Promise<{ list: DeviceClip[]; byID: Map<string, DeviceClip> }> } | null = null;
  let epoch = 0;

  function activeScope(): string {
    const scopeReader = deps.readScope === activeCloudScope ? activeCloudCacheScope : deps.readScope;
    return scopeReader() ?? 'none';
  }

  function hydrateFromStorage(scope: string): typeof cache {
    if (!isValidCloudCacheScope(scope)) return null;
    const stored = persistent.read<DeviceClip[]>({
      scope,
      namespace: CLIPS_NAMESPACE,
      key: 'all',
      maxAgeMs: DEFAULT_STALE_MAX_AGE_MS,
    });
    if (!stored || !Array.isArray(stored.data)) return null;
    const list = stored.data;
    const byID = new Map(list.map(clip => [clip.id, clip] as const));
    cache = {
      scope,
      list,
      byID,
      expiresAt: 0,
      stale: true,
    };
    return cache;
  }

  function startFetch(scope: string): Promise<{ list: DeviceClip[]; byID: Map<string, DeviceClip> }> {
    if (inFlight && inFlight.scope === scope) {
      return inFlight.promise;
    }
    const startEpoch = epoch;
    const promise = deps.fetchClips()
      .then(rows => {
        const list = (Array.isArray(rows) ? rows : []).map(mapCloudClip);
        const byID = new Map(list.map(clip => [clip.id, clip] as const));
        if (epoch === startEpoch && activeScope() === scope) {
          const timestamp = now();
          cache = { scope, list, byID, expiresAt: timestamp + ttlMs, stale: false };
          if (isValidCloudCacheScope(scope)) {
            persistent.write({
              scope,
              namespace: CLIPS_NAMESPACE,
              key: 'all',
              data: list,
              savedAt: timestamp,
              maxNamespaceEntries: 1,
              maxEntryChars: MAX_CLIPS_CHARS,
            });
          }
        }
        return { list, byID };
      })
      .finally(() => {
        if (inFlight?.promise === promise) {
          inFlight = null;
        }
      });
    inFlight = { scope, epoch: startEpoch, promise };
    return promise;
  }

  async function read(): Promise<{ list: DeviceClip[]; byID: Map<string, DeviceClip> }> {
    const scope = activeScope();
    const existing = cache && cache.scope === scope ? cache : hydrateFromStorage(scope);
    if (existing && existing.scope === scope) {
      if (!existing.stale && now() < existing.expiresAt) {
        return { list: existing.list, byID: existing.byID };
      }
      void startFetch(scope).catch(() => {});
      return { list: existing.list, byID: existing.byID };
    }
    return await startFetch(scope);
  }

  function warm(): void {
    const scope = activeScope();
    if (!isValidCloudCacheScope(scope)) return;
    const existing = cache && cache.scope === scope ? cache : hydrateFromStorage(scope);
    if (existing && !existing.stale && now() < existing.expiresAt) return;
    void startFetch(scope).catch(() => {});
  }

  function episodeIDForClip(clipID: string): number | null {
    const scope = activeScope();
    const existing = cache && cache.scope === scope ? cache : hydrateFromStorage(scope);
    const id = existing?.byID.get(clipID)?.episode_id;
    return id && Number.isSafeInteger(id) && id > 0 ? id : null;
  }

  function clear(options?: { memoryOnly?: boolean }): void {
    const scope = activeScope();
    epoch += 1;
    cache = null;
    inFlight = null;
    if (!options?.memoryOnly && isValidCloudCacheScope(scope)) {
      persistent.clearNamespace({ scope, namespace: CLIPS_NAMESPACE });
    }
  }

  return {
    read,
    warm,
    episodeIDForClip,
    clear,
  };
}

registerCloudScopeClearHandler(() => {
  // Module consumers clear their memory instances on scope wipe; storage is wiped centrally.
});
