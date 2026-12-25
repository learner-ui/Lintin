import { useCallback, useEffect, useRef } from "react";
import type { PlayerEpisode } from "./player-types";
import type { PlaybackState, PlaybackSync } from "./playback-sync";
import { systemArtwork } from "./system-media-metadata";

type PreparedNext = { from: number; episode: PlayerEpisode; state: PlaybackState; version: number };

/** Prepare the known queue successor while the current audio is still active.
 * No playback, queue mutation or progress claim happens during preparation. */
export function usePreparedNext(current: PlayerEpisode | null, queue: PlayerEpisode[], sync: PlaybackSync | null, queueVersion: () => number) {
  const prepared = useRef<PreparedNext | null>(null);
  const request = useRef<AbortController | null>(null);
  const invalidate = useCallback(() => { request.current?.abort(); prepared.current = null; }, []);
  const next = current ? queue.find(item => item.id !== current.id) : undefined;
  const from = current?.id;
  useEffect(() => {
    invalidate();
    if (!from || !next || next.media?.kind === "youtube" || !sync) return;
    const controller = new AbortController();
    request.current = controller;
    const version = queueVersion();
    // Warm the next public cover while the current track keeps the page active.
    // This is a normal image load (no CORS canvas/readback), bounded to one item.
    const coverUrl = systemArtwork(next.imageUrl, window.location.href)[0]?.src;
    const cover = coverUrl ? new Image() : null;
    if (cover && coverUrl) {
      cover.decoding = "async";
      cover.onerror = () => { /* Keep playback available when the publisher's cover is unavailable. */ };
      cover.src = coverUrl;
    }
    void sync.previewNext(next.id, controller.signal).then(state => {
      if (!controller.signal.aborted && version === queueVersion()) prepared.current = { from, episode: next, state, version };
    }).catch(() => { /* A failed read disables immediate handoff; normal server advance remains available. */ });
    return () => { invalidate(); if (cover) { cover.onerror = null; cover.removeAttribute("src"); } };
  }, [from, next, sync, queueVersion, invalidate]);
  return { prepared, invalidate };
}
