import { useCallback, useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import { audioEpisodeId, audioEpisodePosition, hasLocalEpisodeSource, loadLocalEpisodeAudio, playLocalAudio, prepareLocalEpisodeAudio, releaseLocalAudioForVideo, resumeAudioAt } from "./local-audio-adapter";
import type { PlayerEpisode } from "./player-types";
import type { PlaybackSync } from "./playback-sync";
import type { AudioOutputStatus } from "./media-volume";
import { tracePlaybackTransition } from "./playback-diagnostics";
import { usePreparedNext } from "./use-prepared-next";

type UsePlayerMediaOptions = {
  audioRef: RefObject<HTMLAudioElement | null>;
  current: PlayerEpisode | null;
  duration: number;
  playing: boolean;
  queue: PlayerEpisode[];
  setCurrent: Dispatch<SetStateAction<PlayerEpisode | null>>;
  setCurrentTime: Dispatch<SetStateAction<number>>;
  setMediaDuration: Dispatch<SetStateAction<number>>;
  setPlaying: Dispatch<SetStateAction<boolean>>;
  dispatchMediaCommand: (action: "play" | "pause" | "seek", seconds?: number) => void;
  pauseClipReview: () => void;
  sourceUrl: (episodeId: number) => string;
  preparePlayback: () => void;
  outputStatus: () => AudioOutputStatus;
  sync: PlaybackSync | null;
  flushProgress: () => Promise<void>;
  refreshQueue: () => Promise<PlayerEpisode[] | undefined>;
  runQueueOperation: <T>(operation: () => Promise<T>) => Promise<T>;
  isQueueIdle: () => boolean;
  queueVersion: () => number;
  onError: (message: string) => void;
};

/** Coordinates the single global media owner without duplicating a second player state machine. */
export function usePlayerMedia({
  audioRef,
  current,
  duration,
  playing,
  queue,
  setCurrent,
  setCurrentTime,
  setMediaDuration,
  setPlaying,
  dispatchMediaCommand,
  pauseClipReview,
  sourceUrl: onlineSourceUrl,
  preparePlayback,
  outputStatus,
  sync, flushProgress, refreshQueue, runQueueOperation, isQueueIdle, queueVersion, onError,
}: UsePlayerMediaOptions) {
  const offlineSource = useRef<{ id: number; url: string } | null>(null);
  const traceRef = useRef<ReturnType<typeof tracePlaybackTransition> | null>(null);
  const { prepared: preparedNext, invalidate: invalidateNext } = usePreparedNext(current, queue, sync, queueVersion);
  const seekIntent = useRef(0);
  const sourceUrl = useCallback((id: number) => offlineSource.current?.id === id ? offlineSource.current.url : onlineSourceUrl(id), [onlineSourceUrl]);
  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      traceRef.current?.dispose();
      if (audio) releaseLocalAudioForVideo(audio);
      if (offlineSource.current) URL.revokeObjectURL(offlineSource.current.url);
    };
  }, [audioRef]);
  useEffect(() => {
    const removed = (event: Event) => {
      if (offlineSource.current?.id !== (event as CustomEvent<number>).detail) return;
      if (audioRef.current) releaseLocalAudioForVideo(audioRef.current);
      URL.revokeObjectURL(offlineSource.current.url);
      offlineSource.current = null;
      setCurrent(null); setCurrentTime(0); setMediaDuration(0); setPlaying(false);
    };
    window.addEventListener("lintin:offline-audio-removed", removed);
    return () => window.removeEventListener("lintin:offline-audio-removed", removed);
  }, [audioRef, setCurrent, setCurrentTime, setMediaDuration, setPlaying]);
  const pendingStart = useRef(0);
  const pendingLoadIntent = useRef<"play" | "restore">("play");
  const currentIdRef = useRef(current?.id);
  const selection = useRef(0);
  const selectionTail = useRef<Promise<unknown>>(Promise.resolve());
  const ended = useRef<number | null>(null);
  const pausedSeek = useRef<{ id: number; seconds: number } | null>(null);
  useEffect(() => { currentIdRef.current = current?.id; }, [current?.id]);

  const handleAudioPlayRejected = useCallback(() => {
    setPlaying(false);
    onError("浏览器未能自动播放，请点击播放继续。");
  }, [onError, setPlaying]);

  useEffect(() => {
    if (!current || !audioRef.current) return;
    const audio = audioRef.current;
    const loadIntent = pendingLoadIntent.current;
    pendingLoadIntent.current = "play";
    if (current.media?.kind === "youtube") {
      releaseLocalAudioForVideo(audio);
      return;
    }
    // Selection starts audio on the persistent element immediately. A render
    // must not load/play it again, especially when mobile background rendering
    // is delayed. https://webkit.org/blog/7734/auto-play-policy-changes-for-macos/
    if (hasLocalEpisodeSource(audio, current.id, sourceUrl(current.id))) return;
    if (loadIntent === "restore") {
      prepareLocalEpisodeAudio(audio, current.id, pendingStart.current, sourceUrl);
    } else {
      loadLocalEpisodeAudio(audio, current.id, pendingStart.current, sourceUrl, handleAudioPlayRejected, traceRef.current?.playResult);
    }
  }, [audioRef, current, handleAudioPlayRejected, sourceUrl]);

  const startEpisode = useCallback((episode: PlayerEpisode, startSeconds = 0) => {
    preparePlayback();
    pauseClipReview();
    pendingLoadIntent.current = "play";
    pendingStart.current = Math.max(0, startSeconds);
    currentIdRef.current = episode.id;
    ended.current = null;
    setCurrentTime(pendingStart.current);
    // The same episode can be a YouTube player online and a saved audio file offline.
    // A media-owner change must update React state before handling play/seek commands.
    const sameMedia = current?.id === episode.id && (current.media?.kind ?? "audio") === (episode.media?.kind ?? "audio");
    if (!sameMedia) setMediaDuration(0);
    if (episode.media?.kind === "youtube") {
      setPlaying(true);
      if (sameMedia) {
        dispatchMediaCommand("play", pendingStart.current);
        return;
      }
      setCurrent(episode);
      return;
    }
    if (!sameMedia) setCurrent(episode);
    // Keep the already-authorized audio element across automatic next episodes.
    // Source selection already pauses the previous resource; an extra pause()
    // followed by a deferred React effect breaks continuity on mobile.
    if (audioRef.current) loadLocalEpisodeAudio(audioRef.current, episode.id, pendingStart.current, sourceUrl, handleAudioPlayRejected, traceRef.current?.playResult);
  }, [audioRef, current, dispatchMediaCommand, handleAudioPlayRejected, pauseClipReview, setCurrent, setCurrentTime, setMediaDuration, setPlaying, sourceUrl, preparePlayback]);

  const playEpisode = useCallback((episode: PlayerEpisode, startSeconds?: number) => {
    preparePlayback();
    if (current?.id === episode.id && playing && startSeconds === undefined) return;
    if (sync?.isProvisional(episode.id) && startSeconds === undefined) {
      const position = audioEpisodePosition(audioRef.current);
      // A pause/resume during handoff is an explicit local listening intent;
      // carry its confirmed position into the later authorized start request.
      if (position?.id === episode.id) startSeconds = position.seconds;
    }
    traceRef.current?.dispose(); traceRef.current = null;
    // Guests have no account checkpoint. Resume the confirmed current source,
    // rather than the catalog DTO's original (usually zero) position.
    const localPosition = !sync && !audioRef.current?.ended ? audioEpisodePosition(audioRef.current) : null;
    const resumeSeconds = localPosition?.id === episode.id ? localPosition.seconds : episode.playPositionSeconds;
    const version = ++selection.current;
    // Capture old source before changing src. Requests are serialized through
    // completion; cancelling fetch cannot undo an already committed selection.
    const flushed = flushProgress().then(() => null, error => error);
    audioRef.current?.pause();
    selectionTail.current = selectionTail.current.catch(() => undefined).then(async () => {
      const flushError = await flushed;
      if (flushError) throw flushError;
      if (version !== selection.current) return;
      await runQueueOperation(async () => {
        const state = sync ? await sync.start(episode.id, startSeconds) : null;
        if (version !== selection.current) return;
        if (offlineSource.current) URL.revokeObjectURL(offlineSource.current.url);
        offlineSource.current = null;
        startEpisode(episode, state?.play_position_seconds ?? startSeconds ?? resumeSeconds ?? 0);
        await refreshQueue();
      });
    }).catch(error => onError(error instanceof Error ? error.message : "无法恢复播放进度，请重试。"));
  }, [audioRef, current, playing, flushProgress, sync, startEpisode, refreshQueue, runQueueOperation, onError, preparePlayback]);

  const playOfflineEpisode = useCallback((episode: PlayerEpisode, url: string, seconds: number) => {
    traceRef.current?.dispose(); traceRef.current = null;
    preparePlayback();
    ++selection.current;
    if (offlineSource.current) URL.revokeObjectURL(offlineSource.current.url);
    offlineSource.current = { id: episode.id, url };
    startEpisode(episode, seconds);
  }, [startEpisode, preparePlayback]);

  const restoreEpisode = useCallback((episode: PlayerEpisode, startSeconds = 0, history = false) => {
    if (history && selection.current > 0) return;
    traceRef.current?.dispose(); traceRef.current = null;
    pendingLoadIntent.current = "restore";
    pendingStart.current = Math.max(0, startSeconds);
    setCurrentTime(pendingStart.current);
    setMediaDuration(0);
    setPlaying(false);
    setCurrent(episode);
  }, [setCurrent, setCurrentTime, setMediaDuration, setPlaying]);

  const replaceRemovedEpisode = useCallback((removedId: number, next: PlayerEpisode | null) => {
    // A completed queue request must not replace a newer playback selection.
    if (currentIdRef.current !== removedId) return;
    if (audioRef.current) releaseLocalAudioForVideo(audioRef.current);
    dispatchMediaCommand("pause");
    if (next) restoreEpisode(next, next.playPositionSeconds ?? 0);
    else { setCurrent(null); setCurrentTime(0); setMediaDuration(0); setPlaying(false); }
  }, [audioRef, dispatchMediaCommand, restoreEpisode, setCurrent, setCurrentTime, setMediaDuration, setPlaying]);

  const seek = useCallback((seconds: number) => {
    seekIntent.current++;
    if (!playing && current) pausedSeek.current = { id: current.id, seconds };
    if (current?.media?.kind === "youtube") {
      const mediaLength = duration || Number.MAX_SAFE_INTEGER;
      const bounded = Math.min(mediaLength, Math.max(0, seconds));
      setCurrentTime(bounded);
      dispatchMediaCommand("seek", bounded);
      return;
    }
    const audio = audioRef.current;
    if (!audio) return;
    setCurrentTime(resumeAudioAt(audio, seconds, true));
  }, [audioRef, current, playing, dispatchMediaCommand, duration, setCurrentTime]);

  const togglePlay = useCallback(() => {
    preparePlayback();
    const audio = audioRef.current;
    if (!current && queue[0]) {
      playEpisode(queue[0]);
      return;
    }
    if (!current) return;
    if (!playing) {
      if (offlineSource.current?.id === current.id && audio) {
        pauseClipReview(); playLocalAudio(audio, handleAudioPlayRejected); return;
      }
      const start = pausedSeek.current?.id === current.id ? pausedSeek.current.seconds : undefined;
      pausedSeek.current = null;
      playEpisode(current, start); return;
    }
    if (current.media?.kind === "youtube") dispatchMediaCommand("pause");
    else if (audio) { audio.autoplay = false; audio.pause(); }
    setPlaying(false);
  }, [audioRef, current, dispatchMediaCommand, playEpisode, playing, queue, setPlaying, pauseClipReview, handleAudioPlayRejected, preparePlayback]);

  const reportMediaEnded = useCallback(() => {
    setPlaying(false);
    if (!current || offlineSource.current?.id === current.id) return;
    if (ended.current === current.id) return;
    if (current.media?.kind !== "youtube" && (!audioRef.current?.ended || audioEpisodePosition(audioRef.current)?.id !== current.id)) return;
    ended.current = current.id;
    const version = selection.current;
    const requestId = crypto.randomUUID();
    traceRef.current?.dispose();
    const trace = sync && current.media?.kind !== "youtube" && audioRef.current
      ? tracePlaybackTransition(audioRef.current, requestId, outputStatus) : null;
    traceRef.current = trace;
    const endPosition = current.media?.kind === "youtube" ? duration : audioRef.current?.duration || duration;
    // Capture the completed source synchronously, before replacing it. The
    // write may finish asynchronously without keeping iOS idle between tracks.
    const flushed = flushProgress().then(() => null, error => error);
    const prepared = preparedNext.current;
    const fast = sync && isQueueIdle() && current.media?.kind !== "youtube"
      && prepared?.from === current.id
      && prepared.version === queueVersion()
      && queue.find(item => item.id !== current.id)?.id === prepared.episode.id ? prepared : null;
    const fastStart = fast ? fast.state.playback_finished ? 0 : fast.state.play_position_seconds : 0;
    const initialSeekIntent = seekIntent.current;
    let held = Boolean(fast);
    const releaseProgress = () => {
      if (held && fast) { sync?.endProvisional(fast.episode.id); held = false; }
    };
    if (fast && sync) {
      // Keep the already-authorized media element active in the ended event.
      // The prepared read does not authorize progress writes: server advance
      // still confirms ownership/order, and a rejection stops this provisional source.
      sync.beginProvisional(fast.episode.id);
      startEpisode(fast.episode, fastStart);
    }
    void runQueueOperation(async () => {
      const flushError = await flushed;
      if (flushError) throw flushError;
      if (version !== selection.current || !sync) return;
      // One retry covers a lost acknowledgement using the same transition ID.
      const next = await sync.advance(current.id, endPosition, requestId)
        .catch(() => sync.advance(current.id, endPosition, requestId));
      if (version !== selection.current) return;
      trace?.mark("advance_ready");
      invalidateNext();
      if (fast && next?.episode_id === fast.episode.id) {
        const audio = audioRef.current;
        if (audio && audioEpisodeId(audio) === next.episode_id
          && seekIntent.current === initialSeekIntent && Math.abs(next.play_position_seconds - fastStart) > 0.25) {
          const elapsed = Math.max(0, audio.currentTime - fastStart);
          setCurrentTime(resumeAudioAt(audio, next.play_position_seconds + elapsed));
        }
        releaseProgress();
        await flushProgress();
        await refreshQueue();
        return;
      }
      const keepPlaying = !fast || !audioRef.current?.paused;
      if (fast && audioRef.current && audioEpisodeId(audioRef.current) === fast.episode.id) {
        releaseLocalAudioForVideo(audioRef.current);
      }
      releaseProgress();
      if (!next) {
        if (fast) { restoreEpisode(current, endPosition); ended.current = current.id; }
        await refreshQueue();
        return;
      }
      const known = queue.find(item => item.id === next.episode_id);
      // Once the server confirms the next ID, start its known media immediately.
      // Refreshing the displayed queue must not create another silent network
      // gap that lets a mobile background audio session go idle.
      const episode = known ?? (await refreshQueue())?.find(item => item.id === next.episode_id);
      if (version !== selection.current) return;
      if (!episode) throw new Error("下一集暂不可用，请刷新播放队列。");
      if (keepPlaying) startEpisode(episode, next.play_position_seconds);
      else restoreEpisode(episode, next.play_position_seconds);
      if (known) await refreshQueue();
    }).catch(error => {
      trace?.mark("advance_failed");
      if (version === selection.current && fast && audioRef.current
        && audioEpisodeId(audioRef.current) === fast.episode.id) {
        releaseLocalAudioForVideo(audioRef.current);
        restoreEpisode(current, endPosition); ended.current = current.id;
      }
      onError(error instanceof Error ? error.message : "自动接播失败，请打开队列重试。");
    }).finally(releaseProgress);
  }, [audioRef, current, duration, flushProgress, sync, refreshQueue, runQueueOperation, isQueueIdle, queueVersion, onError, startEpisode, restoreEpisode, setCurrentTime, setPlaying, queue, outputStatus, preparedNext, invalidateNext]);

  return { playEpisode, playOfflineEpisode, reportMediaEnded, replaceRemovedEpisode, restoreEpisode, seek, togglePlay };
}
