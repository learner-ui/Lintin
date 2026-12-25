import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { deviceLibraryState } from '../library/native-library';
import type { EpisodeMetadata } from '../library/episode-reader';

/** Like Web, only a visible, ready workspace visit marks Read; fetching a row never does. */
export function useDeviceReadState(episodeID: number, ready: boolean, episode: EpisodeMetadata | null,
  setEpisode: Dispatch<SetStateAction<EpisodeMetadata | null>>, onError: (message: string) => void) {
  const visited = useRef<number | null>(null);
  const state = episode?.id === episodeID ? episode.userState : undefined;
  useEffect(() => {
    if (!ready || !state || visited.current === episodeID) return;
    if (state.isRead) { visited.current = episodeID; return; }
    let disposed = false, frame = 0;
    const visit = () => {
      if (document.visibilityState !== 'visible') return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (disposed || visited.current === episodeID) return;
        visited.current = episodeID;
        void deviceLibraryState.set(state, 'isRead', true).then(next => {
          if (!disposed) setEpisode(current => current?.id === episodeID && (current.userState?.revision ?? -1) <= next.revision
            ? { ...current, userState: next } : current);
        }).catch(reason => { if (!disposed) onError(reason instanceof Error ? reason.message : String(reason)); });
      });
    };
    visit(); document.addEventListener('visibilitychange', visit);
    return () => { disposed = true; cancelAnimationFrame(frame); document.removeEventListener('visibilitychange', visit); };
  }, [episodeID, ready, state, setEpisode, onError]);
}
