"use client";

import Link from "../features/accounts/episode-link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  createContext,
  use,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  Suspense,
  type ComponentProps,
  type ReactNode,
} from "react";
import { api, audioUrl, clipUrl } from "../lib/api";
import { useRequireMember } from "../features/accounts/member-action";
import { useHostedSession } from "../features/accounts/session-context";
import { betaReadOnly } from "../features/beta/beta-mode";
import { GlobalPlayer } from "./GlobalPlayer";
import { useLanguage } from "./LanguageProvider";
import { PlayerQueueDrawer } from "./PlayerQueueDrawer";
import { PlayerHotkeysDialog } from "./PlayerHotkeysDialog";
import { ClipReviewPlayer } from "./ClipReviewPlayer";
import { PlayerSettingsDialog } from "./PlayerSettingsDialog";
import type {
  ClipReviewItem,
  ClipReviewState,
  PlayerEpisode,
  PlayerMediaCommand,
  PlayerQueueAddition,
} from "../features/player/player-types";
import { usePlayerHotkeys } from "../features/player/use-player-hotkeys";
import { usePlayerHistory } from "../features/player/use-player-history";
import { useClipReview } from "../features/player/use-clip-review";
import { usePlayerMedia } from "../features/player/use-player-media";
import { usePlayerOverlays } from "../features/player/use-player-overlays";
import { usePlayerQueue } from "../features/player/use-player-queue";
import { usePlayerQueueFeedback } from "../features/player/use-player-queue-feedback";
import { usePlayerProgress } from "../features/player/use-player-progress";
import { PlaybackSync } from "../features/player/playback-sync";
import { EpisodeActionNotice } from "../app/dashboard/episodes/[id]/episode-action-notice";
import {
  buildPlayerTranscriptDestination,
  isEpisodeDetailPathname,
  PLAYER_TRANSCRIPT_SPLIT_MEDIA_QUERY,
  shouldCollapsePlayerOnEpisodeEntry,
} from "../features/player/player-route-lifecycle";
import { resolveWorkspaceLayout } from "../features/workspace/workspace-layout-preference";
import { useWorkspaceLayoutPreference } from "../features/workspace/use-workspace-layout-preference";
import { useWorkspaceAvailability } from "../features/workspace/use-workspace-availability";
import { useYouTubeMedia } from "../features/player/use-youtube-media";
import { useSystemMediaMetadata } from "../features/player/use-system-media-metadata";
import { usePlayerVolume } from "../features/player/use-player-volume";
import { requiresSameOriginPlayback } from "../features/player/playback-source";
import { useAudioOutputState } from "../features/player/use-audio-output-state";
import { createPlayerClockStore, type PlayerClockStore } from "../features/player/player-clock-store";
import { prefetchWebRoute } from "../features/navigation/web-route-intent";

export type { ClipReviewItem, PlayerEpisode, TranscriptSegment } from "../features/player/player-types";

type WorkspaceTranscriptHandler = (episode: PlayerEpisode, seconds: number) => void;

type PlayerContextValue = {
  current: PlayerEpisode | null;
  currentTime: number;
  duration: number;
  playing: boolean;
  settingsOpen: boolean;
  mediaCommand: PlayerMediaCommand | null;
  videoVisible: boolean;
  queue: PlayerEpisode[];
  clipReview: ClipReviewState | null;
  startClipReview: (items: ClipReviewItem[], index?: number) => void;
  endClipReview: () => void;
  playEpisode: (episode: PlayerEpisode, startSeconds?: number) => void;
  playOfflineEpisode: (episode: PlayerEpisode, blobUrl: string, startSeconds: number) => void;
  seek: (seconds: number) => void;
  togglePlay: () => void;
  refreshQueue: () => Promise<void>;
  addToQueue: (episodeId: number, position: "next" | "end") => Promise<void>;
  showQueueAddition: (item: PlayerQueueAddition) => void;
  openQueue: () => void;
  openSettings: () => void;
  openTranscript: (episode?: PlayerEpisode) => boolean | void;
  registerWorkspaceTranscriptHandler: (handler: WorkspaceTranscriptHandler) => () => void;
  openHotkeys: () => void;
  toggleVideo: () => void;
  reportMediaTime: (seconds: number) => void;
  reportMediaDuration: (seconds: number) => void;
  reportMediaPlaying: (playing: boolean) => void;
  reportMediaEnded: () => void;
};

export type PlayerControlContextValue = Omit<PlayerContextValue, "currentTime">;
export const PlayerContext = createContext<PlayerContextValue | null>(null);
export const PlayerControlContext = createContext<PlayerControlContextValue | null>(null);
const PlayerClockStoreContext = createContext<PlayerClockStore | null>(null);

