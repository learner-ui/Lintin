import {
  createPersistentCacheDriver,
  DEFAULT_STALE_MAX_AGE_MS,
  defaultPersistentCache,
  isValidCloudCacheScope,
  registerCloudScopeClearHandler,
} from '../cloud/cloud-persistent-cache.ts';
import type { CatalogEpisode } from '../library/catalog.ts';
import { readLibrarySnapshot } from '../library/library-contract.ts';
import type { NativePlayerState } from './player-contract.ts';

const ACTIVE_SESSION_NAMESPACE = 'player-active-session';
const EPISODE_HISTORY_NAMESPACE = 'player-episode-history';
const MAX_PLAYER_EPISODE_HISTORY = 8;
const MAX_PLAYER_SNAPSHOT_CHARS = 32_000;
export const POSITION_PERSIST_INTERVAL_MS = 25_000;

export type PersistedPlayerSession = {
  episode: CatalogEpisode;
  positionSeconds: number;
  durationSeconds: number | null;
  updatedAt: number;
};

function sanitizeEpisodeForPlayerStorage(episode: CatalogEpisode, positionOverride?: number, durationOverride?: number | null): Record<string, unknown> {
  const pos = positionOverride !== undefined && Number.isFinite(positionOverride) && positionOverride >= 0
    ? positionOverride
    : Number.isFinite(episode.positionSeconds) && episode.positionSeconds >= 0
      ? episode.positionSeconds
      : 0;
  const dur = durationOverride !== undefined && durationOverride !== null && Number.isFinite(durationOverride) && durationOverride > 0
    ? durationOverride
    : episode.durationSeconds != null && Number.isFinite(episode.durationSeconds) && episode.durationSeconds > 0
      ? episode.durationSeconds
      : null;

  return {
    id: episode.id,
    title: episode.title,
    podcastTitle: episode.podcastTitle,
    podcastID: episode.podcastID ?? 1,
    publishedAt: episode.publishedAt ?? null,
    description: typeof episode.description === 'string' && episode.description.length > 400
      ? episode.description.slice(0, 400)
      : episode.description ?? null,
    descriptionHtml: null,
    lastPlayedAt: episode.lastPlayedAt ?? null,
    userState: episode.userState ?? null,
    artworkUrl: episode.artworkUrl ?? null,
    podcastArtworkUrl: episode.podcastArtworkUrl ?? null,
    durationSeconds: dur,
    positionSeconds: pos,
    remoteAudioUrl: episode.audioOrigin === 'imported' ? null : (episode.remoteAudioUrl ?? null),
    webpageURL: episode.webpageURL ?? null,
    hasLocalAudio: Boolean(episode.hasLocalAudio),
    audioOrigin: episode.audioOrigin ?? 'rss',
    ...(episode.workspaceReady === undefined ? {} : { workspaceReady: episode.workspaceReady }),
    ...(episode.hasTranscript === undefined ? {} : { hasTranscript: episode.hasTranscript }),
  };
}

function validateStoredCatalogEpisode(raw: unknown): CatalogEpisode | null {
  try {
    const [validated] = readLibrarySnapshot({ episodes: [raw] });
    return validated ?? null;
  } catch {
    return null;
  }
}

