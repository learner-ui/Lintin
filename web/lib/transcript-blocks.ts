export type TranscriptBlockSentence = {
  id: number;
  start_seconds: number;
  end_seconds: number;
  text: string;
  speaker?: string | null;
  kind: "heading" | "sentence";
};

export type TranscriptTurn<T extends TranscriptBlockSentence = TranscriptBlockSentence> = {
  key: string;
  speaker?: string | null;
  start_seconds: number;
  sentences: T[];
};

export type TranscriptBlock<T extends TranscriptBlockSentence = TranscriptBlockSentence> = TranscriptTurn<T> & {
  startsSpeakerTurn: boolean;
};

export type TranscriptDisplayLanguage = "en" | "zh-Hans" | "zh-Hant" | "ja" | "ko" | "unknown";

type TranscriptBlockProfile = {
  targetUnits: number;
  minUnits: number;
  maxUnits: number;
  maxSentences: number;
};

// Podwise uses a shorter visual rhythm for English, while Chinese/CJK
// paragraphs carry substantially more timed sentences before a visual break.
// These are display-only units; canonical sentence/time anchors remain intact.
const TRANSCRIPT_BLOCK_PROFILES: Record<TranscriptDisplayLanguage, TranscriptBlockProfile> = {
  // English words are visually wider than CJK glyphs.  Podwise therefore
  // breaks an English turn sooner instead of letting three or four short
  // ASR sentences become one dense paragraph.
  en: { targetUnits: 36, minUnits: 20, maxUnits: 56, maxSentences: 2 },
  "zh-Hans": { targetUnits: 100, minUnits: 60, maxUnits: 140, maxSentences: 8 },
  "zh-Hant": { targetUnits: 100, minUnits: 60, maxUnits: 140, maxSentences: 8 },
  ja: { targetUnits: 100, minUnits: 60, maxUnits: 140, maxSentences: 8 },
  ko: { targetUnits: 100, minUnits: 60, maxUnits: 140, maxSentences: 8 },
  unknown: { targetUnits: 100, minUnits: 60, maxUnits: 140, maxSentences: 8 },
};

function transcriptBlockProfile(language: TranscriptDisplayLanguage, compact?: boolean) {
  const base = TRANSCRIPT_BLOCK_PROFILES[language];
  return compact && language !== "en" ? { ...base, targetUnits: 50, minUnits: 30, maxUnits: 65 } : base;
}

export function transcriptDisplayText(value: string) {
  return value
    .replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])\s+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])/gu, "$1")
    .replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])\s+([，。！？、；：）】》」』”’])/gu, "$1$2")
    .replace(/([，。！？、；：）】》」』”’])\s+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])/gu, "$1")
    .replace(/([（【《「『“‘])\s+([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])/gu, "$1$2")
    .replace(/\s+([，。！？、；：）】》」』”’])/gu, "$1");
}

/** Visual breaks inside a legacy coarse record; never create sentence IDs or times.
 * Intl.Segmenter preserves graphemes and supplies natural sentence/word boundaries.
 * https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/Segmenter
 */
export function splitTranscriptDisplayText(value: string, options: {
  language?: TranscriptDisplayLanguage; compact?: boolean;
} = {}): string[] {
  const language = options.language ?? detectTranscriptDisplayLanguage([{ text: value }]);
  const profile = transcriptBlockProfile(language, options.compact);
  const scale = language === "en" ? 6 : 2;
  const minimum = profile.minUnits * scale, target = profile.targetUnits * scale, maximum = profile.maxUnits * scale;
  if (value.length <= maximum) return [value];
  const locale = language === "unknown" ? undefined : language;
  const graphemes = Array.from(new Intl.Segmenter(locale, { granularity: "grapheme" }).segment(value));
  if (graphemes.length <= maximum) return [value];
  const boundaries = (granularity: "sentence" | "word") => new Set(Array.from(
    new Intl.Segmenter(locale, { granularity }).segment(value), part => part.index + part.segment.length,
  ));
  const sentenceEnds = boundaries("sentence"), wordEnds = boundaries("word");
  const result: string[] = [];
  for (let start = 0; start < graphemes.length;) {
    const stop = Math.min(start + maximum, graphemes.length);
    let end = stop;
    if (stop < graphemes.length) {
      let sentenceEnd: number | undefined, wordEnd: number | undefined;
      for (let i = start + minimum; i <= stop; i += 1) {
        const offset = graphemes[i]?.index ?? value.length;
        if (sentenceEnds.has(offset) && (sentenceEnd === undefined || Math.abs(i - start - target) < Math.abs(sentenceEnd - start - target))) sentenceEnd = i;
        if (wordEnds.has(offset) && (wordEnd === undefined || Math.abs(i - start - target) < Math.abs(wordEnd - start - target))) wordEnd = i;
      }
      end = sentenceEnd ?? wordEnd ?? Math.min(start + target, stop);
    }
    result.push(value.slice(graphemes[start].index, graphemes[end]?.index ?? value.length));
    start = end;
  }
  return result;
}