function RouteAwareGlobalPlayer(props: Omit<ComponentProps<typeof GlobalPlayer>, "mediaSurfaceActive" | "workspaceMode" | "Link">) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { preference, desktop } = useWorkspaceLayoutPreference();
  const workspaceReady = useWorkspaceAvailability(Number(pathname.split("/").at(-1)));
  const workspaceMode = isEpisodeDetailPathname(pathname)
    && resolveWorkspaceLayout(searchParams.get("layout"), preference, desktop, workspaceReady) === "player";
  return <GlobalPlayer
    {...props}
    Link={Link}
    mediaSurfaceActive={!workspaceMode || props.current.media?.kind === "youtube"}
    workspaceMode={workspaceMode}
  />;
}

export function PlayerProvider({ children }: { children: ReactNode }) {
  const { text } = useLanguage();
  const pathname = usePathname();
  const router = useRouter();
  const session = useHostedSession();
  const sessionMode = session.mode;
  const requireMember = useRequireMember();
  const guestPlayback = sessionMode !== "member" && sessionMode !== "local";
  const audioRef = useRef<HTMLAudioElement>(null);
  const previousPathnameRef = useRef<string | null>(pathname);
  const workspaceTranscriptHandlerRef = useRef<WorkspaceTranscriptHandler | null>(null);
  const [current, setCurrent] = useState<PlayerEpisode | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [mediaDuration, setMediaDuration] = useState(0);
  const [playbackError, setPlaybackError] = useState("");
  const accountScope = session.user ? `${session.user.id}:${session.user.created_at}` : "local";
  const sync = useMemo(() => guestPlayback || betaReadOnly ? null : new PlaybackSync(api, accountScope,
    typeof window !== "undefined" ? window.localStorage : undefined, setPlaybackError), [accountScope, guestPlayback]);
  const dismissPlaybackError = useCallback(() => setPlaybackError(""), []);
  const historyRestoredRef = useRef(false);
  const recentPlayback = usePlayerHistory({ request: api, enabled: !guestPlayback });
  const {
    clearQueue, queue, queueError, runQueueOperation, isQueueIdle, queueVersion,
    addToQueue, refreshQueue, reorderQueue, removeQueueEpisode, saveQueueAsList,
  } = usePlayerQueue({ current, request: api, text, readOnly: betaReadOnly || guestPlayback, enabled: !guestPlayback, authorize: requireMember });
  const {
    handleAudioLoadedMetadata, handleAudioPause, handleAudioPlay,
    handleAudioTimeUpdate, handleAudioSeeked, flushProgress, reportMediaPlaying,
  } = usePlayerProgress({
    sync,
    audioRef,
    current,
    currentTime,
    setCurrentTime,
    setMediaDuration,
    setPlaying,
  });
  const {
    collapseButtonRef, compactCoverRef, compactQueueRef, compactTitleRef, settingsTriggerRef,
    drawer, queuePresence, expanded, hotkeysOpen, settingsPresence,
    closeDrawer, closeHotkeys, closeSettings, closeSurfacesForNavigation,
    collapseExpandedPlayer, openExpandedPlayer, openHotkeys, openQueueDrawer, openSettings,
  } = usePlayerOverlays();
  const { dispatchMediaCommand, mediaCommand, toggleVideo, videoVisible } = useYouTubeMedia();
  const { feedback: queueFeedback, showQueueAddition } = usePlayerQueueFeedback();

  useEffect(() => {
    const previousPathname = previousPathnameRef.current;
    previousPathnameRef.current = pathname;
    if (shouldCollapsePlayerOnEpisodeEntry(previousPathname, pathname)) closeSurfacesForNavigation();
  }, [closeSurfacesForNavigation, pathname]);
  useEffect(() => {
    if (!guestPlayback && current?.id && Number.isSafeInteger(current.id) && current.id > 0) prefetchWebRoute(router, `/dashboard/episodes/${current.id}`);
  }, [current?.id, guestPlayback, router]);

  // startClipReview is part of PlayerControlContext. Keep its dependencies stable on clock ticks.
  const pauseGlobalMedia = useCallback(() => audioRef.current?.pause(), []);
  const clipReviewState = useClipReview({
    clipUrl,
    dispatchMediaCommand,
    pauseGlobalMedia,
    setGlobalPlaying: setPlaying,
  });
  const {
    clipAudioRef, clipReview, clipReviewCurrentTime, clipReviewDuration, clipReviewPlaying,
    startClipReview, toggleClipReviewAutoplay, moveClipReview, endClipReview, seekClipReview,
    toggleClipReviewPlay, pauseClipReview, reportClipLoaded, reportClipPlaying, reportClipTime, reportClipEnded,
  } = clipReviewState;
  const { volume, changeVolume: setVolume, needsGain, preparePlayback, outputStatus } = usePlayerVolume(audioRef, clipAudioRef, setPlaybackError);
  const relayPlayback = requiresSameOriginPlayback(needsGain,
    typeof navigator === "undefined" ? "" : navigator.userAgent,
    typeof navigator === "undefined" ? "" : navigator.platform,
    typeof navigator === "undefined" ? 0 : navigator.maxTouchPoints);
  const playbackSourceUrl = useCallback((id: number) => `${audioUrl(id)}${relayPlayback ? "?stream=1" : ""}`, [relayPlayback]);
  const { playEpisode, playOfflineEpisode, reportMediaEnded, replaceRemovedEpisode, restoreEpisode, seek, togglePlay } = usePlayerMedia({
    audioRef, current, duration: mediaDuration || current?.durationSeconds || 0, playing, queue,
    setCurrent, setCurrentTime, setMediaDuration, setPlaying, dispatchMediaCommand, pauseClipReview,
    sourceUrl: playbackSourceUrl, preparePlayback, outputStatus,
    sync, flushProgress, refreshQueue, runQueueOperation, isQueueIdle, queueVersion, onError: setPlaybackError,
  });

  useEffect(() => {
    if (current) { historyRestoredRef.current = true; return; }
    if (historyRestoredRef.current || !recentPlayback) return;
    historyRestoredRef.current = true;
    let cancelled = false;
    if (sync) void sync.restore(recentPlayback.episode.id).then(state => {
      if (!cancelled) restoreEpisode(recentPlayback.episode, state.playback_finished ? 0 : state.play_position_seconds, true);
    }).catch(() => { if (!cancelled) restoreEpisode(recentPlayback.episode, recentPlayback.positionSeconds, true); });
    else restoreEpisode(recentPlayback.episode, recentPlayback.positionSeconds, true);
    return () => { cancelled = true; };
  }, [current, recentPlayback, restoreEpisode, sync]);

  const removeQueuedEpisode = useCallback(async (episode: PlayerEpisode) => {
    const remaining = await removeQueueEpisode(episode);
    replaceRemovedEpisode(episode.id, remaining[0] ?? null);
  }, [removeQueueEpisode, replaceRemovedEpisode]);
  const refreshQueueAction = useCallback(async () => { await refreshQueue(); }, [refreshQueue]);

  const openTranscript = useCallback((episode?: PlayerEpisode) => {
    const target = episode ?? current;
    if (!target) return false;
    const targetId = Number(target.id);
    if (!Number.isSafeInteger(targetId) || targetId <= 0) return false;
    closeSurfacesForNavigation();
    const observedTime = target.media?.kind === "youtube"
      ? currentTime
      : audioRef.current?.currentTime ?? currentTime;
    const destination = buildPlayerTranscriptDestination({
      currentHref: window.location.href,
      episodeId: targetId,
      seconds: observedTime,
      useSplitLayout: window.matchMedia(PLAYER_TRANSCRIPT_SPLIT_MEDIA_QUERY).matches,
    });
    const currentDestination = `${window.location.pathname}${window.location.search}`;
    if (currentDestination === destination) return true;
    if (window.location.pathname === "/dashboard/episodes") {
      const destinationPath = new URL(destination, window.location.origin).pathname;
      window.dispatchEvent(new CustomEvent("pnlab:library-return-capture", { detail: { href: destinationPath } }));
    }
    router.push(destination, { scroll: false });
    return true;
  }, [closeSurfacesForNavigation, current, currentTime, router]);

  const registerWorkspaceTranscriptHandler = useCallback((handler: WorkspaceTranscriptHandler) => {
    workspaceTranscriptHandlerRef.current = handler;
    return () => {
      if (workspaceTranscriptHandlerRef.current === handler) workspaceTranscriptHandlerRef.current = null;
    };
  }, []);

  const openPlayerSurfaceTranscript = useCallback((episode?: PlayerEpisode) => {
    const target = episode ?? current;
    if (target && workspaceTranscriptHandlerRef.current) {
      workspaceTranscriptHandlerRef.current(target, currentTime);
      return true;
    }
    return openTranscript(episode);
  }, [current, currentTime, openTranscript]);

  const clockStore = useMemo(() => createPlayerClockStore(0), []);

  usePlayerHotkeys({
    router, current, getCurrentTime: clockStore.getTime, drawer, expanded, hotkeysOpen,
    settingsMounted: settingsPresence !== "unmounted",
    closeDrawer, closeHotkeys, collapseExpandedPlayer, openHotkeys, seek, setRate, togglePlay,
  });

  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = rate;
    if (clipAudioRef.current) clipAudioRef.current.playbackRate = rate;
  }, [clipAudioRef, rate]);

  const latestHandlersRef = useRef({ openTranscript, reportMediaPlaying });
  useEffect(() => {
    clockStore.setTime(currentTime);
    latestHandlersRef.current = { openTranscript, reportMediaPlaying };
  }, [clockStore, currentTime, openTranscript, reportMediaPlaying]);
  const stableOpenTranscript = useCallback((episode?: PlayerEpisode) => latestHandlersRef.current.openTranscript(episode), []);
  const stableReportMediaPlaying = useCallback((nextPlaying: boolean) => latestHandlersRef.current.reportMediaPlaying(nextPlaying), []);

  const duration = mediaDuration || current?.durationSeconds || 0;
  const audioOutputPlaying = useAudioOutputState(audioRef);
  const clipOutputPlaying = useAudioOutputState(clipAudioRef);
  useSystemMediaMetadata({ episode: current, clip: clipReview?.items[clipReview.index] ?? null,
    episodePlaying: current?.media?.kind === "youtube" ? playing : audioOutputPlaying, clipPlaying: clipOutputPlaying,
    episodePending: current?.media?.kind !== "youtube" && playing && !audioOutputPlaying,
    clipPending: clipReviewPlaying && !clipOutputPlaying });
  const controlValue = useMemo<PlayerControlContextValue>(() => ({
    current, duration, playing, settingsOpen: settingsPresence === "open",
    mediaCommand, videoVisible, queue, clipReview,
    startClipReview, endClipReview, playEpisode, playOfflineEpisode, seek, togglePlay,
    refreshQueue: refreshQueueAction, addToQueue, showQueueAddition,
    openQueue: openQueueDrawer, openSettings, openTranscript: stableOpenTranscript,
    registerWorkspaceTranscriptHandler, openHotkeys, toggleVideo,
    reportMediaTime: setCurrentTime, reportMediaDuration: setMediaDuration,
    reportMediaPlaying: stableReportMediaPlaying, reportMediaEnded,
  }), [clipReview, current, duration, mediaCommand, playing, queue, reportMediaEnded, settingsPresence, playEpisode, playOfflineEpisode, seek, togglePlay, refreshQueueAction, addToQueue, showQueueAddition, openQueueDrawer, openSettings, stableOpenTranscript, registerWorkspaceTranscriptHandler, openHotkeys, startClipReview, endClipReview, toggleVideo, videoVisible, stableReportMediaPlaying]);
  const value = useMemo<PlayerContextValue>(() => ({
    ...controlValue,
    currentTime,
    openTranscript,
    reportMediaPlaying,
  }), [controlValue, currentTime, openTranscript, reportMediaPlaying]);

  return (
    <PlayerContext.Provider value={value}>
      <PlayerControlContext.Provider value={controlValue}>
        <PlayerClockStoreContext.Provider value={clockStore}>
          {children}
          <EpisodeActionNotice notice={playbackError ? { id: 1, kind: "error", message: playbackError } : null} onDismiss={dismissPlaybackError} />
          {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
          <audio
            ref={audioRef}
            preload="metadata"
            onLoadedMetadata={handleAudioLoadedMetadata}
            onCanPlay={handleAudioLoadedMetadata}
            onProgress={handleAudioLoadedMetadata}
            onPlay={handleAudioPlay}
            onPause={handleAudioPause}
            onTimeUpdate={handleAudioTimeUpdate}
            onSeeked={handleAudioSeeked}
            onEnded={reportMediaEnded}
          >
            {current && current.media?.kind !== "youtube" ? <track kind="captions" src={audioUrl(current.id).replace(/\/audio$/, "/export/vtt")} srcLang="zh" label={text("原始 ASR 时间戳字幕", "Raw ASR timestamp captions")} /> : null}
          </audio>

          {/* Clip Review is intentionally independent from the user's global episode playback. */}
          {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
          <audio
            ref={clipAudioRef}
            onLoadedMetadata={reportClipLoaded}
            onPlay={() => reportClipPlaying(true)}
            onPause={() => reportClipPlaying(false)}
            onTimeUpdate={() => reportClipTime(clipAudioRef.current?.currentTime || 0)}
            onEnded={reportClipEnded}
          />

          {clipReview ? (
            <ClipReviewPlayer
              currentTime={clipReviewCurrentTime}
              duration={clipReviewDuration}
              playing={clipReviewPlaying}
              rate={rate}
              review={clipReview}
              text={text}
              volume={volume}
              onEnd={endClipReview}
              onMove={moveClipReview}
              onRateChange={setRate}
              onSeek={seekClipReview}
              onToggleAutoplay={toggleClipReviewAutoplay}
              onTogglePlay={toggleClipReviewPlay}
              onVolumeChange={setVolume}
            />
          ) : null}

          {current ? (
            <Suspense fallback={null}>
              <RouteAwareGlobalPlayer
                collapseButtonRef={collapseButtonRef}
                compactCoverRef={compactCoverRef}
                compactQueueRef={compactQueueRef}
                compactTitleRef={compactTitleRef}
                current={current}
                currentTime={currentTime}
                duration={duration}
                expanded={expanded}
                playing={playing}
                queueFeedback={queueFeedback}
                settingsOpen={settingsPresence === "open"}
                settingsTriggerRef={settingsTriggerRef}
                mediaCommand={mediaCommand}
                videoVisible={videoVisible}
                text={text}
                onCollapse={collapseExpandedPlayer}
                onExpand={openExpandedPlayer}
                onOpenQueue={openQueueDrawer}
                onOpenSettings={openSettings}
                onOpenTranscript={openPlayerSurfaceTranscript}
                onSeek={seek}
                onTogglePlay={togglePlay}
                onToggleVideo={toggleVideo}
                onMediaTime={setCurrentTime}
                onMediaDuration={setMediaDuration}
                onMediaPlaying={reportMediaPlaying}
                onMediaEnded={reportMediaEnded}
              />
            </Suspense>
          ) : null}

          <PlayerSettingsDialog
            presence={settingsPresence}
            rate={rate}
            text={text}
            volume={volume}
            onClose={closeSettings}
            onRateChange={setRate}
            onVolumeChange={setVolume}
          />

          {drawer === "queue" ? (
            <PlayerQueueDrawer
              Link={Link}
              state={queuePresence === "open" ? "open" : "closed"}
              current={current}
              currentTime={currentTime}
              duration={duration}
              queue={queue}
              persistenceError={playbackError || queueError}
              onClose={closeDrawer}
              onClear={clearQueue}
              onPlayEpisode={(episode) => playEpisode(episode)}
              onRemoveEpisode={removeQueuedEpisode}
              onRefresh={refreshQueueAction}
              onReorder={reorderQueue}
              onSave={saveQueueAsList}
            />
          ) : null}

          {hotkeysOpen ? <PlayerHotkeysDialog onClose={closeHotkeys} /> : null}
        </PlayerClockStoreContext.Provider>
      </PlayerControlContext.Provider>
    </PlayerContext.Provider>
  );
}

const NOOP_CLOCK_SUBSCRIBE = () => () => undefined;

export function usePlayer(): PlayerContextValue {
  const value = useContext(PlayerContext);
  if (!value) throw new Error("usePlayer must be used inside PlayerProvider");
  return value;
}

export function usePlayerControl(): PlayerControlContextValue {
  const control = useContext(PlayerControlContext);
  if (control) return control;
  const fallback = use(PlayerContext);
  if (!fallback) throw new Error("usePlayerControl must be used inside PlayerProvider");
  return fallback;
}

/** The page can read this episode's position on demand. Only live displays subscribe. */
export function useEpisodeClock(episodeId: number, idleTime = 0) {
  const { current, duration } = usePlayerControl();
  const clockStore = useContext(PlayerClockStoreContext);
  const active = current?.id === episodeId;
  const fallbackTime = active && !clockStore ? (use(PlayerContext)?.currentTime ?? idleTime) : idleTime;
  return useMemo(() => ({
    active,
    duration: active ? duration : 0,
    getTime: active && clockStore ? clockStore.getTime : () => fallbackTime,
    subscribe: active && clockStore ? clockStore.subscribe : NOOP_CLOCK_SUBSCRIBE,
  }), [active, clockStore, duration, fallbackTime]);
}

export function useEpisodeLivePlayback(episodeId: number): { position: number; duration: number } | undefined {
  const clock = useEpisodeClock(episodeId);
  const position = useSyncExternalStore(clock.subscribe, clock.getTime, () => 0);
  return clock.active ? { position, duration: clock.duration } : undefined;
}