export function createActivePlayerSnapshotStore(deps: {
  persistent?: ReturnType<typeof createPersistentCacheDriver>;
  now?: () => number;
} = {}) {
  const persistent = deps.persistent ?? defaultPersistentCache;
  const now = deps.now ?? Date.now;

  let cachedScope: string | null = null;
  let activeSessionMemory: PersistedPlayerSession | null | undefined;
  const episodesMemory = new Map<number, CatalogEpisode>();
  const persistedHistoryIDs = new Set<number>();

  function ensureScopeMemory(scope: string | null): boolean {
    if (!isValidCloudCacheScope(scope)) {
      cachedScope = null;
      activeSessionMemory = undefined;
      episodesMemory.clear();
      persistedHistoryIDs.clear();
      return false;
    }
    if (cachedScope !== scope) {
      cachedScope = scope;
      activeSessionMemory = undefined;
      episodesMemory.clear();
      persistedHistoryIDs.clear();
    }
    return true;
  }

  function persistEpisode(
    scope: string | null,
    episode: CatalogEpisode,
    options?: { positionSeconds?: number; durationSeconds?: number | null; positionOnly?: boolean; memoryOnly?: boolean },
  ): void {
    if (!ensureScopeMemory(scope) || !scope) return;
    const raw = sanitizeEpisodeForPlayerStorage(episode, options?.positionSeconds, options?.durationSeconds);
    const validated = validateStoredCatalogEpisode(raw);
    if (!validated) return;

    const timestamp = now();
    const session: PersistedPlayerSession = {
      episode: validated,
      positionSeconds: validated.positionSeconds,
      durationSeconds: validated.durationSeconds ?? null,
      updatedAt: timestamp,
    };

    activeSessionMemory = session;
    episodesMemory.set(validated.id, validated);
    if (options?.memoryOnly) return;

    persistent.write({
      scope,
      namespace: ACTIVE_SESSION_NAMESPACE,
      key: 'active',
      data: {
        episode: raw,
        positionSeconds: session.positionSeconds,
        durationSeconds: session.durationSeconds,
        updatedAt: timestamp,
      },
      savedAt: timestamp,
      maxNamespaceEntries: 1,
      maxEntryChars: MAX_PLAYER_SNAPSHOT_CHARS,
    });

    if (!options?.positionOnly || !persistedHistoryIDs.has(validated.id)) {
      persistent.write({
        scope,
        namespace: EPISODE_HISTORY_NAMESPACE,
        key: `ep:${validated.id}`,
        data: raw,
        savedAt: timestamp,
        maxNamespaceEntries: MAX_PLAYER_EPISODE_HISTORY,
        maxEntryChars: MAX_PLAYER_SNAPSHOT_CHARS,
      });
      persistedHistoryIDs.add(validated.id);
    }
  }

  function readActiveSession(scope: string | null): PersistedPlayerSession | null {
    if (!ensureScopeMemory(scope) || !scope) return null;
    if (activeSessionMemory !== undefined) return activeSessionMemory;

    const stored = persistent.read<{
      episode?: unknown;
      positionSeconds?: unknown;
      durationSeconds?: unknown;
      updatedAt?: unknown;
    }>({
      scope,
      namespace: ACTIVE_SESSION_NAMESPACE,
      key: 'active',
      maxAgeMs: DEFAULT_STALE_MAX_AGE_MS,
    });
    if (!stored || !stored.data || typeof stored.data !== 'object') {
      activeSessionMemory = null;
      return null;
    }
    const validated = validateStoredCatalogEpisode(stored.data.episode);
    if (!validated) {
      activeSessionMemory = null;
      return null;
    }
    const posRaw = Number(stored.data.positionSeconds);
    const durRaw = stored.data.durationSeconds == null ? null : Number(stored.data.durationSeconds);
    const session: PersistedPlayerSession = {
      episode: validated,
      positionSeconds: Number.isFinite(posRaw) && posRaw >= 0 ? posRaw : validated.positionSeconds,
      durationSeconds: durRaw !== null && Number.isFinite(durRaw) && durRaw > 0 ? durRaw : (validated.durationSeconds ?? null),
      updatedAt: Number.isFinite(Number(stored.data.updatedAt)) ? Number(stored.data.updatedAt) : stored.savedAt,
    };
    activeSessionMemory = session;
    episodesMemory.set(validated.id, validated);
    return session;
  }

  function readEpisode(scope: string | null, episodeID: number): CatalogEpisode | null {
    if (!Number.isSafeInteger(episodeID) || episodeID <= 0) return null;
    if (!ensureScopeMemory(scope) || !scope) return null;

    const inMem = episodesMemory.get(episodeID);
    if (inMem) return inMem;

    const active = readActiveSession(scope);
    if (active && active.episode.id === episodeID) {
      return active.episode;
    }

    const stored = persistent.read<unknown>({
      scope,
      namespace: EPISODE_HISTORY_NAMESPACE,
      key: `ep:${episodeID}`,
      maxAgeMs: DEFAULT_STALE_MAX_AGE_MS,
    });
    if (!stored) return null;
    const validated = validateStoredCatalogEpisode(stored.data);
    if (validated) {
      episodesMemory.set(episodeID, validated);
    }
    return validated;
  }

  function clear(options?: { scope?: string | null; memoryOnly?: boolean }): void {
    const targetScope = options?.scope ?? cachedScope;
    cachedScope = null;
    activeSessionMemory = undefined;
    episodesMemory.clear();
    persistedHistoryIDs.clear();
    if (!options?.memoryOnly && isValidCloudCacheScope(targetScope)) {
      persistent.clearNamespace({ scope: targetScope, namespace: ACTIVE_SESSION_NAMESPACE });
      persistent.clearNamespace({ scope: targetScope, namespace: EPISODE_HISTORY_NAMESPACE });
    }
  }

  return {
    persistEpisode,
    readActiveSession,
    readEpisode,
    clear,
  };
}

