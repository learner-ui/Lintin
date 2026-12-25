const TRANSCRIPT_FALLBACK_TOP = 137;
const TRANSCRIPT_FALLBACK_BOTTOM_CLEARANCE = 80;
const TRANSCRIPT_PLAYER_BOTTOM_GAP = 16;
const TRANSCRIPT_READING_BOTTOM_GAP = 12;

type TimedTranscriptItem = {
  start_seconds: number;
  kind?: string;
};

type VerticalBounds = {
  top: number;
  bottom: number;
};

type VisualBounds = VerticalBounds & {
  height: number;
};

export function findActiveTranscriptSentence<T extends TimedTranscriptItem>(
  sentences: readonly T[],
  activeTime: number,
): T | undefined {
  let low = 0;
  let high = sentences.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (sentences[middle].start_seconds <= activeTime) low = middle + 1;
    else high = middle;
  }
  return low > 0 ? sentences[low - 1] : undefined;
}

export function findNearestTranscriptSentence<T extends TimedTranscriptItem>(
  sentences: readonly T[],
  seconds: number,
  preferSpokenSentences = false,
): T | null {
  const spokenSentences = preferSpokenSentences
    ? sentences.filter((sentence) => sentence.kind === "sentence")
    : sentences;
  const candidates = spokenSentences.length ? spokenSentences : sentences;
  if (!candidates.length) return null;

  let low = 0;
  let high = candidates.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (candidates[middle].start_seconds < seconds) low = middle + 1;
    else high = middle;
  }
  if (low === 0) return candidates[0];
  if (low === candidates.length) return candidates[candidates.length - 1];
  const before = candidates[low - 1];
  const after = candidates[low];
  return seconds - before.start_seconds <= after.start_seconds - seconds ? before : after;
}

export function transcriptScrollTarget(root: HTMLElement | null): Window | HTMLElement {
  return root?.closest<HTMLElement>(".workspace-pane-scroll")
    || root?.closest<HTMLElement>(".episode-layout.is-split .episode-workspace")
    || window;
}

export function transcriptReadingBounds(root: HTMLElement | null): VerticalBounds {
  const panelScroll = root?.closest<HTMLElement>(".workspace-pane-scroll");
  const stickyNavigation = document.querySelector<HTMLElement>(".episode-sticky-nav");
  const player = document.querySelector<HTMLElement>(".global-player");
  const scrollTarget = transcriptScrollTarget(root);
  const scrollViewport = scrollTarget instanceof Window
    ? { top: 0, bottom: window.innerHeight }
    : scrollTarget.getBoundingClientRect();
  const stickyBottom = panelScroll ? scrollViewport.top : stickyNavigation?.getBoundingClientRect().bottom;
  const playerTop = player && getComputedStyle(player).display !== "none"
    ? player.getBoundingClientRect().top
    : null;
  return {
    top: Math.max(scrollViewport.top, stickyBottom || TRANSCRIPT_FALLBACK_TOP),
    bottom: playerTop && playerTop > scrollViewport.top
      ? Math.min(scrollViewport.bottom, playerTop - TRANSCRIPT_PLAYER_BOTTOM_GAP)
      : scrollViewport.bottom - TRANSCRIPT_FALLBACK_BOTTOM_CLEARANCE,
  };
}

export function transcriptSentenceNode(root: HTMLElement | null, sentenceId: number): HTMLElement | null {
  const selector = `[data-transcript-id="${sentenceId}"], [data-transcript-translation-id="${sentenceId}"]`;
  return root?.querySelector<HTMLElement>(selector)
    || document.querySelector<HTMLElement>(selector);
}

export function transcriptSentenceVisualBounds(node: HTMLElement): VisualBounds {
  const sentenceId = node.dataset.transcriptId || node.dataset.transcriptTranslationId;
  const turn = node.closest<HTMLElement>(".transcript-turn");
  const source = sentenceId
    ? turn?.querySelector<HTMLElement>(`[data-transcript-id="${sentenceId}"]`)
    : null;
  const translation = sentenceId
    ? turn?.querySelector<HTMLElement>(`[data-transcript-translation-id="${sentenceId}"]`)
    : null;
  const rects = [source, translation, node]
    .filter((element): element is HTMLElement => Boolean(element))
    .map((element) => element.getBoundingClientRect());
  const top = Math.min(...rects.map((rect) => rect.top));
  const bottom = Math.max(...rects.map((rect) => rect.bottom));
  return { top, bottom, height: bottom - top };
}

