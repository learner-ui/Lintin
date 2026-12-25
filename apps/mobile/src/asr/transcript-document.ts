import type { ASRClient } from './asr-client.ts';
import type { TranscriptSummary } from './asr-contract.ts';
import type { TranscriptSentence } from '../../../../web/app/dashboard/episodes/[id]/transcript/transcript-types.ts';

/** Read one immutable generation in bounded Bridge messages. Publish only a complete document.
 * The shared Reader needs all text for search, copy and cross-paragraph selection.
 * IDs are generation-local segment indices, not Desktop database IDs or invented canonical evidence.
 */
export async function readTranscriptDocument(transcript: TranscriptSummary, client: Pick<ASRClient, 'page'>,
  signal: AbortSignal): Promise<TranscriptSentence[]> {
  const sentences: TranscriptSentence[] = [];
  for (let offset = 0; offset < transcript.segmentCount; offset += 100) {
    signal.throwIfAborted();
    const page = await client.page(transcript, offset, signal, 100);
    signal.throwIfAborted();
    if (page.length !== Math.min(100, transcript.segmentCount - offset)) throw new Error('逐字稿分页不完整，请重新读取。');
    for (const segment of page) {
      const previous = sentences.at(-1);
      if (segment.index !== sentences.length || (previous && segment.start < previous.start_seconds)) {
        throw new Error('逐字稿分页顺序不一致，请重新读取。');
      }
      sentences.push({ id: segment.index, start_seconds: segment.start, end_seconds: segment.end,
        text: segment.text, speaker: segment.speaker, kind: 'sentence',
        source: transcript.sourceKind ?? (transcript.projectionID ? 'transcript_corrected' : 'transcript_raw') });
    }
  }
  signal.throwIfAborted();
  return sentences;
}
