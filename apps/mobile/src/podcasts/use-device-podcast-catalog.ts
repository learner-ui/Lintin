import type { CatalogHistoryStatus } from "./podcast-catalog-client";
import { useCallback, useEffect, useRef, useState } from 'react';
import type { EpisodeListItem } from '../../../../packages/podcast-domain/src/library-episode';
import type { PodcastCatalogState } from '../../../../web/app/dashboard/podcasts/[id]/podcast-detail-surface';
import type { PodcastDetailData } from '../../../../web/app/dashboard/podcasts/[id]/podcast-detail-types';
import { emptyCatalogCursor, readCatalogPage, readExpandedCatalogWindow, type CatalogCursor } from '../../../../web/app/dashboard/podcasts/[id]/podcast-catalog-page';
import { activeCloudScope } from '../cloud/cloud-client';
import { registerCloudScopeClearHandler } from '../cloud/cloud-persistent-cache';
import type { CatalogEpisode } from '../library/catalog';
import { sharedLibraryEpisode } from '../library/shared-library-episode';
import { presentCatalogRefreshError } from './podcast-refresh-errors';

type CachedPodcastCatalogEntry = {
  scope: string;
  podcast: PodcastDetailData;
  episodes: EpisodeListItem[];
  records: Array<[number, CatalogEpisode]>;
  cursor: CatalogCursor<EpisodeListItem>;
  hasMore: boolean;
  history: CatalogHistoryStatus;
};

const MAX_PODCAST_CATALOG_CACHE = 15;
const podcastCatalogCache = new Map<string, CachedPodcastCatalogEntry>();

function catalogKey(scope: string, podcastId: number, sort: 'newest' | 'oldest', query: string, readyOnly: boolean): string {
  return `${scope}:${podcastId}:${sort}:${query}:${readyOnly ? 1 : 0}`;
}

function readCachedPodcastCatalog(
  scope: string,
  podcastId: number,
  sort: 'newest' | 'oldest',
  query: string,
  readyOnly: boolean,
): CachedPodcastCatalogEntry | null {
  const hit = podcastCatalogCache.get(catalogKey(scope, podcastId, sort, query, readyOnly));
  return hit && hit.scope === scope ? hit : null;
}

function readCachedPodcastHeader(scope: string, podcastId: number): PodcastDetailData | null {
  for (const entry of podcastCatalogCache.values()) {
    if (entry.scope === scope && entry.podcast.id === podcastId) return entry.podcast;
  }
  return null;
}

function writeCachedPodcastCatalog(key: string, entry: CachedPodcastCatalogEntry): void {
  podcastCatalogCache.delete(key);
  podcastCatalogCache.set(key, entry);
  while (podcastCatalogCache.size > MAX_PODCAST_CATALOG_CACHE) {
    const oldest = podcastCatalogCache.keys().next().value;
    if (oldest === undefined) break;
    podcastCatalogCache.delete(oldest);
  }
}

export function invalidateDevicePodcastCatalogMemory(podcastId?: number): void {
  if (podcastId === undefined) {
    podcastCatalogCache.clear();
    return;
  }
  for (const [key, entry] of Array.from(podcastCatalogCache.entries())) {
    if (entry.podcast.id === podcastId) {
      podcastCatalogCache.delete(key);
    }
  }
}

registerCloudScopeClearHandler(() => {
  podcastCatalogCache.clear();
});

type Text = (zh: string, en: string) => string;
export type DevicePodcastCatalogDependencies = {
  client: {
    history(id: number, signal: AbortSignal, requestKey?: string): Promise<CatalogHistoryStatus>;
    podcast(id: number, signal: AbortSignal): Promise<PodcastDetailData>;
    episodes(id: number, offset: number, limit: number, oldestFirst: boolean, signal: AbortSignal): Promise<CatalogEpisode[]>;
  };
  /** Explicit metadata-only RSS refresh; a committed native save is not rolled back on navigation. */
  refresh(podcastID: number, signal?: AbortSignal): Promise<unknown>;
  /** Device records behind the shared rows, published only with a committed page. */
  records: Map<number, CatalogEpisode>;
};

/**
 * Same local-first paging and on-demand remote metadata history contract as Web.
 */
