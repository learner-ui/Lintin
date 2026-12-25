import { useCallback, useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { PlayerEpisode } from "./player-types";
import { applyPendingAudioSeek, audioEpisodeId, audioEpisodePosition, resumeAudioAt } from "./local-audio-adapter";
import { PLAYBACK_FLUSH_EVENT, type PlaybackSync } from "./playback-sync";

type Options = {
  audioRef: RefObject<HTMLAudioElement | null>;
  current: PlayerEpisode | null;
  currentTime: number;
  sync: PlaybackSync | null;
  setCurrentTime: Dispatch<SetStateAction<number>>;
  setMediaDuration: Dispatch<SetStateAction<number>>;
  setPlaying: Dispatch<SetStateAction<boolean>>;
};

export function usePlayerProgress({ audioRef, current, currentTime, sync,
  setCurrentTime, setMediaDuration, setPlaying }: Options) {
  const video = useRef({ current, currentTime });
  useEffect(() => { video.current = { current, currentTime }; }, [current, currentTime]);
  const capture = useCallback(() => {
    const source = audioEpisodePosition(audioRef.current);
    if (source) sync?.checkpoint(source.id, source.seconds);
    else if (video.current.current?.media?.kind === "youtube") {
      sync?.checkpoint(video.current.current.id, video.current.currentTime);
    }
  }, [audioRef, sync]);
  const flush = useCallback(async () => { capture(); await sync?.flush(); }, [capture, sync]);
  const backgroundFlush = useCallback(() => { void flush().catch(() => { /* Sync owns retry journal and visible notice. */ }); }, [flush]);
  useEffect(() => {
    const timer = window.setInterval(backgroundFlush, 5000);
    const visibility = () => { if (document.visibilityState === "hidden") backgroundFlush(); };
    const beforeLogout = (event: Event) => (event as CustomEvent<Promise<void>[]>).detail.push(flush());
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", backgroundFlush);
    window.addEventListener(PLAYBACK_FLUSH_EVENT, beforeLogout);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", backgroundFlush);
      window.removeEventListener(PLAYBACK_FLUSH_EVENT, beforeLogout);
      // Capture only: after account change, do not send requests using a new cookie.
      capture();
    };
  }, [backgroundFlush, capture, flush]);

  const handleAudioLoadedMetadata = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    applyPendingAudioSeek(audio);
    if (Number.isFinite(audio.duration)) setMediaDuration(audio.duration);
    const source = audioEpisodePosition(audio);
    if (source) setCurrentTime(source.seconds);
  }, [audioRef, setCurrentTime, setMediaDuration]);
  const handleAudioPlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || audio.paused) return;
    audio.preload = "auto";
    setPlaying(true);
    const id = audioEpisodeId(audio);
    // System media controls can play a restored audio node without a React
    // button. Claim its latest account position through the same start contract.
    if (sync && id && !sync.consumePreparedStart(id) && !audio.src.startsWith("blob:")) {
      void sync.start(id).then(state => {
        sync.consumePreparedStart(id);
        if (!audio.paused && audioEpisodeId(audio) === id) {
          resumeAudioAt(audio, state.play_position_seconds);
          setCurrentTime(state.play_position_seconds);
        }
      }).catch(() => {
        // A failed old system-play claim cannot pause a newer selected episode.
        if (audioEpisodeId(audio) === id) audio.pause();
      });
    }
  }, [audioRef, setPlaying, setCurrentTime, sync]);
  const handleAudioPause = useCallback(() => {
    if (!audioRef.current?.paused || !audioEpisodePosition(audioRef.current)) return;
    setPlaying(false);
    backgroundFlush();
  }, [audioRef, backgroundFlush, setPlaying]);
  const handleAudioSeeked = useCallback(() => {
    if (audioRef.current) applyPendingAudioSeek(audioRef.current, true);
    backgroundFlush();
  }, [audioRef, backgroundFlush]);
  const handleAudioTimeUpdate = useCallback(() => {
    if (audioRef.current) applyPendingAudioSeek(audioRef.current);
    const source = audioEpisodePosition(audioRef.current);
    if (!source) return;
    setCurrentTime(source.seconds);
    sync?.checkpoint(source.id, source.seconds);
  }, [audioRef, setCurrentTime, sync]);
  const reportMediaPlaying = useCallback((nextPlaying: boolean) => {
    setPlaying(nextPlaying);
    if (!nextPlaying) backgroundFlush();
  }, [backgroundFlush, setPlaying]);
  return { handleAudioLoadedMetadata, handleAudioPlay, handleAudioPause, handleAudioTimeUpdate,
    handleAudioSeeked, reportMediaPlaying, flushProgress: flush };
}