const LANGUAGE_LABELS: Record<TranscriptDisplayLanguage, { zh: string; en: string }> = {
  en: { zh: "英文", en: "English" },
  "zh-Hans": { zh: "中文", en: "Chinese" },
  "zh-Hant": { zh: "中文", en: "Chinese" },
  ja: { zh: "日文", en: "Japanese" },
  ko: { zh: "韩文", en: "Korean" },
  unknown: { zh: "原文", en: "source language" },
};

export function transcriptLanguageLabel(language: TranscriptDisplayLanguage) {
  return LANGUAGE_LABELS[language];
}

export function detectTranscriptDisplayLanguage(
  sentences: Array<Pick<TranscriptBlockSentence, "text">>,
): TranscriptDisplayLanguage {
  const sample = sentences.map((sentence) => sentence.text || "").join(" ").slice(0, 120_000);
  if (!sample.trim()) return "unknown";
  const hangul = sample.match(/\p{Script=Hangul}/gu)?.length || 0;
  const kana = sample.match(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu)?.length || 0;
  const han = sample.match(/\p{Script=Han}/gu)?.length || 0;
  const latin = sample.match(/[A-Za-z]/g)?.length || 0;
  const scriptUnits = hangul + kana + han + latin;
  const visible = scriptUnits || 1;
  if (hangul / visible > 0.12) return "ko";
  if (kana / visible > 0.08) return "ja";
  // A mostly-English transcript can still contain Han characters in names,
  // quoted titles, URLs, or code terms.  Choose the dominant reading script
  // instead of letting that minority hide the Simplified Chinese target.
  if (latin / visible >= 0.55 && latin >= han * 1.25) return "en";
  if (han / visible >= 0.55) return "zh-Hans";
  if (latin / visible >= 0.45) return "en";
  return "unknown";
}

export function groupTranscriptTurns<T extends TranscriptBlockSentence>(sentences: T[]): TranscriptTurn<T>[] {
  const turns: TranscriptTurn<T>[] = [];
  for (const sentence of sentences) {
    const previous = turns.at(-1);
    const previousSentence = previous?.sentences.at(-1);
    const inheritedSpeaker = sentence.speaker
      || (previousSentence && sentence.start_seconds - previousSentence.end_seconds <= 1.5
        ? previous?.speaker
        : null);
    const sameTurn = Boolean(previous
      && sentence.kind !== "heading"
      && previous.sentences.every((item) => item.kind !== "heading")
      && previous.speaker === inheritedSpeaker
      && (!previousSentence || sentence.start_seconds - previousSentence.end_seconds < 18));
    if (sameTurn && previous) {
      previous.sentences.push(sentence);
      continue;
    }
    turns.push({
      key: `${sentence.id}-${sentence.start_seconds}`,
      speaker: inheritedSpeaker,
      start_seconds: sentence.start_seconds,
      sentences: [sentence],
    });
  }
  return turns;
}