export function calculateTranscriptScrollDelta(
  visualBounds: VisualBounds,
  readingBounds: VerticalBounds,
  scrollViewportTop = 0,
  scrollViewportHeight = readingBounds.bottom - scrollViewportTop,
): number {
  const availableHeight = Math.max(0, readingBounds.bottom - readingBounds.top);
  const targetTop = visualBounds.height >= availableHeight - TRANSCRIPT_READING_BOTTOM_GAP
    ? readingBounds.top + TRANSCRIPT_READING_BOTTOM_GAP
    : Math.min(
      readingBounds.bottom - visualBounds.height - TRANSCRIPT_READING_BOTTOM_GAP,
      scrollViewportTop + scrollViewportHeight / 3,
    );
  const boundedTargetTop = Math.max(readingBounds.top + TRANSCRIPT_READING_BOTTOM_GAP, targetTop);
  return visualBounds.top - boundedTargetTop;
}

export function calculateTranscriptLocateDelta(
  sentence: VisualBounds,
  block: VisualBounds,
  reading: VerticalBounds,
): number {
  // Keep the paragraph heading and its context visible whenever they fit.
  // For a very tall paragraph, place the quoted sentence in the reading lane.
  const available = reading.bottom - reading.top - 2 * TRANSCRIPT_READING_BOTTOM_GAP;
  const sentenceTop = Math.max(
    reading.top + TRANSCRIPT_READING_BOTTOM_GAP,
    reading.top + (reading.bottom - reading.top - sentence.height) / 2,
  );
  const centered = sentence.top - sentenceTop;
  if (block.height > available) {
    return Math.min(centered, sentence.top - reading.top - TRANSCRIPT_READING_BOTTOM_GAP);
  }
  const minDelta = block.bottom - reading.bottom + TRANSCRIPT_READING_BOTTOM_GAP;
  const maxDelta = block.top - reading.top - TRANSCRIPT_READING_BOTTOM_GAP;
  return Math.max(minDelta, Math.min(centered, maxDelta));
}

export function locateTranscriptSentence(node: HTMLElement, root: HTMLElement | null): void {
  const scrollTarget = transcriptScrollTarget(root);
  const sentence = transcriptSentenceVisualBounds(node);
  const block = node.closest<HTMLElement>(".transcript-visual-block")?.getBoundingClientRect() ?? sentence;
  const delta = calculateTranscriptLocateDelta(sentence, block, transcriptReadingBounds(root));
  const top = (scrollTarget instanceof Window ? scrollTarget.scrollY : scrollTarget.scrollTop) + delta;
  scrollTarget.scrollTo({ top, behavior: "instant" });
}

export function scrollTranscriptSentence(
  node: HTMLElement,
  root: HTMLElement | null,
  behavior: ScrollBehavior = "smooth",
): void {
  const scrollTarget = transcriptScrollTarget(root);
  const visualBounds = transcriptSentenceVisualBounds(node);
  const viewportTop = scrollTarget instanceof Window ? 0 : scrollTarget.getBoundingClientRect().top;
  const viewportHeight = scrollTarget instanceof Window ? window.innerHeight : scrollTarget.clientHeight;
  const delta = calculateTranscriptScrollDelta(visualBounds, transcriptReadingBounds(root), viewportTop, viewportHeight);
  // Sentences can share a rendered line. Changing the active span on that line
  // must not restart the browser's smooth scroll or accumulate subpixel drift.
  if (Math.abs(delta) <= 1) return;
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : behavior;
  if (scrollTarget instanceof Window) {
    scrollTarget.scrollTo({ top: scrollTarget.scrollY + delta, behavior: motion });
    return;
  }
  scrollTarget.scrollTo({ top: scrollTarget.scrollTop + delta, behavior: motion });
}
