import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
  scrollTranscriptSentence,
  transcriptScrollTarget,
  transcriptSentenceNode,
} from "./transcript-dom";
import type { TranscriptSentence } from "./transcript-types";

const TRANSCRIPT_PROGRAMMATIC_SCROLL_FALLBACK_MS = 2000;
const TRANSCRIPT_PROGRAMMATIC_SCROLL_SETTLE_MS = 120;
const TRANSCRIPT_FOLLOW_NOTICE_MS = 4000;

type UseTranscriptFollowOptions = {
  activeSentence: TranscriptSentence | undefined;
  followPlayback: boolean;
  hasTranscriptTools: boolean;
  onFollowPlaybackChange: (following: boolean) => void;
  playing: boolean;
  rootRef: RefObject<HTMLElement | null>;
  translationMode: string;
  translations: Map<string, string>;
  variant: "page" | "panel";
};

export function useTranscriptFollow({
  activeSentence,
  followPlayback,
  hasTranscriptTools,
  onFollowPlaybackChange,
  playing,
  rootRef,
  translationMode,
  translations,
  variant,
}: UseTranscriptFollowOptions) {
  const [followNotice, setFollowNotice] = useState(false);
  const followNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const programmaticScrollRef = useRef(false);
  const programmaticScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointerScrollbarDragRef = useRef(false);

  const finishProgrammaticScroll = useCallback(() => {
    programmaticScrollRef.current = false;
    if (programmaticScrollTimerRef.current) clearTimeout(programmaticScrollTimerRef.current);
    programmaticScrollTimerRef.current = null;
  }, []);

  const scheduleProgrammaticScrollFinish = useCallback((delay: number) => {
    if (programmaticScrollTimerRef.current) clearTimeout(programmaticScrollTimerRef.current);
    programmaticScrollTimerRef.current = setTimeout(() => {
      programmaticScrollRef.current = false;
      programmaticScrollTimerRef.current = null;
    }, delay);
  }, []);

  const beginProgrammaticScroll = useCallback(() => {
    programmaticScrollRef.current = true;
    scheduleProgrammaticScrollFinish(TRANSCRIPT_PROGRAMMATIC_SCROLL_FALLBACK_MS);
  }, [scheduleProgrammaticScrollFinish]);

  const disableFollowing = useCallback(() => {
    onFollowPlaybackChange(false);
  }, [onFollowPlaybackChange]);

  const resumeFollowing = useCallback(() => {
    onFollowPlaybackChange(true);
  }, [onFollowPlaybackChange]);

  const restorePlaybackFocus = useCallback(() => {
    if (!activeSentence) return;
    const node = transcriptSentenceNode(rootRef.current, activeSentence.id);
    if (!node) return;
    resumeFollowing();
    setFollowNotice(true);
    beginProgrammaticScroll();
    scrollTranscriptSentence(node, rootRef.current);
    if (followNoticeTimerRef.current) clearTimeout(followNoticeTimerRef.current);
    followNoticeTimerRef.current = setTimeout(() => setFollowNotice(false), TRANSCRIPT_FOLLOW_NOTICE_MS);
  }, [activeSentence, beginProgrammaticScroll, resumeFollowing, rootRef]);


  useEffect(() => {
    if (!followPlayback || !playing || !activeSentence) return;
    const node = transcriptSentenceNode(rootRef.current, activeSentence.id);
    if (!node) return;
    // Follow is a reading position, not merely a visibility check. Re-align
    // on sentence changes; the DOM helper leaves an already aligned line still.
    beginProgrammaticScroll();
    scrollTranscriptSentence(node, rootRef.current);
  }, [activeSentence, beginProgrammaticScroll, followPlayback, playing, rootRef, translationMode, translations]);

  useEffect(() => {
    if (!hasTranscriptTools || !playing) return;
    const stopFollowingFromScroll = () => {
      if (programmaticScrollRef.current) {
        scheduleProgrammaticScrollFinish(TRANSCRIPT_PROGRAMMATIC_SCROLL_SETTLE_MS);
        return;
      }
      if (pointerScrollbarDragRef.current) disableFollowing();
    };
    const stopFollowingFromDirectInput = () => {
      finishProgrammaticScroll();
      disableFollowing();
    };
    const trackPointerScrollIntent = (inputEvent: Event) => {
      const event = inputEvent as PointerEvent;
      finishProgrammaticScroll();
      if (event.pointerType === "touch") {
        pointerScrollbarDragRef.current = false;
        return;
      }
      const scrollbarEdge = scrollTarget instanceof Window
        ? document.documentElement.clientWidth
        : scrollTarget.getBoundingClientRect().right;
      const scrollbarWidth = scrollTarget instanceof Window
        ? Math.max(12, window.innerWidth - document.documentElement.clientWidth)
        : Math.max(12, scrollTarget.offsetWidth - scrollTarget.clientWidth);
      const canScroll = scrollTarget instanceof Window
        ? document.documentElement.scrollHeight > document.documentElement.clientHeight
        : scrollTarget.scrollHeight > scrollTarget.clientHeight;
      pointerScrollbarDragRef.current = canScroll && event.clientX >= scrollbarEdge - scrollbarWidth;
    };
    const clearPointerScrollIntent = () => {
      pointerScrollbarDragRef.current = false;
    };
    const scrollTarget = transcriptScrollTarget(rootRef.current);
    scrollTarget.addEventListener("scroll", stopFollowingFromScroll, { passive: true });
    scrollTarget.addEventListener("wheel", stopFollowingFromDirectInput, { passive: true });
    scrollTarget.addEventListener("touchmove", stopFollowingFromDirectInput, { passive: true });
    scrollTarget.addEventListener("pointerdown", trackPointerScrollIntent, { passive: true });
    window.addEventListener("pointerup", clearPointerScrollIntent, { passive: true });
    window.addEventListener("pointercancel", clearPointerScrollIntent, { passive: true });
    return () => {
      scrollTarget.removeEventListener("scroll", stopFollowingFromScroll);
      scrollTarget.removeEventListener("wheel", stopFollowingFromDirectInput);
      scrollTarget.removeEventListener("touchmove", stopFollowingFromDirectInput);
      scrollTarget.removeEventListener("pointerdown", trackPointerScrollIntent);
      window.removeEventListener("pointerup", clearPointerScrollIntent);
      window.removeEventListener("pointercancel", clearPointerScrollIntent);
      pointerScrollbarDragRef.current = false;
    };
  }, [disableFollowing, finishProgrammaticScroll, hasTranscriptTools, playing, rootRef, scheduleProgrammaticScrollFinish, variant]);

  useEffect(() => () => {
    if (followNoticeTimerRef.current) clearTimeout(followNoticeTimerRef.current);
    finishProgrammaticScroll();
  }, [finishProgrammaticScroll]);

  return {
    beginProgrammaticScroll,
    disableFollowing,
    followNotice,
    followPlayback,
    restorePlaybackFocus,
    resumeFollowing,
  };
}
