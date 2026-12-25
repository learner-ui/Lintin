import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ClipReviewItem, ClipReviewState } from '../../../../web/features/player/player-types';
import type { DeviceClip } from '../clips/clip-client';
import type { useNativePlayer } from './use-native-player';

type Playback = ReturnType<typeof useNativePlayer>;
export const clipReviewItem = (clip: DeviceClip): ClipReviewItem => ({ id: clip.id, episodeId: clip.episode_id, title: clip.title,
  episodeTitle: clip.episode_title, podcastTitle: clip.podcast_title, imageUrl: clip.episode_image_url || clip.podcast_image_url,
  durationSeconds: clip.end_seconds - clip.start_seconds });

/**
 * Native owns the review queue, index, autoplay and playback; React keeps only display metadata.
 * After a WebView reload the metadata is re-read from the native repository.
 */
export function useNativeClipReview(playback: Playback, readClips: (ids: string[], signal: AbortSignal) => Promise<DeviceClip[]>) {
  const [items, setItems] = useState(() => new Map<string, ClipReviewItem>());
  const playbackRef = useRef(playback);
  useEffect(() => { playbackRef.current = playback; }, [playback]);
  const native = playback.state.clipReview;
  const missing = native?.clipIDs.filter(id => !items.has(id)).join(',') ?? '';
  useEffect(() => {
    if (!missing) return;
    const controller = new AbortController();
    readClips(missing.split(','), controller.signal).then(clips => {
      if (controller.signal.aborted) return;
      setItems(current => {
        const next = new Map(current);
        clips.forEach(clip => next.set(clip.id, clipReviewItem(clip)));
        return next;
      });
    }).catch(() => { /* The review keeps playing natively; the player waits for readable metadata. */ });
    return () => controller.abort();
  }, [missing, readClips]);
  const start = useCallback((next: ClipReviewItem[], index = 0) => {
    if (!next.length) return;
    setItems(current => { const map = new Map(current); next.forEach(item => map.set(item.id, item)); return map; });
    void playbackRef.current.review({ action: 'start', clipIDs: next.map(item => item.id), index: Math.min(next.length - 1, Math.max(0, index)) });
  }, []);
  const state = useMemo((): ClipReviewState | null => native && native.clipIDs.every(id => items.has(id))
    ? { items: native.clipIDs.map(id => items.get(id)!), index: native.index, autoplayNext: native.autoplayNext } : null, [native, items]);
  return useMemo(() => ({ state, start }), [state, start]);
}
