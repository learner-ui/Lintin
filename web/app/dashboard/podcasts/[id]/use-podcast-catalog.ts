"use client";
import { useHostedSession } from "../../../../features/accounts/session-context";
import { useRequireMember } from "../../../../features/accounts/member-action";
import type { PublicPodcastResponse } from "../../../../lib/public-view";

import { useCallback, useEffect, useRef, useState } from "react";
import type { EpisodeListItem } from "../../../../components/EpisodeCard";
import { api } from "../../../../lib/api";
import { emptyCatalogCursor, readCatalogPage, readExpandedCatalogWindow } from "./podcast-catalog-page";
import { catalogCacheKey, readPodcastCatalogCache, rememberPodcastCatalog, clearPodcastCatalogCache } from "./podcast-catalog-cache";
import { presentCatalogRefreshError } from "./podcast-refresh-errors";
import {
  clearPodcastDetailCache,
  consumeWarmPodcastDetail,
  readPodcastDetailCache,
  rememberPodcastDetail,
  updatePodcastDetailSnapshot,
  warmPodcastDetail,
} from "./podcast-detail-cache";
import { fetchSession } from "../../../../features/accounts/session";

import type { PodcastDetailData } from "./podcast-detail-types";
export type { PodcastDetailData } from "./podcast-detail-types";
type HistoryStatus = { status: string; has_more: boolean };
type RefreshJob = { job_id: string; status: string; error_message?: string | null };

function loadPublicPodcastDetail(podcastId: number, signal?: AbortSignal): Promise<PodcastDetailData> {
  return api<PublicPodcastResponse>(`/api/public/podcasts/${podcastId}`, { signal }).then(({ podcast: p }) => ({
    ...p,
    feed_url: p.feed_url || "",
    episodes: p.episode_count,
    in_library: false,
    following: false,
    starred: false,
    notifications_enabled: false,
  }));
}

export function warmPodcastDetailOverHttp(podcastId: number, scope = "local", guest = false) {
  return warmPodcastDetail(
    podcastId,
    () => guest ? loadPublicPodcastDetail(podcastId) : api<PodcastDetailData>(`/api/podcasts/${podcastId}`),
    undefined,
    scope,
  );
}