const defaultPlayerSnapshotStore = createActivePlayerSnapshotStore();
registerCloudScopeClearHandler(() => {
  defaultPlayerSnapshotStore.clear({ memoryOnly: true });
});

export function persistActivePlayerEpisode(
  scope: string | null,
  episode: CatalogEpisode,
  options?: { positionSeconds?: number; durationSeconds?: number | null; positionOnly?: boolean; memoryOnly?: boolean },
): void {
  defaultPlayerSnapshotStore.persistEpisode(scope, episode, options);
}

export type ActivePlayerPersistenceInput = {
  scope: string | null;
  episode: CatalogEpisode;
  status: NativePlayerState['status'];
  positionSeconds: number;
  durationSeconds: number | null;
};

/**
 * Keeps in-memory active session updated at 0 IPC cost on every 4Hz tick while throttling
 * synchronous `localStorage.setItem` position writes to `intervalMs` (>= 25s) and immediately
 * flushing on `episodeID` change, `status` transition (`paused`/`idle`/`failed`), `pagehide`,
 * and `visibilitychange` (`hidden`).
 */
export function createActivePlayerPersistenceScheduler(options: {
  persist?: (
    scope: string | null,
    episode: CatalogEpisode,
    opts?: { positionSeconds?: number; durationSeconds?: number | null; positionOnly?: boolean; memoryOnly?: boolean },
  ) => void;
  now?: () => number;
  intervalMs?: number;
} = {}) {
  const persist = options.persist ?? persistActivePlayerEpisode;
  const now = options.now ?? Date.now;
  const intervalMs = options.intervalMs ?? POSITION_PERSIST_INTERVAL_MS;

  let lastDiskScope: string | null = null;
  let lastDiskEpisodeID = 0;
  let lastDiskStatus = '';
  let lastDiskAt = -Infinity;
  let lastDiskPosition = -1;
  let pending: ActivePlayerPersistenceInput | null = null;

  function commitDisk(input: ActivePlayerPersistenceInput, positionOnly: boolean): void {
    const timestamp = now();
    const pos = input.positionSeconds > 0 ? input.positionSeconds : input.episode.positionSeconds;
    const dur = input.durationSeconds ?? input.episode.durationSeconds ?? null;
    persist(input.scope, input.episode, {
      positionSeconds: pos,
      durationSeconds: dur,
      positionOnly,
    });
    lastDiskScope = input.scope;
    lastDiskEpisodeID = input.episode.id;
    lastDiskStatus = input.status;
    lastDiskAt = timestamp;
    lastDiskPosition = pos;
    pending = null;
  }

  return {
    record(input: ActivePlayerPersistenceInput): void {
      if (!isValidCloudCacheScope(input.scope)) {
        pending = null;
        return;
      }
      const pos = input.positionSeconds > 0 ? input.positionSeconds : input.episode.positionSeconds;
      const dur = input.durationSeconds ?? input.episode.durationSeconds ?? null;
      const scopeOrEpisodeChanged = lastDiskScope !== input.scope || lastDiskEpisodeID !== input.episode.id;
      const statusChanged = lastDiskStatus !== input.status;
      const isStoppingTransition = statusChanged && (input.status === 'paused' || input.status === 'idle' || input.status === 'failed');

      if (scopeOrEpisodeChanged) {
        commitDisk(input, false);
        return;
      }
      if (isStoppingTransition || (statusChanged && lastDiskStatus === '')) {
        commitDisk(input, true);
        return;
      }
      lastDiskStatus = input.status;
      if (now() - lastDiskAt >= intervalMs && Math.abs(pos - lastDiskPosition) >= 0.5) {
        commitDisk(input, true);
        return;
      }

      // Keep in-memory session fresh for instant route reads without touching localStorage.
      persist(input.scope, input.episode, {
        positionSeconds: pos,
        durationSeconds: dur,
        memoryOnly: true,
      });
      if (Math.abs(pos - lastDiskPosition) >= 0.2) {
        pending = input;
      }
    },
    flush(): void {
      if (!pending) return;
      commitDisk(pending, lastDiskScope === pending.scope && lastDiskEpisodeID === pending.episode.id);
    },
    reset(): void {
      lastDiskScope = null;
      lastDiskEpisodeID = 0;
      lastDiskStatus = '';
      lastDiskAt = -Infinity;
      lastDiskPosition = -1;
      pending = null;
    },
  };
}

