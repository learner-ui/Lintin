import {
  createPersistentCacheDriver,
  DEFAULT_STALE_MAX_AGE_MS,
  defaultPersistentCache,
  isValidCloudCacheScope,
  racePromiseWithAbort,
} from '../cloud/cloud-persistent-cache.ts';
import type { LibraryStateField } from './library-user-state.ts';

export const UNLOCKED_CACHE_TTL_MS = 180_000;
export const LIBRARY_NOTIFY_DEBOUNCE_MS = 80;

const UNLOCKED_NAMESPACE = 'library-unlocked';
const PARTITIONS_NAMESPACE = 'library-partitions';
const MAX_PERSISTED_ROWS = 500;
const MAX_ROWS_CHARS = 240_000;

const API_STATE_FIELD: Record<LibraryStateField, string> = {
  starred: 'starred',
  completed: 'completed',
  isRead: 'is_read',
  inLibrary: 'in_library',
};

const COMPACT_ROW_KEYS = [
  'id',
  'podcast_id',
  'podcastID',
  'title',
  'podcast_title',
  'episode_image_url',
  'artwork_url',
  'podcast_image_url',
  'published_at',
  'duration_seconds',
  'episode_url',
  'webpage_url',
  'play_position_seconds',
  'last_played_at',
  'import_source_type',
  'audio_status',
  'remote_audio_url',
  'enclosure_url',
  'transcript_status',
  'has_corrected',
  'workspace_ready',
  'processing_status',
  'processed_at',
  'starred',
  'completed',
  'is_read',
  'in_library',
  'in_inbox',
  'media',
] as const;

function compactRowForStorage(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of COMPACT_ROW_KEYS) {
    if (row[key] !== undefined) {
      out[key] = row[key];
    }
  }
  if (typeof row.description === 'string' && row.description) {
    out.description = row.description.length > 320 ? row.description.slice(0, 320) : row.description;
  }
  return out;
}

function compactRowsForStorage(rows: ReadonlyArray<Record<string, unknown>>): Array<Record<string, unknown>> {
  return rows.slice(0, MAX_PERSISTED_ROWS).map(compactRowForStorage);
}

export function isCloudAdminUser(
  user: { role?: string | null; id?: number | null } | null | undefined,
): boolean {
  return user?.role === 'admin';
}

export function collectPodcastIDsWithEpisodes(list: unknown, into: Set<number>): void {
  if (!Array.isArray(list)) return;
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    if ('episode_count' in raw || 'episodes' in raw) {
      const count = Number(raw.episode_count ?? raw.episodes ?? 0);
      if (!Number.isFinite(count) || count <= 0) continue;
    }
    const pid = Number(raw.podcast_id ?? raw.id ?? 0);
    if (Number.isSafeInteger(pid) && pid > 0) into.add(pid);
  }
}

export function collectPublicFeedPodcastIDs(feeds: unknown, into: Set<number>): void {
  if (!Array.isArray(feeds)) return;
  for (const item of feeds) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    const pid = Number(raw.podcast_id ?? 0);
    if (Number.isSafeInteger(pid) && pid > 0) into.add(pid);
  }
}

export type SeedLibraryRows = {
  partition: 'all' | 'process';
  rows: unknown[];
};

function rowsSignature(rows: ReadonlyArray<Record<string, unknown>>): string {
  return rows
    .map(row => [
      Number(row.id ?? 0),
      row.workspace_ready ? 1 : 0,
      row.has_corrected ? 1 : 0,
      row.starred ? 1 : 0,
      row.completed ? 1 : 0,
      row.is_read ? 1 : 0,
      row.in_inbox ? 1 : 0,
    ].join(':'))
    .join(',');
}

type RowsCacheEntry = {
  scope: string;
  rows: Array<Record<string, unknown>>;
  expiresAt: number;
  stale: boolean;
  signature: string;
};

