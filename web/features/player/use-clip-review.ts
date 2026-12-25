import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import type { ClipReviewItem, ClipReviewState, PlayerMediaCommand } from "./player-types";

type UseClipReviewOptions = {
  clipUrl: (clipId: string) => string;
  dispatchMediaCommand: (action: PlayerMediaCommand["action"], seconds?: number) => void;
  pauseGlobalMedia: () => void;
  setGlobalPlaying: Dispatch<SetStateAction<boolean>>;
};

export function useClipReview({
  clipUrl,
  dispatchMediaCommand,
  pauseGlobalMedia,
  setGlobalPlaying,
}: UseClipReviewOptions): {
  clipAudioRef: RefObject<HTMLAudioElement | null>;
  clipReview: ClipReviewState | null;
  clipReviewCurrentTime: number;
  clipReviewDuration: number;
  clipReviewPlaying: boolean;
  startClipReview: (items: ClipReviewItem[], index?: number) => void;
  toggleClipReviewAutoplay: () => void;
  moveClipReview: (nextIndex: number) => void;
  endClipReview: () => void;
  seekClipReview: (seconds: number) => void;
  toggleClipReviewPlay: () => void;
  pauseClipReview: () => void;
  reportClipLoaded: () => void;
  reportClipPlaying: (playing: boolean) => void;
  reportClipTime: (seconds: number) => void;
  reportClipEnded: () => void;
} {
  const clipAudioRef = useRef<HTMLAudioElement>(null);
  const pendingReviewClip = useRef<ClipReviewItem | null>(null);
  const [clipReview, setClipReview] = useState<ClipReviewState | null>(null);
  const [clipReviewCurrentTime, setClipReviewCurrentTime] = useState(0);
  const [clipReviewDuration, setClipReviewDuration] = useState(0);
  const [clipReviewPlaying, setClipReviewPlaying] = useState(false);
  const [clipReviewLoadToken, setClipReviewLoadToken] = useState(0);

  useEffect(() => {
    const clip = pendingReviewClip.current;
    const audio = clipAudioRef.current;
    if (!clip || !audio) return;
    audio.src = clipUrl(clip.id);
    audio.currentTime = 0;
    setClipReviewCurrentTime(0);
    setClipReviewDuration(clip.durationSeconds);
    void audio.play().catch(() => setClipReviewPlaying(false));
  }, [clipReviewLoadToken, clipUrl]);

  const startClipReview = useCallback((items: ClipReviewItem[], index = 0) => {
    if (!items.length) return;
    pauseGlobalMedia();
    dispatchMediaCommand("pause");
    setGlobalPlaying(false);
    const boundedIndex = Math.min(items.length - 1, Math.max(0, index));
    const clip = items[boundedIndex];
    pendingReviewClip.current = clip;
    setClipReview({ items, index: boundedIndex, autoplayNext: true });
    setClipReviewCurrentTime(0);
    setClipReviewDuration(clip.durationSeconds);
    setClipReviewLoadToken((value) => value + 1);
  }, [dispatchMediaCommand, pauseGlobalMedia, setGlobalPlaying]);

  const toggleClipReviewAutoplay = useCallback(() => {
    setClipReview((review) => review ? { ...review, autoplayNext: !review.autoplayNext } : null);
  }, []);

  const moveClipReview = useCallback((nextIndex: number) => {
    if (!clipReview || nextIndex < 0 || nextIndex >= clipReview.items.length) return;
    const clip = clipReview.items[nextIndex];
    pendingReviewClip.current = clip;
    setClipReview({ ...clipReview, index: nextIndex });
    setClipReviewCurrentTime(0);
    setClipReviewDuration(clip.durationSeconds);
    setClipReviewLoadToken((value) => value + 1);
  }, [clipReview]);

  const endClipReview = useCallback(() => {
    clipAudioRef.current?.pause();
    pendingReviewClip.current = null;
    setClipReview(null);
    setClipReviewCurrentTime(0);
    setClipReviewDuration(0);
    setClipReviewPlaying(false);
  }, []);

  const seekClipReview = useCallback((seconds: number) => {
    const audio = clipAudioRef.current;
    if (!audio) return;
    const duration = Number.isFinite(audio.duration) ? audio.duration : Number.MAX_SAFE_INTEGER;
    audio.currentTime = Math.min(duration, Math.max(0, seconds));
    setClipReviewCurrentTime(audio.currentTime);
  }, []);

  const toggleClipReviewPlay = useCallback(() => {
    const audio = clipAudioRef.current;
    if (!audio) return;
    if (audio.paused) {
      pauseGlobalMedia();
      dispatchMediaCommand("pause");
      setGlobalPlaying(false);
      void audio.play().catch(() => undefined);
    } else {
      audio.pause();
    }
  }, [dispatchMediaCommand, pauseGlobalMedia, setGlobalPlaying]);

  const pauseClipReview = useCallback(() => {
    clipAudioRef.current?.pause();
  }, []);

  const reportClipLoaded = useCallback(() => {
    setClipReviewDuration(clipAudioRef.current?.duration || clipReviewDuration);
  }, [clipReviewDuration]);

  const reportClipPlaying = useCallback((playing: boolean) => {
    setClipReviewPlaying(playing);
  }, []);

  const reportClipTime = useCallback((seconds: number) => {
    setClipReviewCurrentTime(seconds);
  }, []);

  const reportClipEnded = useCallback(() => {
    setClipReviewPlaying(false);
    if (clipReview?.autoplayNext && clipReview.items[clipReview.index + 1]) {
      moveClipReview(clipReview.index + 1);
    }
  }, [clipReview, moveClipReview]);

  return {
    clipAudioRef,
    clipReview,
    clipReviewCurrentTime,
    clipReviewDuration,
    clipReviewPlaying,
    startClipReview,
    toggleClipReviewAutoplay,
    moveClipReview,
    endClipReview,
    seekClipReview,
    toggleClipReviewPlay,
    pauseClipReview,
    reportClipLoaded,
    reportClipPlaying,
    reportClipTime,
    reportClipEnded,
  };
}
