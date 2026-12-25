export type TranscriptEvidenceSentence = {
  start_seconds: number;
  end_seconds?: number;
  text: string;
  kind?: "heading" | "sentence";
};

export type TranscriptEvidenceMatch<T extends TranscriptEvidenceSentence> = {
  sentence: T;
  startSeconds: number;
  score: number;
  contiguousCharacters: number;
};

type ResolveTranscriptEvidenceOptions = {
  afterSeconds?: number;
  minimumScore?: number;
  minimumContiguousCharacters?: number;
};

export function normalizeTranscriptEvidence(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}%]+/gu, "");
}

export function resolveTranscriptQuoteStart<T extends TranscriptEvidenceSentence>(
  value: string,
  sentences: T[],
  options: { afterSeconds?: number; nearSeconds?: number | null } = {},
): TranscriptEvidenceMatch<T> | null {
  const needle = normalizeTranscriptEvidence(value);
  if (needle.length < 12) return null;
  let text = "";
  const ranges = sentences.filter((sentence) => sentence.kind !== "heading").map((sentence) => {
    const start = text.length;
    text += normalizeTranscriptEvidence(sentence.text);
    return { sentence, start, end: text.length };
  });
  const matches: TranscriptEvidenceMatch<T>[] = [];
  for (let offset = text.indexOf(needle); offset >= 0; offset = text.indexOf(needle, offset + 1)) {
    const range = ranges.find((item) => item.start <= offset && offset < item.end);
    if (range && range.sentence.start_seconds >= (options.afterSeconds ?? -Infinity)) {
      matches.push({ sentence: range.sentence, startSeconds: range.sentence.start_seconds,
        score: 1, contiguousCharacters: needle.length });
    }
  }
  if (matches.length <= 1) return matches[0] ?? null;
  if (options.nearSeconds == null) return null;
  const nearSeconds = options.nearSeconds;
  return matches.reduce((best, match) => Math.abs(match.startSeconds - nearSeconds)
    < Math.abs(best.startSeconds - nearSeconds) ? match : best);
}

export function resolveTranscriptEvidence<T extends TranscriptEvidenceSentence>(
  value: string,
  sentences: T[],
  options: ResolveTranscriptEvidenceOptions = {},
): TranscriptEvidenceMatch<T> | null {
  const needle = normalizeTranscriptEvidence(value);
  if (needle.length < 4) return null;

  const afterSeconds = options.afterSeconds ?? Number.NEGATIVE_INFINITY;
  const minimumScore = options.minimumScore ?? 0.56;
  const minimumContiguousCharacters = options.minimumContiguousCharacters ?? 10;
  let best: TranscriptEvidenceMatch<T> | null = null;

  for (const sentence of sentences) {
    if (sentence.kind === "heading" || sentence.start_seconds + 3 < afterSeconds) continue;
    const candidate = normalizeTranscriptEvidence(sentence.text);
    if (candidate.length < 4) continue;
    const contiguousCharacters = longestCommonSubstringLength(needle, candidate);
    const score = evidenceSimilarity(needle, candidate, contiguousCharacters);
    if (!best || score > best.score || (score === best.score && sentence.start_seconds < best.startSeconds)) {
      best = { sentence, startSeconds: sentence.start_seconds, score, contiguousCharacters };
    }
  }

  if (!best || best.score < minimumScore || best.contiguousCharacters < minimumContiguousCharacters) return null;
  return best;
}

export function resolveTranscriptSectionEvidence<T extends TranscriptEvidenceSentence>(
  value: string,
  sentences: T[],
  options: Pick<ResolveTranscriptEvidenceOptions, "afterSeconds"> & { minimumEvidenceScore?: number } = {},
): TranscriptEvidenceMatch<T> | null {
  const anchors = sectionEvidenceAnchors(value);
  if (!anchors.length) return null;
  const afterSeconds = options.afterSeconds ?? Number.NEGATIVE_INFINITY;
  const minimumEvidenceScore = options.minimumEvidenceScore ?? 8;
  let best: TranscriptEvidenceMatch<T> | null = null;

  for (const sentence of sentences) {
    if (sentence.kind === "heading" || sentence.start_seconds + 3 < afterSeconds) continue;
    const candidate = normalizeTranscriptEvidence(sentence.text);
    const score = anchors.reduce(
      (total, anchor) => total + (candidate.includes(anchor) ? Math.min(anchor.length, 12) : 0),
      0,
    );
    if (!best || score > best.score || (score === best.score && sentence.start_seconds < best.startSeconds)) {
      best = {
        sentence,
        startSeconds: sentence.start_seconds,
        score,
        contiguousCharacters: longestCommonSubstringLength(normalizeTranscriptEvidence(value), candidate),
      };
    }
  }

  return best && best.score >= minimumEvidenceScore ? best : null;
}

function evidenceSimilarity(left: string, right: string, contiguousCharacters: number): number {
  if (left.includes(right) || right.includes(left)) {
    return Math.min(left.length, right.length) / Math.max(left.length, right.length);
  }
  const leftPairs = characterPairs(left);
  const rightPairs = characterPairs(right);
  let sharedPairs = 0;
  for (const pair of leftPairs) {
    if (rightPairs.has(pair)) sharedPairs += 1;
  }
  const dice = leftPairs.size + rightPairs.size > 0
    ? (2 * sharedPairs) / (leftPairs.size + rightPairs.size)
    : 0;
  const contiguous = contiguousCharacters / Math.min(left.length, right.length);
  return Math.max(dice, contiguous);
}

function characterPairs(value: string): Set<string> {
  const pairs = new Set<string>();
  for (let index = 0; index < value.length - 1; index += 1) pairs.add(value.slice(index, index + 2));
  return pairs;
}

function sectionEvidenceAnchors(value: string): string[] {
  const anchors = new Set<string>();
  for (const match of value.matchAll(/[A-Za-z][A-Za-z0-9.+-]*|\d+(?:\.\d+)?%?/g)) {
    if (match[0].length >= 2) anchors.add(match[0].toLocaleLowerCase());
  }
  for (const match of value.matchAll(/[\p{Script=Han}]{4,}/gu)) {
    for (let index = 0; index <= match[0].length - 4; index += 2) {
      anchors.add(match[0].slice(index, index + 4));
    }
  }
  const normalized = normalizeTranscriptEvidence(value);
  for (let index = 0; index <= normalized.length - 8; index += 4) {
    anchors.add(normalized.slice(index, index + 8));
  }
  return Array.from(anchors).slice(0, 60);
}

function longestCommonSubstringLength(left: string, right: string): number {
  const previous = new Uint16Array(right.length + 1);
  let best = 0;
  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    let diagonal = 0;
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      const above = previous[rightIndex];
      if (left[leftIndex - 1] === right[rightIndex - 1]) {
        previous[rightIndex] = diagonal + 1;
        if (previous[rightIndex] > best) best = previous[rightIndex];
      } else {
        previous[rightIndex] = 0;
      }
      diagonal = above;
    }
  }
  return best;
}