export function createDevicePodcastCatalog(dependencies: DevicePodcastCatalogDependencies) {
  return function useDevicePodcastCatalog(podcastId: number, sort: 'newest' | 'oldest', text: Text, query = '', readyOnly = false): PodcastCatalogState {
    const currentScope = activeCloudScope() ?? 'local';
    const initialCached = readCachedPodcastCatalog(currentScope, podcastId, sort, query, readyOnly);
    if (initialCached) {
      for (const [id, row] of initialCached.records) {
        if (!dependencies.records.has(id)) dependencies.records.set(id, row);
      }
    }
    const [podcast, setPodcastState] = useState<PodcastDetailData | null>(() => initialCached?.podcast ?? readCachedPodcastHeader(currentScope, podcastId));
    const [episodes, setEpisodes] = useState<EpisodeListItem[]>(() => initialCached?.episodes ?? []);
    const [loadingEpisodes, setLoadingEpisodes] = useState(() => !initialCached);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [message, setMessage] = useState('');
    const [syncing, setSyncing] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [hasMore, setHasMore] = useState(() => initialCached?.hasMore ?? false);
    const [history, setHistory] = useState<CatalogHistoryStatus>(() => initialCached?.history ?? { status: 'unknown', has_more: true, added: 0 });
    const [manualMore, setManualMore] = useState(false);
    const historyRequest = useRef<string | null>(null);
    const historyEnabled = sort === 'newest' && !readyOnly;
    const canLoadMore = hasMore || (historyEnabled && history.has_more);
    const [moreError, setMoreError] = useState<string | null>(null);
    const requestRef = useRef<AbortController | null>(null);
    const appendRef = useRef<AbortController | null>(null);
    const refreshRef = useRef<AbortController | null>(null);
    const cursorRef = useRef(initialCached?.cursor ?? emptyCatalogCursor<EpisodeListItem>());

    const setPodcast: React.Dispatch<React.SetStateAction<PodcastDetailData | null>> = useCallback(updater => {
      setPodcastState(previous => {
        const next = typeof updater === 'function' ? updater(previous) : updater;
        if (next) {
          const scope = activeCloudScope() ?? 'local';
          for (const [key, entry] of podcastCatalogCache.entries()) {
            if (entry.scope === scope && entry.podcast.id === next.id) {
              podcastCatalogCache.set(key, { ...entry, podcast: next });
            }
          }
        }
        return next;
      });
    }, []);

    const readPage = useCallback(async (cursor: CatalogCursor<EpisodeListItem>, signal: AbortSignal) => {
      const batch = new Map<number, CatalogEpisode>();
      const page = await readCatalogPage(cursor, async (offset, limit) => {
        const rows = await dependencies.client.episodes(podcastId, offset, limit, sort === 'oldest', signal);
        rows.forEach(row => batch.set(row.id, row));
        return rows.map(sharedLibraryEpisode);
      }, signal, query, readyOnly);
      signal.throwIfAborted();
      // Look-ahead rows stay in the cursor, so their records are published with the page.
      batch.forEach((row, id) => dependencies.records.set(id, row));
      return { ...page, batch };
    }, [podcastId, sort, query, readyOnly]);

    const load = useCallback(async (options?: { preserveVisible?: boolean }) => {
      const scope = activeCloudScope() ?? 'local';
      const key = catalogKey(scope, podcastId, sort, query, readyOnly);
      const cached = options?.preserveVisible ? null : readCachedPodcastCatalog(scope, podcastId, sort, query, readyOnly);
      requestRef.current?.abort();
      appendRef.current?.abort();
      appendRef.current = null;
      setLoadingMore(false);
      setMoreError(null);
      setManualMore(false);
      if (cached) {
        cached.records.forEach(([id, row]) => dependencies.records.set(id, row));
        cursorRef.current = cached.cursor;
        setPodcastState(cached.podcast);
        setEpisodes(cached.episodes);
        setHasMore(cached.hasMore);
        setHistory(cached.history);
        setLoadingEpisodes(false);
      } else if (!options?.preserveVisible) {
        setHasMore(false);
        setLoadingEpisodes(true);
      }
      const controller = new AbortController();
      requestRef.current = controller;
      setLoadError(null);
      try {
        const [nextHistory, nextPodcast, page] = await Promise.all([
          dependencies.client.history(podcastId, controller.signal),
          dependencies.client.podcast(podcastId, controller.signal),
          readPage(emptyCatalogCursor(), controller.signal),
        ]);
        if (!controller.signal.aborted) {
          setHistory(nextHistory);
          setPodcastState(nextPodcast);
          cursorRef.current = page.cursor;
          setEpisodes(page.rows);
          setHasMore(page.hasMore);
          writeCachedPodcastCatalog(key, {
            scope,
            podcast: nextPodcast,
            episodes: page.rows,
            records: Array.from(page.batch.entries()),
            cursor: page.cursor,
            hasMore: page.hasMore,
            history: nextHistory,
          });
        }
        return !controller.signal.aborted;
      } catch (reason) {
        if (!controller.signal.aborted) {
          if (!cached && !options?.preserveVisible) {
            setLoadError(reason instanceof Error ? reason.message : text('读取失败', 'Failed to load podcast'));
          }
          controller.abort();
        }
        throw reason;
      } finally {
        if (requestRef.current === controller) {
          requestRef.current = null;
          setLoadingEpisodes(false);
        }
      }
    }, [podcastId, sort, query, readyOnly, text, readPage]);
    const latestLoad = useRef(load);
    useEffect(() => { latestLoad.current = load; }, [load]);

    useEffect(() => {
      // The loader renders loadError; aborts are expected during route, sort and query changes.
      let cancelled = false;
      queueMicrotask(() => {
        if (!cancelled) void load().catch(() => {});
      });
      return () => {
        cancelled = true;
        requestRef.current?.abort();
        requestRef.current = null;
        appendRef.current?.abort();
        appendRef.current = null;
      };
    }, [load]);

    const loadMore = useCallback(async () => {
      if (!canLoadMore || requestRef.current || appendRef.current) return;
      const controller = new AbortController();
      appendRef.current = controller;
      setLoadingMore(true);
      setMoreError(null);
      try {
        let cursor = cursorRef.current;
        let inserted = 0;
        let completedHistory: CatalogHistoryStatus | null = null;
        let remoteMore = historyEnabled && history.has_more;
        if (cursor.exhausted && !cursor.pending.length && remoteMore) {
          historyRequest.current ||= crypto.randomUUID();
          const result = await dependencies.client.history(podcastId, controller.signal, historyRequest.current);
          if (controller.signal.aborted) return;
          completedHistory = result;
          remoteMore = result.has_more;
          inserted = result.added;
          const detail = await dependencies.client.podcast(podcastId, controller.signal);
          if (controller.signal.aborted) return;
          setPodcastState(detail);
          cursor = { ...cursor, exhausted: false };
        }
        const page = inserted > 0
          ? await readExpandedCatalogWindow(readPage, episodes.length + inserted, controller.signal)
          : await readPage(cursor, controller.signal);
        if (controller.signal.aborted) return;
        if (completedHistory) {
          setHistory(completedHistory);
          historyRequest.current = null;
        }
        cursorRef.current = page.cursor;
        setManualMore((inserted > 0 ? page.rows.length <= episodes.length : !page.rows.length) && remoteMore);
        setEpisodes(current => {
          if (inserted > 0) return page.rows;
          const seen = new Set(current.map(row => row.id));
          return [...current, ...page.rows.filter(row => !seen.has(row.id))];
        });
        setHasMore(page.hasMore);
      } catch (reason) {
        if (!controller.signal.aborted) setMoreError(reason instanceof Error ? reason.message : text('加载失败，请重试', 'Could not load more episodes'));
      } finally {
        if (appendRef.current === controller) { appendRef.current = null; setLoadingMore(false); }
      }
    }, [canLoadMore, historyEnabled, history.has_more, podcastId, readPage, text, episodes.length]);

    useEffect(() => () => { refreshRef.current?.abort(); refreshRef.current = null; }, []);

    const refresh = useCallback(async () => {
      if (refreshRef.current) return;
      const controller = new AbortController();
      refreshRef.current = controller;
      setSyncing(true);
      setMessage('');
      try {
        await dependencies.refresh(podcastId, controller.signal);
        controller.signal.throwIfAborted();
        invalidateDevicePodcastCatalogMemory(podcastId);
        const loaded = await latestLoad.current({ preserveVisible: true });
        if (loaded && !controller.signal.aborted) setMessage(text('最新节目已拉取，列表已更新。', 'Latest episodes fetched. The list is up to date.'));
      } catch (reason) {
        if (!controller.signal.aborted && !(reason instanceof Error && reason.name === 'AbortError')) {
          setMessage(presentCatalogRefreshError(reason instanceof Error ? reason.message : '', text));
        }
      } finally {
        if (refreshRef.current === controller) { refreshRef.current = null; setSyncing(false); }
      }
    }, [podcastId, text]);

    return {
      podcast, setPodcast, episodes, loadingMore, hasMore: canLoadMore, manualMore, historyLimited: historyEnabled && !hasMore && history.status === "limited", moreError, loadMore,
      loadingEpisodes, loadError, message, setMessage, syncing, refresh, reload: () => load(),
    };
  };
}
