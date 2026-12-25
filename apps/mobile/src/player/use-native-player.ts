import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { activeCloudCacheScope } from '../cloud/cloud-client';
import { peekCachedCatalogEpisode } from '../library/native-library';
import { requireDevice, type ClipReviewCommand } from '../library/native-library-plugin';
import { persistActivePlayerEpisode } from './active-player-snapshot';
import { createMobilePlayerClockStore, hasStructuralPlayerStateChanged } from './mobile-player-clock';
import { scopedPlaybackLibrary } from './scoped-playback-library';
import { idlePlayer } from './player-contract';
import { createPlayerConnection } from './player-connection';

export function useNativePlayer(scope = 'local') {
  const library = useMemo(() => scopedPlaybackLibrary(scope), [scope]);
  const clock = useMemo(() => createMobilePlayerClockStore(idlePlayer), [library]);
  const [state, setState] = useState(idlePlayer);
  const [error, setError] = useState<string | null>(null);
  const connection = useRef<ReturnType<typeof createPlayerConnection> | null>(null);
  useEffect(() => {
    setState(idlePlayer);
    const current = createPlayerConnection(
      {
        capabilities: () => { requireDevice(); return library.capabilities(); },
        playerState: () => library.playerState(),
        addListener: (event, callback) => library.addListener(event, callback),
      },
      next => {
        clock.update(next);
        setState(previous => (hasStructuralPlayerStateChanged(previous, next) ? next : previous));
      },
      setError,
    );
    connection.current = current;
    const resume = () => { if (document.visibilityState === 'visible') void current.refresh(); };
    const pageshow = () => { void current.refresh(); };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', pageshow);
    void current.start();
    return () => {
      current.dispose();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pageshow', pageshow);
      if (connection.current === current) connection.current = null;
    };
  }, [clock, library]);

  const snapshotEpisodeOnPlay = useCallback((episodeID: number, startAt?: number) => {
    const known = peekCachedCatalogEpisode(episodeID);
    if (known) {
      persistActivePlayerEpisode(activeCloudCacheScope() ?? scope, known, {
        positionSeconds: startAt !== undefined && Number.isFinite(startAt) && startAt >= 0 ? startAt : known.positionSeconds,
        durationSeconds: known.durationSeconds ?? null,
      });
    }
  }, [scope]);

  const refresh = useCallback(() => connection.current?.refresh() ?? Promise.resolve(), []);
  const playChecked = useCallback((episodeID: number, startAt?: number) => {
    snapshotEpisodeOnPlay(episodeID, startAt);
    return connection.current
      ? connection.current.run(() => library.playEpisode({ episodeID, ...(startAt == null ? {} : { startAt }) }), true)
      : Promise.reject(new Error('播放器尚未连接，请稍后重试。'));
  }, [library, snapshotEpisodeOnPlay]);
  const play = useCallback((episodeID: number, startAt?: number) => {
    snapshotEpisodeOnPlay(episodeID, startAt);
    return connection.current?.run(() => library.playEpisode({ episodeID, ...(startAt == null ? {} : { startAt }) })) ?? Promise.resolve();
  }, [library, snapshotEpisodeOnPlay]);
  const command = useCallback(
    (action: 'pause' | 'resume' | 'seek' | 'rate' | 'volume' | 'next' | 'previous', value?: number) =>
      connection.current?.run(() => library.playerCommand({ action, value })) ?? Promise.resolve(),
    [library],
  );
  const review = useCallback(
    (cmd: ClipReviewCommand) => connection.current?.run(() => library.clipReview(cmd)) ?? Promise.resolve(),
    [library],
  );
  const reviewChecked = useCallback(
    (cmd: ClipReviewCommand) => connection.current
      ? connection.current.run(() => library.clipReview(cmd), true)
      : Promise.reject(new Error('播放器尚未连接，请稍后重试。')),
    [library],
  );
  const getPosition = useCallback(() => clock.getPosition(), [clock]);

  return useMemo(() => ({
    state,
    error,
    clock,
    getPosition,
    /** Re-read the authoritative native snapshot (e.g. after a rejected media report). */
    refresh,
    playChecked,
    play,
    command,
    /** Clip Review targets the audible Clip; global commands above end an active review natively. */
    review,
    reviewChecked,
  }), [state, error, clock, getPosition, refresh, playChecked, play, command, review, reviewChecked]);
}
