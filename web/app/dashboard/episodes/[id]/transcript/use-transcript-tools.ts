import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { TranscriptTurn } from "../../../../../lib/transcript-blocks";
import { timeLabel } from "../../../../../../packages/podcast-domain/src/time-label";
import { findNearestTranscriptSentence } from "./transcript-dom";
import type { TranscriptSentence } from "./transcript-types";

type TextResolver = (zh: string, en: string) => string;

type UseTranscriptToolsOptions = {
  activeSentence: TranscriptSentence | undefined;
  activeTime: number;
  timeOffset?: number;
  closeSearch: () => void;
  disableFollowing: () => void;
  formatText: (value: string) => string;
  locateSentence: (sentence: TranscriptSentence, searchText?: string) => void;
  onMessage: (value: string) => void;
  resumeFollowing: () => void;
  restorePlaybackFocus: () => void;
  seek: (value?: number | null) => void;
  sentences: readonly TranscriptSentence[];
  text: TextResolver;
  transcriptDuration: number;
  turns: readonly TranscriptTurn<TranscriptSentence>[];
};

export function useTranscriptTools({
  activeSentence,
  activeTime,
  timeOffset = 0,
  closeSearch,
  disableFollowing,
  formatText,
  locateSentence,
  onMessage,
  resumeFollowing,
  restorePlaybackFocus: restorePlaybackFocusFromFollow,
  seek,
  sentences,
  text,
  transcriptDuration,
  turns,
}: UseTranscriptToolsOptions) {
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [jumpOpen, setJumpOpen] = useState(false);
  const [jumpSeconds, setJumpSeconds] = useState(activeTime);

  useEffect(() => {
    const closeTranscriptTools = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || (!moreOpen && !jumpOpen)) return;
      const focusTarget = moreTriggerRef.current;
      setMoreOpen(false);
      setJumpOpen(false);
      window.requestAnimationFrame(() => focusTarget?.focus());
    };
    window.addEventListener("keydown", closeTranscriptTools);
    return () => window.removeEventListener("keydown", closeTranscriptTools);
  }, [jumpOpen, moreOpen]);

  useEffect(() => {
    if (!moreOpen) return;
    const frame = window.requestAnimationFrame(() => moreMenuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus());
    const closeOutside = (event: PointerEvent) => {
      if (moreMenuRef.current?.contains(event.target as Node) || moreTriggerRef.current?.contains(event.target as Node)) return;
      setMoreOpen(false);
    };
    window.addEventListener("pointerdown", closeOutside);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("pointerdown", closeOutside);
    };
  }, [moreOpen]);

  const restorePlaybackFocus = useCallback(() => {
    if (!activeSentence) return;
    restorePlaybackFocusFromFollow();
  }, [activeSentence, restorePlaybackFocusFromFollow]);

  const locateTranscriptSentence = useCallback((sentence: TranscriptSentence, searchText?: string) => {
    disableFollowing();
    locateSentence(sentence, searchText);
  }, [disableFollowing, locateSentence]);

  const jumpToTranscriptTime = useCallback((seconds = jumpSeconds) => {
    const target = findNearestTranscriptSentence(sentences, seconds - timeOffset);
    setJumpOpen(false);
    resumeFollowing();
    seek(seconds);
    if (target) locateSentence(target);
  }, [jumpSeconds, locateSentence, resumeFollowing, seek, sentences, timeOffset]);

  const copyTranscript = useCallback(async () => {
    const transcript = turns.map((turn) => {
      const heading = `${timeLabel(turn.start_seconds)}${turn.speaker ? ` · ${turn.speaker}` : ""}`;
      return `${heading}\n${turn.sentences.map((sentence) => formatText(sentence.text)).join(" ")}`;
    }).join("\n\n");
    try {
      await navigator.clipboard.writeText(transcript);
      onMessage(text("完整逐字稿已复制，包含时间点和说话人。", "Full transcript copied with timestamps and speakers."));
    } catch {
      onMessage(text("复制失败，请允许浏览器访问剪贴板。", "Copy failed. Allow clipboard access and try again."));
    } finally {
      setMoreOpen(false);
    }
  }, [formatText, onMessage, text, turns]);

  const toggleMore = useCallback(() => {
    setMoreOpen((value) => !value);
    closeSearch();
    setJumpOpen(false);
  }, [closeSearch]);

  const closeTools = useCallback(() => {
    setMoreOpen(false);
    setJumpOpen(false);
  }, []);

  const openJump = useCallback(() => {
    setMoreOpen(false);
    setJumpSeconds(Math.min(activeTime, transcriptDuration));
    setJumpOpen(true);
  }, [activeTime, transcriptDuration]);

  const closeJump = useCallback(() => {
    setJumpOpen(false);
    moreTriggerRef.current?.focus();
  }, []);

  const updateJumpSeconds = useCallback((seconds: number) => {
    setJumpSeconds(seconds);
  }, []);

  const navigateMoreMenu = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = Array.from(moreMenuRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") || []);
    if (!items.length) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0
      : event.key === "End" ? items.length - 1
        : event.key === "ArrowDown" ? (current + 1 + items.length) % items.length
          : (current - 1 + items.length) % items.length;
    items[next]?.focus();
  }, []);

  return {
    closeJump,
    closeTools,
    copyTranscript,
    jumpOpen,
    jumpSeconds,
    jumpToTranscriptTime,
    locateTranscriptSentence,
    moreMenuRef,
    moreOpen,
    moreTriggerRef,
    navigateMoreMenu,
    openJump,
    restorePlaybackFocus,
    toggleMore,
    updateJumpSeconds,
  };
}
