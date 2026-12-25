import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { findNearestTranscriptSentence, locateTranscriptSentence, transcriptSentenceNode } from "./transcript-dom";
import type { TranscriptLocateTarget, TranscriptSentence } from "./transcript-types";

const TRANSCRIPT_LOCATE_FEEDBACK_MS = 2000;

type UseTranscriptLocatorOptions = {
  beginProgrammaticScroll: () => void;
  locateTarget: TranscriptLocateTarget | null;
  onExternalLocate: () => void;
  onLocateConsumed: (requestId: number) => void;
  rootRef: RefObject<HTMLElement | null>;
  sentences: readonly TranscriptSentence[];
};

export function useTranscriptLocator({
  beginProgrammaticScroll,
  locateTarget,
  onExternalLocate,
  onLocateConsumed,
  rootRef,
  sentences,
}: UseTranscriptLocatorOptions) {
  const [locatedSentenceId, setLocatedSentenceId] = useState<number | null>(null);
  const locateFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handledExternalRequestRef = useRef<number | null>(null);

  const showLocatedBlock = useCallback((sentenceId: number) => {
    if (locateFeedbackTimerRef.current) clearTimeout(locateFeedbackTimerRef.current);
    setLocatedSentenceId(sentenceId);
    locateFeedbackTimerRef.current = setTimeout(() => {
      locateFeedbackTimerRef.current = null;
      setLocatedSentenceId((current) => current === sentenceId ? null : current);
    }, TRANSCRIPT_LOCATE_FEEDBACK_MS);
  }, []);

  useEffect(() => () => {
    if (locateFeedbackTimerRef.current) clearTimeout(locateFeedbackTimerRef.current);
  }, []);

  const locateSentence = useCallback((sentence: TranscriptSentence, searchText?: string) => {
    showLocatedBlock(sentence.id);
    window.requestAnimationFrame(() => {
      const node = transcriptSentenceNode(rootRef.current, sentence.id);
      const fragment = searchText && node ? Array.from(node.querySelectorAll<HTMLElement>("[data-transcript-fragment]"))
        .find(part => part.textContent?.toLocaleLowerCase().includes(searchText.toLocaleLowerCase())) : null;
      if (node) locateTranscriptSentence(fragment || node, rootRef.current);
    });
  }, [rootRef, showLocatedBlock]);

  useEffect(() => {
    if (!locateTarget || handledExternalRequestRef.current === locateTarget.requestId) return;
    const target = findNearestTranscriptSentence(sentences, locateTarget.seconds, true);
    if (!target) return;
    const frame = window.requestAnimationFrame(() => {
      const node = transcriptSentenceNode(rootRef.current, target.id);
      if (!node) return;
      handledExternalRequestRef.current = locateTarget.requestId;
      onExternalLocate();
      showLocatedBlock(target.id);
      beginProgrammaticScroll();
      locateTranscriptSentence(node, rootRef.current);
      onLocateConsumed(locateTarget.requestId);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [beginProgrammaticScroll, locateTarget, onExternalLocate, onLocateConsumed, rootRef, sentences, showLocatedBlock]);

  return { locatedSentenceId, locateSentence };
}
