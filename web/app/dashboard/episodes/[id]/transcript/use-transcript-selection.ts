import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from "react";
import type { TranscriptSentence } from "./transcript-types";

const TRANSCRIPT_ACTIONS_GAP = 20;
const TRANSCRIPT_ACTIONS_MAX_WIDTH = 344;
const TRANSCRIPT_ACTIONS_VIEWPORT_GUTTER = 10;
const TRANSCRIPT_ACTIONS_CONTENT_START_GUTTER = 10;
const TRANSCRIPT_ACTIONS_CONTENT_END_GUTTER = 4;
const SENTENCE_SELECTOR = "[data-transcript-id], [data-transcript-translation-id]";

export type TranscriptSelection = {
  sentence: TranscriptSentence;
  contextual: boolean;
  sentenceIds: ReadonlySet<number>;
  layer: "source" | "translation";
  left: number;
  top: number;
};

export type TranscriptActionNotice = {
  kind: "success" | "error";
  message: string;
};

type TextResolver = (zh: string, en: string) => string;

type UseTranscriptSelectionOptions = {
  createClip: (sentence: TranscriptSentence, contextual?: boolean) => Promise<void>;
  formatText: (value: string) => string;
  rootRef: RefObject<HTMLElement | null>;
  sentences: readonly TranscriptSentence[];
  text: TextResolver;
};

type TranscriptActionPosition = {
  left: number;
  top: number;
};

