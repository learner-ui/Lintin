import { useEffect, useRef, useState } from "react";
import { fetchRecentPlayback } from "./player-history-api";
import { toPlayerEpisode } from "./player-queue-api";
import type { PlayerApiRequest, PlayerEpisode } from "./player-types";

type UsePlayerHistoryOptions = {
  request: PlayerApiRequest;
  /** Guests browse without a session; personal history stays unfetched. */
  enabled?: boolean;
};

type RecentPlayback = {
  episode: PlayerEpisode;
  positionSeconds: number;
};

/** Loads the latest server-owned playback identity without starting media. */
export function usePlayerHistory({ request, enabled = true }: UsePlayerHistoryOptions) {
  const [recentPlayback, setRecentPlayback] = useState<RecentPlayback | null>();
  const requestVersionRef = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const requestVersion = ++requestVersionRef.current;
    void fetchRecentPlayback(request, controller.signal)
      .then((entry) => {
        if (controller.signal.aborted || requestVersionRef.current !== requestVersion) return;
        setRecentPlayback(entry ? {
          episode: toPlayerEpisode(entry.episode),
          positionSeconds: entry.positionSeconds,
        } : null);
      })
      .catch(() => {
        if (controller.signal.aborted || requestVersionRef.current !== requestVersion) return;
        // History restoration is best effort; no player is the honest fallback.
        setRecentPlayback(null);
      });
    return () => {
      controller.abort();
      if (requestVersionRef.current === requestVersion) requestVersionRef.current += 1;
    };
  }, [request, enabled]);

  // Disabled reads stay unfetched; the honest fallback is "no recent playback".
  return enabled ? recentPlayback : null;
}