export function transcriptReadingUnits(value: string) {
  // ASR often inserts spaces between every Chinese character. Count CJK by
  // characters and Latin/digit runs separately so those spaces cannot make a
  // single Chinese sentence look like dozens of reading units.
  const latinWords = value.match(/[A-Za-z0-9]+(?:['’][A-Za-z0-9]+)*/g)?.length || 0;
  const cjkCharacters = value.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)?.length || 0;
  return latinWords + Math.ceil(cjkCharacters / 2);
}

function transcriptSentenceCanCloseBlock(sentence: TranscriptBlockSentence) {
  return /[.!?。！？][\s"'’”）)\]]*$/.test(sentence.text.trim());
}

function transcriptSentenceIsBoundaryFragment(sentence: TranscriptBlockSentence) {
  const value = sentence.text.trim();
  return transcriptReadingUnits(value) <= 5 && /(?:--?|[–—]|\.{3}|…)[\s"'’”）)\]]*$/.test(value);
}

function transcriptSentenceIsOpenFragment(sentence: TranscriptBlockSentence) {
  const value = sentence.text.trim();
  return transcriptReadingUnits(value) <= 5 && /[,，:：;；]|(?:--?|[–—]|\.{3}|…)[\s"'’”）)\]]*$/.test(value);
}

/**
 * Timed sentences are playback anchors, not paragraph boundaries. This display
 * projection keeps each canonical span intact while packing a speaker turn into
 * Podwise-density reading blocks. Tiny trailing fragments stay attached to the
 * surrounding turn; genuine short replies at a speaker change remain visible.
 */
export function groupTranscriptBlocks<T extends TranscriptBlockSentence>(
  sentences: T[],
  options: {
    language?: TranscriptDisplayLanguage;
    textForSentence?: (sentence: T) => string;
    compact?: boolean;
  } = {},
): TranscriptBlock<T>[] {
  // Same-episode reference: <1024px CJK blocks contain about 100–120
  // characters versus 200–240 on desktop, including narrow desktop panes.
  // Keep English's already short rhythm and never split canonical sentences.
  const profile = transcriptBlockProfile(options.language || "unknown", options.compact);
  const blocks: TranscriptBlock<T>[] = [];
  for (const turn of groupTranscriptTurns(sentences)) {
    const turnBlocks: T[][] = [];
    let pending: T[] = [];
    let pendingUnits = 0;
    const flush = () => {
      if (!pending.length) return;
      turnBlocks.push(pending);
      pending = [];
      pendingUnits = 0;
    };

    for (const sentence of turn.sentences) {
      // The paragraph rhythm follows the text the user is primarily reading.
      // In translation-only mode that may be the translated projection rather
      // than the immutable source sentence.
      const sentenceUnits = transcriptReadingUnits(options.textForSentence?.(sentence) || sentence.text);
      // Do not glue a short spoken fragment to a long English sentence just
      // because the fragment has not reached the minimum paragraph size.  In
      // Podwise the long sentence owns its own readable block; this guard also
      // keeps the visual cap meaningful when one timed sentence is already
      // wider than the target.
      if (pending.length > 0 && (
        pendingUnits >= profile.maxUnits
        || sentenceUnits >= profile.maxUnits
        || pending.length >= profile.maxSentences
        || (pending.length === 1 && transcriptSentenceIsOpenFragment(pending[0]) && sentenceUnits >= profile.minUnits)
      )) flush();
      const wouldExceedCap = pending.length > 0
        && pendingUnits >= profile.minUnits
        && pendingUnits + sentenceUnits > profile.maxUnits
        && !transcriptSentenceIsBoundaryFragment(sentence);
      if (wouldExceedCap) flush();
      pending.push(sentence);
      pendingUnits += sentenceUnits;
      if (
        pendingUnits >= profile.targetUnits
        && transcriptSentenceCanCloseBlock(sentence)
        && !transcriptSentenceIsBoundaryFragment(sentence)
      ) flush();
    }
    flush();

    // A short block after the first visual block is a continuation of this
    // same speaker turn, not a new readable paragraph.  This occurs both at
    // the tail ("So-", "You know?") and in the middle of a turn ("Oh, here
    // we go. Um,").  Merge it backwards even if that makes the preceding
    // block exceed the normal sentence cap; the cap is a density guard, while
    // avoiding an orphan continuation is the stronger visual contract.  A
    // genuine short reply at a speaker change remains the first block of its
    // own turn and is therefore preserved.
    for (let blockIndex = 1; blockIndex < turnBlocks.length;) {
      const block = turnBlocks[blockIndex];
      const blockUnits = block.reduce(
        (total, sentence) => total + transcriptReadingUnits(options.textForSentence?.(sentence) || sentence.text),
        0,
      );
      if (blockUnits <= 5) {
        turnBlocks[blockIndex - 1].push(...block);
        turnBlocks.splice(blockIndex, 1);
        continue;
      }
      blockIndex += 1;
    }

    turnBlocks.forEach((blockSentences, blockIndex) => {
      const first = blockSentences[0];
      blocks.push({
        key: `${turn.key}-block-${blockIndex}`,
        speaker: turn.speaker,
        start_seconds: first.start_seconds,
        sentences: blockSentences,
        startsSpeakerTurn: blockIndex === 0,
      });
    });
  }
  return blocks;
}