export function useTranscriptSelection({
  createClip,
  formatText,
  rootRef,
  sentences,
  text,
}: UseTranscriptSelectionOptions) {
  const readingStageRef = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<TranscriptSelection | null>(null);
  const [sharedSentence, setSharedSentence] = useState<TranscriptSentence | null>(null);
  const [actionNotice, setActionNotice] = useState<TranscriptActionNotice | null>(null);
  const clipPending = useRef(false);
  const [clipBusy, setClipBusy] = useState(false);
  const actionNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointerStart = useRef<{ range: Range | null; x: number; y: number } | null>(null);

  const startTranscriptSelection = useCallback((event: PointerEvent<HTMLElement>) => {
    if ((event.target as Element | null)?.closest(".transcript-sentence-actions")) return;
    const selected = window.getSelection();
    pointerStart.current = { range: selected?.rangeCount ? selected.getRangeAt(0).cloneRange() : null,
      x: event.clientX, y: event.clientY };
  }, []);

  const showActionNotice = useCallback((message: string, kind: TranscriptActionNotice["kind"] = "success") => {
    if (actionNoticeTimerRef.current) clearTimeout(actionNoticeTimerRef.current);
    setActionNotice({ kind, message });
    actionNoticeTimerRef.current = setTimeout(() => setActionNotice(null), 2000);
  }, []);

  const closeSentenceActions = useCallback(() => {
    window.getSelection()?.removeAllRanges();
    setSelection(null);
  }, []);

  const positionTranscriptActions = useCallback((bounds: DOMRect): TranscriptActionPosition | null => {
    const stageBounds = readingStageRef.current?.getBoundingClientRect();
    const transcriptBounds = rootRef.current?.getBoundingClientRect();
    if (!stageBounds || !transcriptBounds) return null;
    // Use the visual viewport so the action bar stays inside the actual screen
    // on mobile and during pinch/scroll layout-viewport differences.
    const visualViewport = window.visualViewport;
    const viewportLeft = visualViewport?.offsetLeft || 0;
    const viewportWidth = visualViewport?.width || document.documentElement.clientWidth || window.innerWidth;
    const toolbarWidth = Math.min(
      TRANSCRIPT_ACTIONS_MAX_WIDTH,
      viewportWidth - TRANSCRIPT_ACTIONS_VIEWPORT_GUTTER * 2,
    );
    const viewportMinimum = viewportLeft + TRANSCRIPT_ACTIONS_VIEWPORT_GUTTER;
    const viewportMaximum = viewportLeft + viewportWidth - toolbarWidth - TRANSCRIPT_ACTIONS_VIEWPORT_GUTTER;
    const contentMinimum = transcriptBounds.left + TRANSCRIPT_ACTIONS_CONTENT_START_GUTTER;
    const contentMaximum = transcriptBounds.right - toolbarWidth - TRANSCRIPT_ACTIONS_CONTENT_END_GUTTER;
    const useContentBounds = contentMinimum <= contentMaximum;
    const minimumLeft = useContentBounds ? Math.max(viewportMinimum, contentMinimum) : viewportMinimum;
    const maximumLeft = useContentBounds ? Math.min(viewportMaximum, contentMaximum) : viewportMaximum;
    const desiredLeft = bounds.left + bounds.width / 2 - toolbarWidth / 2;
    const toolbarViewportLeft = Math.min(maximumLeft, Math.max(minimumLeft, desiredLeft));
    return {
      left: toolbarViewportLeft + toolbarWidth / 2 - stageBounds.left,
      top: bounds.bottom - stageBounds.top + TRANSCRIPT_ACTIONS_GAP,
    };
  }, [rootRef]);

  const selectTranscriptText = useCallback((event: PointerEvent<HTMLElement> | MouseEvent<HTMLElement>) => {
    if ((event.target as Element | null)?.closest(".transcript-sentence-actions")) return;
    const nativeSelection = window.getSelection();
    if (!nativeSelection || !rootRef.current) return;
    const nodeElement = (node: Node | null): Element | null => node instanceof Element ? node : node?.parentElement || null;
    let range = nativeSelection.rangeCount ? nativeSelection.getRangeAt(0) : null;
    const start = pointerStart.current;
    if (event.type === "click") pointerStart.current = null;
    // WKWebView can retain a previous native range after a tap or route change.
    // Only a range changed during this gesture represents a new manual selection.
    const unchanged = Boolean(range && start?.range
      && range.compareBoundaryPoints(Range.START_TO_START, start.range) === 0
      && range.compareBoundaryPoints(Range.END_TO_END, start.range) === 0);
    if (unchanged && start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) return;
    const contextual = !range || nativeSelection.isCollapsed || unchanged;
    // Native tap defaults run after pointerup and can collapse a range created there.
    // Finish ordinary sentence taps on click; pointerup still observes manual drags.
    if (event.type === "pointerup" && contextual) return;
    if (contextual) {
      const clickedSentence = (event.target as Element | null)?.closest<HTMLElement>(SENTENCE_SELECTOR);
      if (!clickedSentence || !rootRef.current.contains(clickedSentence)) {
        setSelection(null);
        return;
      }
      range = document.createRange();
      const fragment = (event.target as Element | null)?.closest<HTMLElement>("[data-transcript-fragment]");
      range.selectNodeContents(fragment && clickedSentence.contains(fragment) ? fragment : clickedSentence);
      nativeSelection.removeAllRanges();
      nativeSelection.addRange(range);
    }
    if (!range) return;
    const startElement = nodeElement(range.startContainer)?.closest<HTMLElement>(SENTENCE_SELECTOR);
    const endElement = nodeElement(range.endContainer)?.closest<HTMLElement>(SENTENCE_SELECTOR);
    if (!startElement || !endElement || !rootRef.current.contains(startElement) || !rootRef.current.contains(endElement)) return;
    const layer = startElement.hasAttribute("data-transcript-translation-id") ? "translation" : "source";
    // A bilingual drag spanning two language layers has no single text/time ownership.
    // Leave the browser's selection intact, but don't offer misleading clip actions.
    if (endElement.hasAttribute("data-transcript-translation-id") !== (layer === "translation")) {
      setSelection(null);
      return;
    }
    const startId = Number(startElement.dataset.transcriptId ?? startElement.dataset.transcriptTranslationId);
    const endId = Number(endElement.dataset.transcriptId ?? endElement.dataset.transcriptTranslationId);
    const startIndex = sentences.findIndex((item) => item.id === startId);
    const endIndex = sentences.findIndex((item) => item.id === endId);
    if (startIndex < 0 || endIndex < 0) return;
    const firstIndex = Math.min(startIndex, endIndex);
    const lastIndex = Math.max(startIndex, endIndex);
    // Bilingual paragraphs interleave in the DOM. Exclude the other language when a drag crosses paragraphs.
    const parts: string[] = [];
    for (const element of rootRef.current.querySelectorAll<HTMLElement>(layer === "translation" ? "[data-transcript-translation-id]" : "[data-transcript-id]")) {
      if (!range.intersectsNode(element)) continue;
      const part = document.createRange();
      part.selectNodeContents(element);
      if (element === startElement) part.setStart(range.startContainer, range.startOffset);
      if (element === endElement) part.setEnd(range.endContainer, range.endOffset);
      parts.push(part.toString());
    }
    const selectedText = parts.join(" ").replace(/\s+/g, " ").trim();
    if (!selectedText) return;
    const first = sentences[firstIndex];
    const last = sentences[lastIndex];
    const actionPosition = positionTranscriptActions(range.getBoundingClientRect());
    if (!actionPosition) return;
    setSelection({
      sentence: { ...first, text: selectedText, end_seconds: last.end_seconds },
      contextual,
      // Resolve the range once per gesture. Sentence IDs need not be consecutive.
      sentenceIds: new Set(sentences.slice(firstIndex, lastIndex + 1).map(item => item.id)),
      layer,
      ...actionPosition,
    });
  }, [positionTranscriptActions, rootRef, sentences]);

  const copySentence = useCallback(async (sentence: TranscriptSentence) => {
    try {
      await navigator.clipboard.writeText(formatText(sentence.text));
      showActionNotice(text("已复制", "Copied"));
    } catch {
      showActionNotice(text("复制失败，请允许浏览器访问剪贴板。", "Copy failed. Allow clipboard access and try again."), "error");
    }
  }, [formatText, showActionNotice, text]);

  const openSentenceShare = useCallback((sentence: TranscriptSentence) => {
    closeSentenceActions();
    setSharedSentence(sentence);
  }, [closeSentenceActions]);

  const closeSharedSentence = useCallback(() => {
    setSharedSentence(null);
  }, []);

  const createSentenceClip = useCallback(async (sentence: TranscriptSentence) => {
    if (clipPending.current) return;
    clipPending.current = true;
    setClipBusy(true);
    try {
      await createClip(sentence, selection?.contextual === true);
    } finally {
      clipPending.current = false;
      setClipBusy(false);
      closeSentenceActions();
    }
  }, [closeSentenceActions, createClip, selection]);

  useEffect(() => () => {
    if (actionNoticeTimerRef.current) clearTimeout(actionNoticeTimerRef.current);
  }, []);

  return {
    actionNotice,
    closeSentenceActions,
    closeSharedSentence,
    clipBusy,
    copySentence,
    createSentenceClip,
    openSentenceShare,
    readingStageRef,
    selectTranscriptText,
    startTranscriptSelection,
    selection,
    sharedSentence,
    showActionNotice,
  };
}
