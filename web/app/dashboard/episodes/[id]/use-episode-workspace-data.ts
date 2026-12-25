"use client";
import { useHostedSession } from "../../../../features/accounts/session-context";
import type { PublicEpisodeResponse } from "../../../../lib/public-view";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, ApiError } from "../../../../lib/api";
import { loginUrl } from "../../../../features/accounts/hosted-mode";
import { validateEpisodeDetailResponse } from "../../../../lib/api-response-validators";
import type { EpisodeDetail } from "./episode-types";
import { useEpisodeReadState } from "./use-episode-read-state";
import {
  consumeWarmEpisodeWorkspace,
  forgetEpisodeWorkspace,
  readEpisodeWorkspaceCache,
  rememberEpisodeWorkspace,
  updateEpisodeWorkspaceSnapshot,
  warmEpisodeWorkspace,
} from "./episode-workspace-cache";

function episodeDetailPath(episodeId: number) {
  return `/api/episodes/${episodeId}?include_related=false`;
}

export function warmEpisodeDetailOverHttp(episodeId: number, scope = "local", guest = false) {
  return warmEpisodeWorkspace(
    episodeId,
    () => guest
      ? api<PublicEpisodeResponse>(`/api/public/episodes/${episodeId}?include_related=false`).then((res) => res.detail!)
      : api<EpisodeDetail>(episodeDetailPath(episodeId), undefined, validateEpisodeDetailResponse),
    undefined,
    scope,
  );
}

function preserveDeferredRelated(
  current: EpisodeDetail | null,
  next: EpisodeDetail,
): EpisodeDetail {
  if (!current || current.episode.id !== next.episode.id) return next;
  return { ...next, related: current.related };
}

function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === "AbortError";
}

type UseEpisodeWorkspaceDataOptions = {
  episodeId: number;
  initialPublic?: EpisodeDetail;
  onError: (message: string) => void;
};

export function useEpisodeWorkspaceData({
  episodeId, initialPublic,
  onError,
}: UseEpisodeWorkspaceDataOptions) {
  const session = useHostedSession();
  const guest = session.mode !== "member" && session.mode !== "local";
  const scope = session.user ? `${session.user.id}:${session.user.created_at}` : guest ? "guest" : "local";
  const [detail, setDetail] = useState<EpisodeDetail | null>(() => guest ? initialPublic ?? null : null);
  useEpisodeReadState(episodeId, detail, setDetail, onError, !guest);
  const activeEpisodeIdRef = useRef(episodeId);
  const refreshControllersRef = useRef(new Set<AbortController>());

  useEffect(() => {
    if (detail) updateEpisodeWorkspaceSnapshot(detail, scope);
  }, [detail, scope]);

  useLayoutEffect(() => {
    activeEpisodeIdRef.current = episodeId;
  }, [episodeId]);

  const mergeDetail = useCallback((nextDetail: EpisodeDetail) => {
    if (activeEpisodeIdRef.current !== nextDetail.episode.id) return;
    setDetail((current) => preserveDeferredRelated(current, nextDetail));
  }, []);

  const requestDetail = useCallback(async (signal?: AbortSignal, useCache = false) => {
    const requestedEpisodeId = episodeId;
    const cached = useCache ? readEpisodeWorkspaceCache(episodeId, Date.now(), scope) : null;
    if (cached) {
      let authorized: EpisodeDetail | null = null;
      if (guest) {
        const metadata = await api<{ episode: { sample: boolean } }>(`/api/public/episodes/${episodeId}/metadata`, { signal });
        if (metadata.episode.sample) authorized = cached;
      } else {
        const state = await api<EpisodeDetail["state"] & { account_scope: string; can_read_content: boolean }>(`/api/episodes/${episodeId}/state`, { signal });
        if (state.account_scope === scope && state.can_read_content) authorized = { ...cached, state };
      }
      if (signal?.aborted || activeEpisodeIdRef.current !== requestedEpisodeId) return;
      if (authorized) { mergeDetail(authorized); return authorized; }
      forgetEpisodeWorkspace(episodeId, scope);
    }
    const warmed = useCache && !signal?.aborted
      ? consumeWarmEpisodeWorkspace(requestedEpisodeId, Date.now(), scope)
      : null;
    const nextDetail = warmed
      ? await warmed
      : guest
        ? (await api<PublicEpisodeResponse>(`/api/public/episodes/${requestedEpisodeId}?include_related=false`, { signal })).detail!
        : await api<EpisodeDetail>(
            episodeDetailPath(requestedEpisodeId),
            { signal },
            validateEpisodeDetailResponse,
          );
    if (signal?.aborted || activeEpisodeIdRef.current !== requestedEpisodeId) return nextDetail;
    rememberEpisodeWorkspace(nextDetail, Date.now(), scope);
    mergeDetail(nextDetail);
    return nextDetail;
  }, [episodeId, mergeDetail, guest, scope]);

  const refreshDetail = useCallback(async () => {
    const controller = new AbortController();
    refreshControllersRef.current.add(controller);
    try {
      return await requestDetail(controller.signal);
    } finally {
      refreshControllersRef.current.delete(controller);
    }
  }, [requestDetail]);

  useEffect(() => {
    // Keep the public shell while identity is unknown, but do not fetch a
    // guest-only body for a member route and then replace it a second time.
    if (session.mode === "loading") return;
    const controller = new AbortController();
    // The next frame avoids duplicate transport during development Strict
    // Mode replay while preserving abort on a real episode route change.
    const detailFrame = window.requestAnimationFrame(() => {
      void requestDetail(controller.signal, true).catch((error: unknown) => {
        if (controller.signal.aborted || isAbortError(error)) return;
        if (session.mode === "guest" && error instanceof ApiError && error.loginRequired) {
          window.location.assign(loginUrl(`${window.location.pathname}${window.location.search}`));
          return;
        }
        forgetEpisodeWorkspace(episodeId, scope);
        onError(error instanceof Error ? error.message : String(error));
      });
    });
    return () => {
      controller.abort();
      window.cancelAnimationFrame(detailFrame);
    };
  }, [episodeId, onError, requestDetail, session.mode, scope]);

  const loadedEpisodeId = detail?.episode.id;
  useEffect(() => {
    if (loadedEpisodeId !== episodeId) return;
    const controller = new AbortController();
    // Related Episodes is below the fold and must not delay the usable
    // workspace. Its failure is intentionally non-blocking.
    const relatedFrame = window.requestAnimationFrame(() => {
      const path = guest ? `/api/public/episodes/${episodeId}/related` : `/api/episodes/${episodeId}/related`;
      api<EpisodeDetail["related"]>(path, { signal: controller.signal })
        .then((related) => {
          if (controller.signal.aborted || activeEpisodeIdRef.current !== episodeId) return;
          setDetail((current) => current?.episode.id === episodeId
            ? { ...current, related }
            : current);
        })
        .catch(() => undefined);
    });
    return () => {
      controller.abort();
      window.cancelAnimationFrame(relatedFrame);
    };
  }, [episodeId, loadedEpisodeId, guest]);

  useEffect(() => () => {
    for (const controller of refreshControllersRef.current) controller.abort();
    refreshControllersRef.current.clear();
  }, [episodeId]);

  return {
    detail,
    mergeDetail,
    refreshDetail,
    setDetail,
  };
}
