import assert from 'node:assert/strict';
import test from 'node:test';
import { readTranscriptDocument } from '../src/asr/transcript-document.ts';
import type { TranscriptSegment, TranscriptSummary } from '../src/asr/asr-contract.ts';

const summary: TranscriptSummary = { episodeID: 1, taskID: 'generation', revision: 1, rawSHA256: 'a'.repeat(64),
  language: 'zh', segmentCount: 301, contentBytes: 30000 };
const rows = (offset: number, count = Math.min(100, 301 - offset)): TranscriptSegment[] =>
  Array.from({ length: count }, (_, i) => ({ index: offset + i, start: (offset + i) * 2,
    end: (offset + i) * 2 + 1, text: `原文 ${offset + i}`, speaker: 'A' }));

test('complete Reader document retains every source index, text and timestamp through bounded sequential pages', async () => {
  const requests: number[] = [];
  const result = await readTranscriptDocument(summary, { page: async (identity, offset, signal, limit) => {
    assert.equal(identity, summary); assert.equal(signal.aborted, false); assert.equal(limit, 100);
    requests.push(offset); return rows(offset);
  } }, new AbortController().signal);
  assert.deepEqual(requests, [0, 100, 200, 300]);
  assert.equal(result.length, 301);
  assert.deepEqual(result.at(-1), { id: 300, start_seconds: 600, end_seconds: 601, text: '原文 300',
    speaker: 'A', kind: 'sentence', source: 'transcript_raw' });
});

test('unmount or replacement discards late pages and never requests the next page', async () => {
  const controller = new AbortController(); let finish!: (value: TranscriptSegment[]) => void; let count = 0;
  const pending = readTranscriptDocument(summary, { page: async () => { count++;
    return new Promise(resolve => { finish = resolve; }); } }, controller.signal);
  controller.abort(); finish(rows(0));
  await assert.rejects(pending, { name: 'AbortError' }); assert.equal(count, 1);
});

test('reading IDs and real fractional clocks survive projection paging without relabeling raw text', async () => {
  for (const sourceKind of ['transcript_raw', 'transcript_corrected'] as const) {
    const projection = { ...summary, projectionID: 'AAAAAAAA-BBBB-8CCC-DDDD-EEEEEEEEEEEE', sourceKind, timingStatus: 'word_timestamps' as const, segmentCount: 2 };
    const source = [{ index: 0, start: 0.27, end: 2.5, text: '第一句', speaker: 'A' },
      { index: 1, start: 10.27, end: 12.5, text: '第二句', speaker: 'A' }];
    const result = await readTranscriptDocument(projection, { page: async identity => {
      assert.equal(identity.projectionID, projection.projectionID); return source;
    } }, new AbortController().signal);
    assert.deepEqual(result.map(s => s.start_seconds), [0.27, 10.27]);
    assert.deepEqual(result.map(s => s.source), [sourceKind, sourceKind]);
  }
});

test('failed, truncated, or nonmonotonic pages cannot publish a partial document', async () => {
  for (const failure of ['read', 'short', 'order']) {
    const client = { page: async (_: TranscriptSummary, offset: number) => {
      if (!offset) return rows(0);
      if (failure === 'read') throw new Error('unavailable');
      if (failure === 'short') return rows(offset, 1);
      return rows(offset).map(row => ({ ...row, start: 0 }));
    } };
    await assert.rejects(readTranscriptDocument(summary, client, new AbortController().signal));
  }
  let reads = 0;
  assert.deepEqual(await readTranscriptDocument({ ...summary, segmentCount: 0 }, { page: async () => { reads++; return []; } },
    new AbortController().signal), []);
  assert.equal(reads, 0);
});
