import { useEffect, useMemo, useState } from 'react';
import { activeCloudScope } from '../cloud/cloud-client';
import {
  deleteCachedSentences,
  MAX_TRANSCRIPT_DOC_ENTRIES,
  readCachedSentences,
  transcriptDocCacheSize,
  writeCachedSentences,
} from '../episodes/episode-ram-caches';
import type { TranscriptSummary } from './asr-contract';
import type { TranscriptSentence } from '../../../../web/app/dashboard/episodes/[id]/transcript-reader';
import { detectTranscriptDisplayLanguage } from '../../../../web/lib/transcript-blocks';
import {
  peekCloudTranscriptSentences,
  readCloudTranscriptSentencesDirect,
} from './native-asr';

export { MAX_TRANSCRIPT_DOC_ENTRIES, readCachedSentences, transcriptDocCacheSize, writeCachedSentences };

/** The content owner survives tab changes; only generation changes discard the document. */
export function useTranscriptDocument(transcript: TranscriptSummary | null) {
  const { episodeID, taskID, revision, rawSHA256, projectionID, sourceKind, timingStatus, language, segmentCount, contentBytes } = transcript ?? {};
  const summary = useMemo(() => episodeID !== undefined ? { episodeID, taskID: taskID!, revision: revision!,
    rawSHA256: rawSHA256!, projectionID, sourceKind, timingStatus, language: language ?? null, segmentCount: segmentCount!, contentBytes: contentBytes! } : null,
  [episodeID, taskID, revision, rawSHA256, projectionID, sourceKind, timingStatus, language, segmentCount, contentBytes]);
  const key = summary ? `${summary.episodeID}:${summary.taskID}:${summary.revision}:${summary.rawSHA256}:${summary.projectionID ?? "raw"}:${timingStatus ?? 'canonical'}` : null;
  const scopedKey = key ? `${activeCloudScope() ?? 'local'}:${key}` : null;
  const cachedSentences = readCachedSentences(scopedKey)
    ?? (summary && scopedKey ? (() => {
      const hydrated = peekCloudTranscriptSentences(summary);
      if (hydrated) writeCachedSentences(scopedKey, hydrated);
      return hydrated;
    })() : null);
  const [result, setResult] = useState<{ key: string | null; sentences: TranscriptSentence[] | null; error: string }>(() => ({
    key,
    sentences: cachedSentences,
    error: '',
  }));
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!summary || !key || !scopedKey) {
      setResult({ key: null, sentences: null, error: '' });
      return;
    }
    const existing = readCachedSentences(scopedKey);
    if (existing && attempt === 0) {
      setResult({ key, sentences: existing, error: '' });
      return;
    }
    const controller = new AbortController();
    void readCloudTranscriptSentencesDirect(summary, controller.signal).then(sentences => {
      if (!controller.signal.aborted) {
        writeCachedSentences(scopedKey, sentences);
        setResult({ key, sentences, error: '' });
      }
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ key, sentences: null, error: '逐字稿暂时无法完整读取，请重试。' });
    });
    return () => controller.abort();
  }, [summary, key, scopedKey, attempt]);
  const sentences = result.key === key ? result.sentences : cachedSentences;
  const error = result.key === key ? result.error : '';
  const displayLanguage = useMemo(() => detectTranscriptDisplayLanguage(sentences ?? []), [sentences]);
  return { key, sentences, error, displayLanguage, timingStatus, retry: () => {
    if (scopedKey) deleteCachedSentences(scopedKey);
    setResult({ key, sentences: null, error: '' }); setAttempt(value => value + 1);
  } };
}
