import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import { PlayerHotkeysDialog } from '../../../../web/components/PlayerHotkeysDialog';
import { ClipReviewPlayer } from '../../../../web/components/ClipReviewPlayer';
import type { ClipReviewState } from '../../../../web/features/player/player-types';
import { ActionNotice } from '../../../../web/components/ActionNotice';
import { usePlayerHotkeys } from '../../../../web/features/player/use-player-hotkeys';
import type { usePlayerOverlays } from '../../../../web/features/player/use-player-overlays';
import { shouldCollapsePlayerOnEpisodeEntry, isEpisodeDetailPathname, buildPlayerTranscriptDestination } from '../../../../web/features/player/player-route-lifecycle';
import { useWorkspaceAvailability } from '../../../../web/features/workspace/use-workspace-availability';
import { useWorkspaceLayoutPreference } from '../../../../web/features/workspace/use-workspace-layout-preference';
import { resolveWorkspaceLayout } from '../../../../web/features/workspace/workspace-layout-preference';
import { hashRouteURL } from '../navigation/hash-route-url';
import { episodePresentation, type CatalogEpisode } from '../library/catalog';
import { peekCachedCatalogEpisode, readDeviceEpisode } from '../library/native-library';
import { MobileShell } from '../navigation/MobileShell';
import {
  createActivePlayerPersistenceScheduler,
  nextPlaybackNoticeState,
  POSITION_PERSIST_INTERVAL_MS,
  readPersistedActivePlayerSession,
  readPersistedPlayerEpisode,
  resolveResumePosition,
  sanitizePlaybackErrorNotice,
  toggleMobileEpisodePlayback,
} from './active-player-snapshot';
import { useMobilePlayback } from './MobilePlaybackProvider';
import { useMobileClipReviewPosition, useMobileQuantizedEpisodePosition } from './mobile-player-clock';
import type { useNativePlayer } from './use-native-player';
import { useQueueMetadata } from './use-queue-metadata';
import { NativePlayerSurface } from './NativePlayerSurface';
import { NativePlayerSettings } from './NativePlayerSettings';
import { NativeQueueDrawer } from './NativeQueueDrawer';
import { activeCloudCacheScope } from '../cloud/cloud-client';
import { useCloudMode } from '../cloud/CloudModeProvider';

function MobileClipReviewSurface({
  review,
  playback,
  text,
}: {
  review: ClipReviewState;
  playback: ReturnType<typeof useNativePlayer>;
  text: (zh: string, en: string) => string;
}) {
  const clipReview = playback.state.clipReview;
  const clipPosition = useMobileClipReviewPosition(playback.clock, Boolean(clipReview));
  if (!clipReview) return null;
  return (
    <ClipReviewPlayer
      review={review}
      text={text}
      currentTime={clipPosition}
      duration={clipReview.duration ?? review.items[review.index].durationSeconds}
      playing={clipReview.status === 'playing'}
      rate={playback.state.rate}
      volume={playback.state.volume}
      onEnd={() => { void playback.review({ action: 'end' }); }}
      onMove={index => { void playback.review({ action: 'move', index }); }}
      onSeek={seconds => { void playback.review({ action: 'seek', value: Math.max(0, seconds) }); }}
      onToggleAutoplay={() => { void playback.review({ action: 'autoplay', value: !review.autoplayNext }); }}
      onTogglePlay={() => { void playback.review({ action: clipReview.status === 'playing' ? 'pause' : 'play' }); }}
      onRateChange={rate => { void playback.command('rate', rate); }}
      onVolumeChange={volume => { void playback.command('volume', volume); }}
    />
  );
}

function MobilePlayerHotkeys({
  episode,
  playback,
  overlays,
  navigate,
}: {
  episode: CatalogEpisode | undefined;
  playback: ReturnType<typeof useNativePlayer>;
  overlays: ReturnType<typeof usePlayerOverlays>;
  navigate: (href: string) => void;
}) {
  const isCurrent = Boolean(episode && playback.state.episodeID === episode.id);
  const quantizedPosition = useMobileQuantizedEpisodePosition(
    playback.clock,
    episode?.id ?? 0,
    isCurrent,
  );
  const effectivePosition = isCurrent
    ? quantizedPosition
    : episode
      ? (resolveResumePosition(episode, playback.state) ?? 0)
      : 0;
  const router = useMemo(() => ({ push: (href: string) => { void navigate(href); } }), [navigate]);
  const current = useMemo(() => (episode ? episodePresentation(episode).player : null), [episode]);
  const seek = useCallback((seconds: number) => {
    if (!episode) return;
    const clamped = Math.max(0, seconds);
    if (playback.state.episodeID === episode.id && playback.state.status !== 'idle' && playback.state.status !== 'failed') {
      void playback.command('seek', clamped);
    } else {
      void playback.play(episode.id, clamped);
    }
  }, [episode, playback]);
  const setRate = useCallback((value: number | ((prev: number) => number)) => {
    void playback.command('rate', typeof value === 'function' ? value(playback.state.rate) : value);
  }, [playback]);
  const togglePlay = useCallback(() => {
    if (!episode) return;
    toggleMobileEpisodePlayback(episode, playback);
  }, [episode, playback]);

  const effectivePositionRef = useRef(effectivePosition);
  useEffect(() => {
    effectivePositionRef.current = effectivePosition;
  }, [effectivePosition]);
  const getCurrentTime = useCallback(() => effectivePositionRef.current, []);

  usePlayerHotkeys({
    router,
    current,
    getCurrentTime,
    ...overlays,
    settingsMounted: overlays.settingsPresence !== 'unmounted',
    seek,
    setRate,
    togglePlay,
  });
  return null;
}