export function createCloudLibraryRuntime(deps: {
  readScope: () => string | null;
  scanRows: (options: { signal?: AbortSignal; seedRows?: SeedLibraryRows }) => Promise<Array<Record<string, unknown>>>;
  persistent?: ReturnType<typeof createPersistentCacheDriver>;
  now?: () => number;
  ttlMs?: number;
  debounceMs?: number;
}) {
  const persistent = deps.persistent ?? defaultPersistentCache;
  const now = deps.now ?? Date.now;
  const ttlMs = deps.ttlMs ?? UNLOCKED_CACHE_TTL_MS;
  const debounceMs = deps.debounceMs ?? LIBRARY_NOTIFY_DEBOUNCE_MS;

  const listeners = new Set<() => void>();
  const uploadedEpisodeIDs = new Set<number>();
  const partitionCaches = new Map<string, RowsCacheEntry>();
  const partitionInFlight = new Map<string, { scope: string; generation: number; promise: Promise<Array<Record<string, unknown>>> }>();

  let cache: RowsCacheEntry | null = null;

  let inFlight: {
    scope: string;
    generation: number;
    promise: Promise<Array<Record<string, unknown>>>;
  } | null = null;

  let generation = 0;
  let notifyTimer: ReturnType<typeof setTimeout> | null = null;

  function activeScopeKey(): string {
    return deps.readScope() ?? 'none';
  }

  function scopedPartitionKey(scope: string, partitionKey: string): string {
    return `${scope}::${partitionKey}`;
  }

  function emitListenersImmediate(): void {
    if (notifyTimer !== null) {
      clearTimeout(notifyTimer);
      notifyTimer = null;
    }
    listeners.forEach(listener => listener());
  }

  function scheduleListeners(): void {
    if (debounceMs <= 0) {
      emitListenersImmediate();
      return;
    }
    if (notifyTimer !== null) return;
    notifyTimer = setTimeout(() => {
      notifyTimer = null;
      listeners.forEach(listener => listener());
    }, debounceMs);
  }

  function recordUploadedRows(rows: unknown): void {
    if (!Array.isArray(rows)) return;
    for (const item of rows) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const row = item as Record<string, unknown>;
      const id = Number(row.id ?? 0);
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      if (row.import_source_type === 'local_upload' || row.audioOrigin === 'imported') {
        uploadedEpisodeIDs.add(id);
      }
    }
  }

  function persistUnlocked(scope: string, rows: ReadonlyArray<Record<string, unknown>>, savedAt: number): void {
    if (!isValidCloudCacheScope(scope)) return;
    persistent.write({
      scope,
      namespace: UNLOCKED_NAMESPACE,
      key: 'rows',
      data: compactRowsForStorage(rows),
      savedAt,
      maxNamespaceEntries: 1,
      maxEntryChars: MAX_ROWS_CHARS,
    });
  }

  function hydrateUnlocked(scope: string): RowsCacheEntry | null {
    if (!isValidCloudCacheScope(scope)) return null;
    const stored = persistent.read<Array<Record<string, unknown>>>({
      scope,
      namespace: UNLOCKED_NAMESPACE,
      key: 'rows',
      maxAgeMs: DEFAULT_STALE_MAX_AGE_MS,
    });
    if (!stored || !Array.isArray(stored.data)) return null;
    recordUploadedRows(stored.data);
    const entry: RowsCacheEntry = {
      scope,
      rows: stored.data,
      expiresAt: 0,
      stale: true,
      signature: rowsSignature(stored.data),
    };
    cache = entry;
    return entry;
  }

  function persistPartition(scope: string, partitionKey: string, rows: ReadonlyArray<Record<string, unknown>>, savedAt: number): void {
    if (!isValidCloudCacheScope(scope)) return;
    persistent.write({
      scope,
      namespace: PARTITIONS_NAMESPACE,
      key: partitionKey,
      data: compactRowsForStorage(rows),
      savedAt,
      maxNamespaceEntries: 12,
      maxEntryChars: MAX_ROWS_CHARS,
    });
  }

  function hydratePartition(scope: string, partitionKey: string): RowsCacheEntry | null {
    if (!isValidCloudCacheScope(scope)) return null;
    const stored = persistent.read<Array<Record<string, unknown>>>({
      scope,
      namespace: PARTITIONS_NAMESPACE,
      key: partitionKey,
      maxAgeMs: DEFAULT_STALE_MAX_AGE_MS,
    });
    if (!stored || !Array.isArray(stored.data)) return null;
    recordUploadedRows(stored.data);
    const entry: RowsCacheEntry = {
      scope,
      rows: stored.data,
      expiresAt: 0,
      stale: true,
      signature: rowsSignature(stored.data),
    };
    partitionCaches.set(scopedPartitionKey(scope, partitionKey), entry);
    return entry;
  }

  function startScan(scope: string, seedRows?: SeedLibraryRows): Promise<Array<Record<string, unknown>>> {
    if (inFlight && inFlight.scope === scope) {
      return inFlight.promise;
    }
    const scanGen = generation;
    const prevSignature = cache && cache.scope === scope ? cache.signature : null;
    const hadStaleCache = Boolean(cache && cache.scope === scope);

    const promise = deps.scanRows({ seedRows })
      .then(rows => {
        recordUploadedRows(rows);
        if (activeScopeKey() === scope) {
          const timestamp = now();
          const nextSig = rowsSignature(rows);
          const stillFreshGen = generation === scanGen;
          cache = {
            scope,
            rows,
            expiresAt: timestamp + ttlMs,
            stale: !stillFreshGen,
            signature: nextSig,
          };
          persistUnlocked(scope, rows, timestamp);
          if (hadStaleCache && prevSignature !== null && prevSignature !== nextSig) {
            scheduleListeners();
          }
        }
        return rows;
      })
      .finally(() => {
        if (inFlight?.promise === promise) {
          inFlight = null;
        }
      });

    inFlight = { scope, generation: scanGen, promise };
    return promise;
  }

  function peekUnlockedRows(): Array<Record<string, unknown>> | null {
    const scope = activeScopeKey();
    if (cache && cache.scope === scope) return cache.rows;
    const hydrated = hydrateUnlocked(scope);
    return hydrated ? hydrated.rows : null;
  }

  async function readUnlockedRows(options?: {
    signal?: AbortSignal;
    seedRows?: SeedLibraryRows;
  }): Promise<Array<Record<string, unknown>>> {
    options?.signal?.throwIfAborted();
    const scope = activeScopeKey();
    const existing = cache && cache.scope === scope ? cache : hydrateUnlocked(scope);

    if (existing && existing.scope === scope) {
      const fresh = !existing.stale && now() < existing.expiresAt;
      if (fresh) {
        return existing.rows;
      }
      void startScan(scope, options?.seedRows).catch(() => {});
      return existing.rows;
    }

    return await racePromiseWithAbort(startScan(scope, options?.seedRows), options?.signal);
  }

  function startPartitionFetch(
    scope: string,
    partitionKey: string,
    fetcher: () => Promise<unknown[]>,
  ): Promise<Array<Record<string, unknown>>> {
    const fullKey = scopedPartitionKey(scope, partitionKey);
    const running = partitionInFlight.get(fullKey);
    if (running && running.scope === scope) {
      return running.promise;
    }

    const fetchGen = generation;
    const current = partitionCaches.get(fullKey);
    const prevSignature = current && current.scope === scope ? current.signature : null;
    const hadStaleCache = Boolean(current && current.scope === scope);

    const promise = fetcher()
      .then(rawList => {
        const rows = (Array.isArray(rawList) ? rawList : []).filter(
          (item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)),
        );
        recordUploadedRows(rows);
        if (activeScopeKey() === scope) {
          const timestamp = now();
          const nextSig = rowsSignature(rows);
          const stillFreshGen = generation === fetchGen;
          partitionCaches.set(fullKey, {
            scope,
            rows,
            expiresAt: timestamp + ttlMs,
            stale: !stillFreshGen,
            signature: nextSig,
          });
          persistPartition(scope, partitionKey, rows, timestamp);
          if (hadStaleCache && prevSignature !== null && prevSignature !== nextSig) {
            scheduleListeners();
          }
        }
        return rows;
      })
      .finally(() => {
        if (partitionInFlight.get(fullKey)?.promise === promise) {
          partitionInFlight.delete(fullKey);
        }
      });

    partitionInFlight.set(fullKey, { scope, generation: fetchGen, promise });
    return promise;
  }

  function peekPartitionRows(partitionKey: string): Array<Record<string, unknown>> | null {
    const scope = activeScopeKey();
    const fullKey = scopedPartitionKey(scope, partitionKey);
    const existing = partitionCaches.get(fullKey) ?? hydratePartition(scope, partitionKey);
    return existing && existing.scope === scope ? existing.rows : null;
  }

  async function readPartitionRows(
    partitionKey: string,
    fetcher: () => Promise<unknown[]>,
    options?: { signal?: AbortSignal },
  ): Promise<Array<Record<string, unknown>>> {
    options?.signal?.throwIfAborted();
    const scope = activeScopeKey();
    const fullKey = scopedPartitionKey(scope, partitionKey);
    const existing = partitionCaches.get(fullKey) ?? hydratePartition(scope, partitionKey);

    if (existing && existing.scope === scope) {
      const fresh = !existing.stale && now() < existing.expiresAt;
      if (fresh) {
        return existing.rows;
      }
      void startPartitionFetch(scope, partitionKey, fetcher).catch(() => {});
      return existing.rows;
    }

    return await racePromiseWithAbort(startPartitionFetch(scope, partitionKey, fetcher), options?.signal);
  }

  function findKnownEpisodeRow(scope: string, episodeID: number): Record<string, unknown> | null {
    if (cache && cache.scope === scope) {
      const found = cache.rows.find(row => Number(row.id ?? 0) === episodeID);
      if (found) return found;
    }
    const prefix = `${scope}::`;
    for (const [fullKey, entry] of partitionCaches.entries()) {
      if (!fullKey.startsWith(prefix)) continue;
      const found = entry.rows.find(row => Number(row.id ?? 0) === episodeID);
      if (found) return found;
    }
    return null;
  }

  function peekEpisodeRow(episodeID: number): Record<string, unknown> | null {
    if (!Number.isSafeInteger(episodeID) || episodeID <= 0) return null;
    const scope = activeScopeKey();
    const inMemory = findKnownEpisodeRow(scope, episodeID);
    if (inMemory) return inMemory;
    const unlocked = hydrateUnlocked(scope);
    const fromUnlocked = unlocked?.rows.find(row => Number(row.id ?? 0) === episodeID);
    if (fromUnlocked) return fromUnlocked;
    for (const key of ['all', 'inbox', 'history', 'starred', 'process']) {
      const hydrated = hydratePartition(scope, key);
      const found = hydrated?.rows.find(row => Number(row.id ?? 0) === episodeID);
      if (found) return found;
    }
    return null;
  }

  function patchCachedEpisode(episodeID: number, patch: Record<string, unknown>): void {
    const scope = activeScopeKey();
    const timestamp = now();
    const baseRow = findKnownEpisodeRow(scope, episodeID);

    if (cache && cache.scope === scope) {
      let changed = false;
      const nextRows = cache.rows.map(row => {
        if (Number(row.id ?? 0) !== episodeID) return row;
        changed = true;
        return { ...row, ...patch };
      });
      if (changed) {
        cache = { ...cache, rows: nextRows, signature: rowsSignature(nextRows) };
        persistUnlocked(scope, nextRows, timestamp);
      }
    }

    const prefix = `${scope}::`;
    for (const [fullKey, entry] of Array.from(partitionCaches.entries())) {
      if (!fullKey.startsWith(prefix)) continue;
      const partitionKey = fullKey.slice(prefix.length);
      const partitionBase = partitionKey.split(':')[0];

      let nextRows = entry.rows.map(row => (
        Number(row.id ?? 0) === episodeID ? { ...row, ...patch } : row
      ));

      if (partitionBase === 'starred') {
        if (patch.starred === false) {
          nextRows = nextRows.filter(row => Number(row.id ?? 0) !== episodeID);
        } else if (patch.starred === true && baseRow && !nextRows.some(row => Number(row.id ?? 0) === episodeID)) {
          nextRows = [{ ...baseRow, ...patch, starred: true }, ...nextRows];
        }
      } else if (partitionBase === 'inbox') {
        if (patch.completed === true || patch.in_inbox === false) {
          nextRows = nextRows.filter(row => Number(row.id ?? 0) !== episodeID);
        }
      } else if (partitionBase === 'read') {
        if (patch.is_read === false) {
          nextRows = nextRows.filter(row => Number(row.id ?? 0) !== episodeID);
        } else if (patch.is_read === true && baseRow && !nextRows.some(row => Number(row.id ?? 0) === episodeID)) {
          nextRows = [{ ...baseRow, ...patch, is_read: true }, ...nextRows];
        }
      }

      const nextSig = rowsSignature(nextRows);
      if (nextSig !== entry.signature || nextRows.length !== entry.rows.length) {
        partitionCaches.set(fullKey, {
          ...entry,
          rows: nextRows,
          signature: nextSig,
        });
        persistPartition(scope, partitionKey, nextRows, timestamp);
      }
    }
  }

  function sortEpisodeRowsNewestFirst(rows: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
    return rows.slice().sort((a, b) => {
      const timeA = Date.parse(String(a.published_at ?? '')) || 0;
      const timeB = Date.parse(String(b.published_at ?? '')) || 0;
      if (timeB !== timeA) return timeB - timeA;
      return Number(b.id ?? 0) - Number(a.id ?? 0);
    });
  }

  function upsertUnlockedEpisode(raw: Record<string, unknown>): void {
    const id = Number(raw.id ?? 0);
    if (!Number.isSafeInteger(id) || id <= 0) return;
    const scope = activeScopeKey();
    if (!isValidCloudCacheScope(scope)) return;
    const timestamp = now();
    const normalizedRow: Record<string, unknown> = {
      ...raw,
      id,
      in_library: true,
      workspace_ready: true,
      has_corrected: true,
    };
    recordUploadedRows([normalizedRow]);

    const unlockedEntry = cache && cache.scope === scope ? cache : hydrateUnlocked(scope);
    if (unlockedEntry && unlockedEntry.scope === scope) {
      const exists = unlockedEntry.rows.some(row => Number(row.id ?? 0) === id);
      const mergedRows = exists
        ? unlockedEntry.rows.map(row => (Number(row.id ?? 0) === id ? { ...row, ...normalizedRow } : row))
        : sortEpisodeRowsNewestFirst([normalizedRow, ...unlockedEntry.rows]);
      cache = {
        ...unlockedEntry,
        rows: mergedRows,
        signature: rowsSignature(mergedRows),
      };
      persistUnlocked(scope, mergedRows, timestamp);
    }

    const prefix = `${scope}::`;
    for (const [fullKey, entry] of Array.from(partitionCaches.entries())) {
      if (!fullKey.startsWith(prefix)) continue;
      const partitionKey = fullKey.slice(prefix.length);
      const partitionBase = partitionKey.split(':')[0];
      const exists = entry.rows.some(row => Number(row.id ?? 0) === id);
      let nextRows: Array<Record<string, unknown>> | null = null;

      if (exists) {
        nextRows = entry.rows.map(row => (Number(row.id ?? 0) === id ? { ...row, ...normalizedRow } : row));
      } else if (partitionBase === 'process' || partitionBase === 'all') {
        nextRows = sortEpisodeRowsNewestFirst([normalizedRow, ...entry.rows]);
      }

      if (nextRows) {
        partitionCaches.set(fullKey, {
          ...entry,
          rows: nextRows,
          signature: rowsSignature(nextRows),
        });
        persistPartition(scope, partitionKey, nextRows, timestamp);
      }
    }
  }

  function removeCachedEpisode(episodeID: number): void {
    const scope = activeScopeKey();
    const timestamp = now();
    if (cache && cache.scope === scope) {
      const nextRows = cache.rows.filter(row => Number(row.id ?? 0) !== episodeID);
      if (nextRows.length !== cache.rows.length) {
        cache = { ...cache, rows: nextRows, signature: rowsSignature(nextRows) };
        persistUnlocked(scope, nextRows, timestamp);
      }
    }
    const prefix = `${scope}::`;
    for (const [fullKey, entry] of Array.from(partitionCaches.entries())) {
      if (!fullKey.startsWith(prefix)) continue;
      const partitionKey = fullKey.slice(prefix.length);
      const nextRows = entry.rows.filter(row => Number(row.id ?? 0) !== episodeID);
      if (nextRows.length !== entry.rows.length) {
        partitionCaches.set(fullKey, {
          ...entry,
          rows: nextRows,
          signature: rowsSignature(nextRows),
        });
        persistPartition(scope, partitionKey, nextRows, timestamp);
      }
    }
  }

  function dismissCachedInbox(): void {
    const scope = activeScopeKey();
    const timestamp = now();
    const prefix = `${scope}::`;
    for (const [fullKey, entry] of Array.from(partitionCaches.entries())) {
      if (!fullKey.startsWith(prefix)) continue;
      const partitionKey = fullKey.slice(prefix.length);
      const partitionBase = partitionKey.split(':')[0];
      const nextRows = partitionBase === 'inbox'
        ? []
        : entry.rows.map(row => (row.in_inbox ? { ...row, in_inbox: false } : row));
      partitionCaches.set(fullKey, {
        ...entry,
        rows: nextRows,
        signature: rowsSignature(nextRows),
      });
      persistPartition(scope, partitionKey, nextRows, timestamp);
    }
  }

  function markStale(): void {
    generation += 1;
    if (cache) {
      cache = { ...cache, stale: true };
    }
    for (const [fullKey, entry] of partitionCaches.entries()) {
      partitionCaches.set(fullKey, { ...entry, stale: true });
    }
  }

  function notifyChanged(): void {
    markStale();
    scheduleListeners();
  }

  function clear(options?: { memoryOnly?: boolean }): void {
    const scope = activeScopeKey();
    generation += 1;
    cache = null;
    inFlight = null;
    partitionCaches.clear();
    partitionInFlight.clear();
    uploadedEpisodeIDs.clear();
    if (notifyTimer !== null) {
      clearTimeout(notifyTimer);
      notifyTimer = null;
    }
    if (!options?.memoryOnly && isValidCloudCacheScope(scope)) {
      persistent.clearNamespace({ scope, namespace: UNLOCKED_NAMESPACE });
      persistent.clearNamespace({ scope, namespace: PARTITIONS_NAMESPACE });
    }
  }

  function onChanged(callback: () => void): () => void {
    listeners.add(callback);
    return () => {
      listeners.delete(callback);
    };
  }

  return {
    peekUnlockedRows,
    readUnlockedRows,
    peekPartitionRows,
    readPartitionRows,
    peekEpisodeRow,
    patchCachedEpisode,
    upsertUnlockedEpisode,
    removeCachedEpisode,
    dismissCachedInbox,
    recordUploadedRows,
    isUploadedEpisode: (episodeID: number) => uploadedEpisodeIDs.has(episodeID),
    unmarkUploadedEpisode: (episodeID: number) => { uploadedEpisodeIDs.delete(episodeID); },
    markStale,
    notifyChanged,
    clear,
    onChanged,
  };
}