export function usePodcastCatalog(podcastId: number, sort: "newest" | "oldest", text: (zh: string, en: string) => string, query = "", readyOnly = false) {
  const session = useHostedSession();
  const guest = session.mode !== "member" && session.mode !== "local";
  const scope = session.user ? `${session.user.id}:${session.user.created_at}` : guest ? "guest" : "local";
  const cacheKey = catalogCacheKey(scope, podcastId, sort, query, readyOnly);
  const requireMember = useRequireMember();
  const [podcast, setPodcast] = useState<PodcastDetailData | null>(() => session.mode === "loading" ? null : readPodcastDetailCache(podcastId, Date.now(), scope));
  useEffect(() => {
    if (podcast && session.mode !== "loading") updatePodcastDetailSnapshot(podcast, scope);
  }, [podcast, scope, session.mode]);
  const [episodes, setEpisodes] = useState<EpisodeListItem[]>([]);
  const [loadingEpisodes, setLoadingEpisodes] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [syncing, setSyncing] = useState(false);
  const requestRef = useRef<AbortController | null>(null);
  const refreshRef = useRef<AbortController | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryStatus>({ status: "unknown", has_more: true });
  const [manualMore, setManualMore] = useState(false);
  const historyRequest = useRef<string | null>(null);
  // Older additions belong at the end of newest order. Ready only searches
  // already processed local records; metadata fetching cannot make them Ready.
  const historyEnabled = !guest && sort === "newest" && !readyOnly;
  const canLoadMore = hasMore || (historyEnabled && history.has_more);
  const cursorRef = useRef(emptyCatalogCursor<EpisodeListItem>());
  const appendRef = useRef<AbortController | null>(null);
  const readPage = useCallback((cursor: ReturnType<typeof emptyCatalogCursor<EpisodeListItem>>, signal: AbortSignal) =>
    readCatalogPage(cursor, (offset, limit) => api<EpisodeListItem[]>(
      guest ? `/api/public/podcasts/${podcastId}/episodes?sort=${sort}&limit=${limit}&offset=${offset}` : `/api/episodes?scope=catalog&podcast_id=${podcastId}&sort=${sort}&limit=${limit}&offset=${offset}`,
      { signal },
    ), signal, query, readyOnly), [podcastId, sort, query, readyOnly, guest]);

  const load = useCallback(async (useCache = false) => {
    requestRef.current?.abort();
    appendRef.current?.abort();
    appendRef.current = null;
    setLoadingMore(false);
    setMoreError(null);
    setManualMore(false);
    setHasMore(false);
    const controller = new AbortController();
    requestRef.current = controller;
    setLoadingEpisodes(true);
    setLoadError(null);
    try {
      const cached = useCache ? readPodcastCatalogCache(cacheKey) : null;
      const warmedDetail = useCache && session.mode !== "loading"
        ? consumeWarmPodcastDetail(podcastId, Date.now(), scope)
        : null;
      // Run identity verification, podcast detail, history status and initial episodes
      // concurrently, then enforce the account-switch check before committing state.
      const [verified, detail, historyStatus, page] = await Promise.all([
        cached && session.mode === "member" ? fetchSession(controller.signal) : Promise.resolve(null),
        warmedDetail ?? (guest
          ? loadPublicPodcastDetail(podcastId, controller.signal)
          : api<PodcastDetailData>(`/api/podcasts/${podcastId}`, { signal: controller.signal })),
        guest
          ? Promise.resolve(null)
          : api<HistoryStatus>(`/api/podcasts/${podcastId}/catalog-history`, { signal: controller.signal }),
        cached ? Promise.resolve(cached) : readPage(emptyCatalogCursor(), controller.signal),
      ]);
      if (verified && (verified.status !== "signed-in" || `${verified.user.id}:${verified.user.created_at}` !== scope)) {
        clearPodcastCatalogCache();
        clearPodcastDetailCache();
        throw new Error("账号已改变，请刷新页面。");
      }
      if (controller.signal.aborted) return false;
      if (session.mode !== "loading") rememberPodcastDetail(detail, Date.now(), scope);
      setPodcast(detail);
      if (historyStatus) setHistory(historyStatus);
      cursorRef.current = page.cursor;
      setEpisodes(page.rows);
      setHasMore(page.hasMore);
      if (!cached) rememberPodcastCatalog(cacheKey, page);
      return !controller.signal.aborted;
    } catch (reason) {
      if (!controller.signal.aborted) {
        setLoadError(reason instanceof Error ? reason.message : text("读取失败", "Failed to load podcast"));
        controller.abort();
      }
      throw reason;
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null;
        setLoadingEpisodes(false);
      }
    }
  }, [podcastId, text, readPage, guest, cacheKey, scope, session.mode]);
  const latestLoad = useRef(load);
  useEffect(() => { latestLoad.current = load; }, [load]);

  useEffect(() => {
    // The loader renders loadError; aborts are expected during route/sort changes.
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void load(true).catch(() => {});
    });
    return () => {
      cancelled = true;
      requestRef.current?.abort();
      requestRef.current = null;
      appendRef.current?.abort();
      appendRef.current = null;
    };
  }, [load, sort, text]);

  const loadMore = useCallback(async () => {
    if (!canLoadMore || requestRef.current || appendRef.current) return;
    const controller = new AbortController();
    appendRef.current = controller;
    setLoadingMore(true);
    setMoreError(null);
    try {
      let cursor = cursorRef.current;
      let inserted = 0;
      let completedHistory: HistoryStatus | null = null;
      let remoteMore = historyEnabled && history.has_more;
      if (cursor.exhausted && !cursor.pending.length && remoteMore) {
        historyRequest.current ||= crypto.randomUUID();
        const result = await api<HistoryStatus & { added: number }>(`/api/podcasts/${podcastId}/catalog-history`, {
          method: "POST", body: JSON.stringify({ request_key: historyRequest.current }), signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        completedHistory = result;
        remoteMore = result.has_more;
        inserted = result.added;
        const detail = await api<PodcastDetailData>(`/api/podcasts/${podcastId}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setPodcast(detail);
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
      if (!controller.signal.aborted) setMoreError(reason instanceof Error ? reason.message : text("加载失败，请重试", "Could not load more episodes"));
    } finally {
      if (appendRef.current === controller) { appendRef.current = null; setLoadingMore(false); }
    }
  }, [canLoadMore, historyEnabled, history.has_more, podcastId, readPage, text, episodes.length]);

  // The route keys PodcastDetail by podcastId; switching podcasts mounts fresh state.
  useEffect(() => () => { refreshRef.current?.abort(); refreshRef.current = null; }, []);

  const refresh = useCallback(async () => {
    if (!requireMember()) return;
    if (refreshRef.current) return;
    clearPodcastCatalogCache();
    clearPodcastDetailCache();
    const controller = new AbortController();
    refreshRef.current = controller;
    setSyncing(true);
    setMessage("");
    const wait = () => new Promise<void>((resolve, reject) => {
      const abort = () => { window.clearTimeout(timer); reject(new DOMException("Cancelled", "AbortError")); };
      const timer = window.setTimeout(() => { controller.signal.removeEventListener("abort", abort); resolve(); }, 800);
      controller.signal.addEventListener("abort", abort, { once: true });
    });
    try {
      const job = await api<{ job_id: string }>(`/api/podcasts/${podcastId}/catalog-refresh`, { method: "POST", signal: controller.signal });
      while (!controller.signal.aborted) {
        const next = await api<RefreshJob>(`/api/jobs/${job.job_id}`, { signal: controller.signal });
        if (next.status === "SUCCEEDED") {
          const loaded = await latestLoad.current();
          if (loaded && !controller.signal.aborted) setMessage(text("最新节目已拉取，列表已更新。", "Latest episodes fetched. The list is up to date."));
          break;
        }
        if (["FAILED", "STALE", "STOPPED", "CANCELLED"].includes(next.status)) {
          throw new Error(presentCatalogRefreshError(next.error_message, text));
        }
        await wait();
      }
    } catch (reason) {
      if (!controller.signal.aborted && !(reason instanceof Error && reason.name === "AbortError")) {
        setMessage(reason instanceof Error ? presentCatalogRefreshError(reason.message, text) : text("刷新失败", "Refresh failed"));
      }
    } finally {
      if (refreshRef.current === controller) { refreshRef.current = null; setSyncing(false); }
    }
  }, [podcastId, text, requireMember]);
  return { loadingMore, hasMore: canLoadMore, manualMore, historyLimited: historyEnabled && !hasMore && history.status === "limited", moreError, loadMore, podcast, setPodcast, episodes, loadingEpisodes, loadError, message, setMessage, syncing, refresh, reload: load };
}