/** Persistent product surfaces share the native connection owned above the route tree. */
export function MobilePlaybackShell({ children }: { children: ReactNode }) {
  const { playback, queue, overlays, clipReview, youtube } = useMobilePlayback();
  const { state: libraryMode } = useCloudMode();
  const metadata = useQueueMetadata(queue.state, libraryMode.scope);
  const { text } = useLanguage();
  const route = useLocation();
  const { preference, desktop } = useWorkspaceLayoutPreference();
  const available = useWorkspaceAvailability(Number(route.pathname.split('/').at(-1)));
  const workspaceMode = isEpisodeDetailPathname(route.pathname) && available === true
    && resolveWorkspaceLayout(new URLSearchParams(route.search).get('layout'), preference, desktop, available) === 'player';
  const navigate = useNavigate();
  const handleBack = useCallback(() => { void navigate(-1); }, [navigate]);
  const previousPath = useRef(route.pathname);
  const { closeSurfacesForNavigation } = overlays;
  useEffect(() => {
    if (shouldCollapsePlayerOnEpisodeEntry(previousPath.current, route.pathname)) closeSurfacesForNavigation();
    previousPath.current = route.pathname;
  }, [route.pathname, closeSurfacesForNavigation]);

  const cacheScope = activeCloudCacheScope() ?? libraryMode.scope;
  const activeEpisodeID = playback.state.episodeID;
  const coldPersistedSession = activeEpisodeID == null && playback.state.sequence === 0
    ? readPersistedActivePlayerSession(cacheScope)
    : null;
  const targetEpisodeID = activeEpisodeID ?? coldPersistedSession?.episode.id ?? null;

  const queuedEpisode = targetEpisodeID ? metadata.episodes.find(item => item.id === targetEpisodeID) : undefined;
  const [fallbackEpisode, setFallbackEpisode] = useState<CatalogEpisode | null>(null);
  const { retry: retryMetadata, error: metadataError } = metadata;

  const cachedEpisode = targetEpisodeID
    ? readPersistedPlayerEpisode(cacheScope, targetEpisodeID) ?? peekCachedCatalogEpisode(targetEpisodeID)
    : null;

  useEffect(() => {
    if (!activeEpisodeID) {
      setFallbackEpisode(null);
      return;
    }
    if (queuedEpisode) return;
    const controller = new AbortController();
    void readDeviceEpisode(activeEpisodeID, controller.signal)
      .then(loaded => {
        if (!controller.signal.aborted) setFallbackEpisode(loaded);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [activeEpisodeID, queuedEpisode]);

  const episode = queuedEpisode
    ?? (fallbackEpisode?.id === targetEpisodeID ? fallbackEpisode : undefined)
    ?? cachedEpisode
    ?? undefined;

  const persistenceScheduler = useMemo(
    () => createActivePlayerPersistenceScheduler({ intervalMs: POSITION_PERSIST_INTERVAL_MS }),
    [],
  );
  const latestPersistContextRef = useRef({ cacheScope, episode });
  latestPersistContextRef.current = { cacheScope, episode };

  useEffect(() => {
    if (!episode || playback.state.episodeID !== episode.id) return;
    const snap = playback.clock.getSnapshot();
    const pos = snap.episodeID === episode.id && snap.position > 0
      ? snap.position
      : playback.state.position > 0
        ? playback.state.position
        : episode.positionSeconds;
    persistenceScheduler.record({
      scope: cacheScope,
      episode,
      status: playback.state.status,
      positionSeconds: pos,
      durationSeconds: playback.state.duration ?? snap.duration ?? episode.durationSeconds ?? null,
    });
  }, [
    cacheScope,
    episode,
    persistenceScheduler,
    playback.clock,
    playback.state.episodeID,
    playback.state.status,
    playback.state.position,
    playback.state.duration,
  ]);

  useEffect(() => {
    const unsubscribe = playback.clock.subscribe(() => {
      const { cacheScope: scope, episode: activeEp } = latestPersistContextRef.current;
      const snap = playback.clock.getSnapshot();
      if (!activeEp || snap.episodeID !== activeEp.id) return;
      persistenceScheduler.record({
        scope,
        episode: activeEp,
        status: snap.status,
        positionSeconds: snap.position > 0 ? snap.position : activeEp.positionSeconds,
        durationSeconds: snap.duration ?? activeEp.durationSeconds ?? null,
      });
    });
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        persistenceScheduler.flush();
      }
    };
    const handlePageHide = () => {
      persistenceScheduler.flush();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      persistenceScheduler.flush();
    };
  }, [persistenceScheduler, playback.clock]);

  const handleOpenTranscript = useCallback(() => {
    if (!episode) return;
    closeSurfacesForNavigation();
    const livePos = playback.state.episodeID === episode.id
      ? playback.getPosition()
      : (resolveResumePosition(episode, playback.state) ?? 0);
    const href = buildPlayerTranscriptDestination({
      currentHref: hashRouteURL(new URL(window.location.href)).href,
      episodeId: episode.id,
      seconds: Math.floor(livePos),
      useSplitLayout: desktop,
    });
    const destination = new URL(href, window.location.href);
    // Native also consumes zero-second repeat requests, via the distinct request key.
    destination.searchParams.set('locate', String(Math.floor(livePos)));
    void navigate(`${destination.pathname}${destination.search}`, {
      state: { readerRequest: crypto.randomUUID() },
      preventScrollReset: true,
      replace: route.pathname === `/dashboard/episodes/${episode.id}`,
    });
  }, [closeSurfacesForNavigation, desktop, episode, navigate, playback, route.pathname]);

  // Web shows no inline loading text; the player's own state reflects loading. Native failures stay visible through
  // Web's transient ActionNotice (fixed, no layout shift), deduplicated and cleared immediately once recovered.
  const primaryError = playback.error ?? playback.state.error ?? queue.error;
  const rawError = primaryError ?? metadata.error;
  const filteredError = sanitizePlaybackErrorNotice(rawError, {
    playerStatus: playback.state.status,
    queueDrawerOpen: overlays.drawer === 'queue',
    isMetadataErrorOnly: !primaryError && Boolean(metadata.error),
  });
  const [notice, setNotice] = useState<{ message: string; sequence: number; lastSeenKey: string | null }>({
    message: '',
    sequence: 0,
    lastSeenKey: null,
  });
  useEffect(() => {
    setNotice(previous => nextPlaybackNoticeState(previous, filteredError));
  }, [filteredError]);

  // The queue drawer shows a metadata failure in Web's own slot; opening it retries the read.
  useEffect(() => { if (overlays.drawer === 'queue' && metadataError) retryMetadata(); }, [overlays.drawer, metadataError, retryMetadata]);
  if (route.pathname === '/login') return <>{children}</>;
  return <>
    <MobilePlayerHotkeys episode={episode} playback={playback} overlays={overlays} navigate={navigate} />
    <MobileShell pathname={route.pathname} navigate={navigate} back={handleBack} openHotkeys={overlays.openHotkeys}>
      {children}
    </MobileShell>
    <ActionNotice message={notice.message} sequence={notice.sequence} />
    {clipReview.state && playback.state.clipReview ? (
      <MobileClipReviewSurface review={clipReview.state} playback={playback} text={text} />
    ) : null}
    {episode && <NativePlayerSurface episode={episode} playback={playback} youtube={youtube} {...overlays}
      workspaceMode={workspaceMode}
      settingsOpen={overlays.settingsPresence === 'open'} text={text}
      onCollapse={overlays.collapseExpandedPlayer} onExpand={overlays.openExpandedPlayer}
      onOpenSettings={overlays.openSettings} onOpenQueue={overlays.openQueueDrawer}
      onOpenTranscript={handleOpenTranscript} />}
    <NativePlayerSettings playback={playback} presence={overlays.settingsPresence} text={text} onClose={overlays.closeSettings} />
    {overlays.drawer === 'queue' && <NativeQueueDrawer queue={queue} playback={playback} episodes={metadata.episodes}
      activeEpisode={episode} metadataLoading={metadata.loading} metadataError={metadata.error}
      state={overlays.queuePresence === 'open' ? 'open' : 'closed'}
      onClose={overlays.closeDrawer} text={text} />}
    {overlays.hotkeysOpen && <PlayerHotkeysDialog onClose={overlays.closeHotkeys} />}
  </>;
}