export async function persistCloudEpisodeState(
  input: {
    episodeID: number;
    field: LibraryStateField;
    value: boolean;
    isUploaded: boolean;
  },
  request: (
    path: string,
    options: { method: string; body?: unknown },
  ) => Promise<Record<string, unknown> | null | undefined>,
): Promise<{ removed: boolean; rawState: Record<string, unknown> }> {
  const { episodeID, field, value, isUploaded } = input;

  if (field === 'inLibrary' && !value) {
    if (isUploaded) {
      await request(`/api/uploads/${episodeID}`, { method: 'DELETE' });
    } else {
      await request(`/api/episodes/${episodeID}/library`, { method: 'DELETE' });
    }
    return {
      removed: true,
      rawState: { starred: false, completed: false, is_read: false, in_library: false, in_inbox: false },
    };
  }

  if (field === 'inLibrary' && value) {
    let updated = await request(`/api/episodes/${episodeID}/state`, {
      method: 'PUT',
      body: { in_library: true },
    });
    // Live r57 `StateUpdate` ignores bare `in_library: true`; toggling `starred: true` sets `in_library = 1`
    // in SQLite and restoring `starred: false` keeps `in_library = 1` intact.
    if (!updated?.in_library) {
      const wasStarred = Boolean(updated?.starred);
      updated = await request(`/api/episodes/${episodeID}/state`, {
        method: 'PUT',
        body: { starred: true },
      });
      if (!wasStarred) {
        updated = await request(`/api/episodes/${episodeID}/state`, {
          method: 'PUT',
          body: { starred: false },
        });
      }
    }
    return {
      removed: false,
      rawState: { ...(updated ?? {}), in_library: true },
    };
  }

  const apiField = API_STATE_FIELD[field];
  const updated = await request(`/api/episodes/${episodeID}/state`, {
    method: 'PUT',
    body: { [apiField]: value },
  });
  return {
    removed: false,
    rawState: {
      ...(updated ?? {}),
      [apiField]: value,
      ...(field === 'completed' && value ? { in_inbox: false } : {}),
    },
  };
}