export function readPersistedActivePlayerSession(scope: string | null): PersistedPlayerSession | null {
  return defaultPlayerSnapshotStore.readActiveSession(scope);
}

export function readPersistedPlayerEpisode(scope: string | null, episodeID: number): CatalogEpisode | null {
  return defaultPlayerSnapshotStore.readEpisode(scope, episodeID);
}

export function clearPersistedPlayerEpisodes(options?: { scope?: string | null; memoryOnly?: boolean }): void {
  defaultPlayerSnapshotStore.clear(options);
}

export function resolveResumePosition(
  episode: Pick<CatalogEpisode, 'id' | 'positionSeconds'>,
  state: Pick<NativePlayerState, 'episodeID' | 'position'>,
  livePosition?: number,
): number | undefined {
  const activePosition = livePosition !== undefined && Number.isFinite(livePosition) && livePosition > 0
    ? livePosition
    : state.position;
  if (state.episodeID === episode.id && Number.isFinite(activePosition) && activePosition > 0) {
    return activePosition;
  }
  if (Number.isFinite(episode.positionSeconds) && episode.positionSeconds > 0) {
    return episode.positionSeconds;
  }
  return undefined;
}

export function toggleMobileEpisodePlayback(
  episode: Pick<CatalogEpisode, 'id' | 'positionSeconds'>,
  playback: {
    state: Pick<NativePlayerState, 'episodeID' | 'status' | 'position'>;
    getPosition?: () => number;
    play: (episodeID: number, startAt?: number) => Promise<unknown>;
    command: (action: 'pause' | 'resume', value?: number) => Promise<unknown>;
  },
): void {
  const { state } = playback;
  const isCurrentEpisode = state.episodeID === episode.id;
  const isActive = isCurrentEpisode && ['playing', 'loading', 'buffering'].includes(state.status);
  if (isActive) {
    void playback.command('pause');
    return;
  }
  if (isCurrentEpisode && state.status === 'paused') {
    void playback.command('resume');
    return;
  }
  const livePos = isCurrentEpisode ? playback.getPosition?.() : undefined;
  void playback.play(episode.id, resolveResumePosition(episode, state, livePos));
}

const BENIGN_PLAYBACK_ERROR_PATTERNS = [
  /^cancelled$/i,
  /^canceled$/i,
  /^aborterror$/i,
  /队列已变化，正在等待最新状态/,
  /\bCLOUD_SIGNED_OUT\b/i,
  /请先登录云端账号/,
  /NSURLErrorDomain error -999/i,
  /operation couldn[’']t be completed.*-999/i,
];

export function sanitizePlaybackErrorNotice(
  rawError: string | null | undefined,
  options?: { playerStatus?: NativePlayerState['status']; queueDrawerOpen?: boolean; isMetadataErrorOnly?: boolean },
): string | null {
  if (typeof rawError !== 'string') return null;
  const trimmed = rawError.trim();
  if (!trimmed) return null;
  for (const pattern of BENIGN_PLAYBACK_ERROR_PATTERNS) {
    if (pattern.test(trimmed)) return null;
  }
  // Queue drawer renders `metadataError` inline in its own slot; background queue metadata hiccups
  // when the drawer is closed should not flash global error toasts.
  if (options?.isMetadataErrorOnly && !options?.queueDrawerOpen) {
    return null;
  }
  // If audio is actively playing/buffering, suppress stale background checkpoint sync warnings.
  if (
    (options?.playerStatus === 'playing' || options?.playerStatus === 'buffering')
    && trimmed.includes('播放进度未能同步到云端')
  ) {
    return null;
  }
  return trimmed;
}

export function nextPlaybackNoticeState(
  previous: { message: string; sequence: number; lastSeenKey: string | null },
  filteredError: string | null,
): { message: string; sequence: number; lastSeenKey: string | null } {
  if (!filteredError) {
    if (!previous.message && previous.lastSeenKey === null) return previous;
    return { message: '', sequence: previous.sequence, lastSeenKey: null };
  }
  if (filteredError === previous.lastSeenKey) {
    return previous;
  }
  return {
    message: filteredError,
    sequence: previous.sequence + 1,
    lastSeenKey: filteredError,
  };
}
