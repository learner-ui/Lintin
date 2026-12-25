"use client";

import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { api } from "../../../../lib/api";
import { betaReadOnly } from "../../../../features/beta/beta-mode";
import type { EpisodeDetail } from "./episode-types";

/** A usable knowledge workspace visit, not audio completion or scroll progress. */
export function useEpisodeReadState(
  episodeId: number,
  detail: EpisodeDetail | null,
  setDetail: Dispatch<SetStateAction<EpisodeDetail | null>>,
  onError: (message: string) => void,
  enabled = true,
) {
  const visited = useRef<number | null>(null);
  const loadedId = detail?.episode.id;
  const ready = Boolean(detail?.quality.workspace_ready);
  const isRead = Boolean(detail?.state.is_read);
  useEffect(() => {
    if (betaReadOnly || !enabled) return;
    if (loadedId !== episodeId || !ready || visited.current === episodeId) return;
    if (isRead) { visited.current = episodeId; return; }
    const controller = new AbortController();
    let frame = 0;
    const visit = () => {
      if (document.visibilityState !== "visible") return;
      frame = requestAnimationFrame(() => {
        if (visited.current === episodeId || controller.signal.aborted) return;
        visited.current = episodeId;
        void api<EpisodeDetail["state"]>(`/api/episodes/${episodeId}/state`, {
          method: "PUT", body: JSON.stringify({ is_read: true }), signal: controller.signal,
        }).then((state) => {
          if (controller.signal.aborted) return;
          // Merge only Read: an unrelated playback/star response must not be replayed.
          setDetail((current) => current?.episode.id === episodeId
            ? { ...current, state: { ...current.state, is_read: state.is_read } } : current);
        }).catch((error: unknown) => {
          if (!controller.signal.aborted) onError(error instanceof Error ? error.message : String(error));
        });
      });
    };
    visit();
    document.addEventListener("visibilitychange", visit);
    return () => {
      controller.abort();
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", visit);
    };
  }, [episodeId, loadedId, ready, isRead, setDetail, onError, enabled]);
}
