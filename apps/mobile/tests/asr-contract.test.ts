import assert from 'node:assert/strict';
import test from 'node:test';
import { isASRActive, readASRState, readTranscriptPage } from '../src/asr/asr-contract.ts';

const id = '00000000-0000-4000-8000-000000000001';
const transcript = { episodeID: 7, taskID: id, revision: 2, rawSHA256: 'a'.repeat(64), language: null, segmentCount: 2, contentBytes: 96 };
const task = { id, episodeID: 7, status: 'WAITING_REMOTE', providerName: 'ASR', model: 'chosen',
  hasRemoteTask: true, errorCode: null };
const state = { episodeID: 7, transcriptRevision: 2, task, transcript };
const page = { episodeID: 7, taskID: id, offset: 0, segments: [
  { index: 0, start: 0, end: 1, text: 'First', speaker: 'A' },
  { index: 1, start: 0.5, end: 2, text: 'Overlap is valid', speaker: null },
] };

test('ASR state excludes secrets and retains the old transcript during a replacement or failure', () => {
  const result = readASRState({ state: { ...state, apiKey: 'secret',
    task: { ...task, sourceURL: 'private', remoteTaskID: 'private' },
    transcript: { ...transcript, raw: 'private' } } }, 7);
  assert.deepEqual(result, state);
  assert.equal(isASRActive(result.task), true);
  assert.equal(readASRState({ state: { ...state, task: { ...task, status: 'FAILED', errorCode: 'SUBMISSION_OUTCOME_UNKNOWN' } } }, 7).transcript?.taskID, id);
  assert.deepEqual(readASRState({ state: { episodeID: 7, transcriptRevision: 0 } }, 7),
    { episodeID: 7, transcriptRevision: 0, task: null, transcript: null });
});

test('ASR state rejects cross-episode, corrupt revision and impossible remote state', () => {
  assert.throws(() => readASRState({ state }, 8));
  for (const patch of [{ transcriptRevision: -1 }, { transcriptRevision: 3 }, { transcriptRevision: NaN },
    { task: { ...task, episodeID: 8 } }, { task: { ...task, hasRemoteTask: false } },
    { task: { ...task, status: 'SUCCESS' } }, { task: { ...task, errorCode: 'raw provider error' } },
    { transcript: { ...transcript, segmentCount: 200001 } }, { transcript: { ...transcript, taskID: '../escape' } }]) {
    assert.throws(() => readASRState({ state: { ...state, ...patch } }, 7));
  }
});

test('transcript paging binds source indices and generation while preserving overlapping speakers', () => {
  assert.deepEqual(readTranscriptPage(page, transcript, 0, 100), page.segments);
  assert.deepEqual(readTranscriptPage({ ...page, offset: 2, segments: [] }, transcript, 2, 100), []);
  for (const patch of [{ episodeID: 8 }, { taskID: 'another' }, { offset: 1 }, { segments: page.segments.slice(0, 1) },
    { segments: [page.segments[1], page.segments[0]] },
    { segments: [{ ...page.segments[0], start: NaN }, page.segments[1]] },
    { segments: [{ ...page.segments[0], end: -1 }, page.segments[1]] }]) {
    assert.throws(() => readTranscriptPage({ ...page, ...patch }, transcript, 0, 100));
  }
  assert.throws(() => readTranscriptPage(page, transcript, 0, 501));
});


test('corrected transcript pages bind projection identity without relabeling raw ASR', () => {
  const projectionID = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
  const corrected = { ...transcript, projectionID };
  assert.deepEqual(readASRState({ state: { ...state, transcript: corrected } }, 7).transcript, corrected);
  assert.deepEqual(readTranscriptPage({ ...page, projectionID }, corrected, 0, 100), page.segments);
  assert.throws(() => readTranscriptPage(page, corrected, 0, 100));
  assert.throws(() => readTranscriptPage({ ...page, projectionID }, transcript, 0, 100));
  assert.throws(() => readASRState({ state: { ...state, transcript: { ...corrected, projectionID: 'invalid' } } }, 7));
});

test('word-time reading projection carries explicit source and rejects incomplete identities', () => {
  const projectionID = 'AAAAAAAA-BBBB-8CCC-DDDD-EEEEEEEEEEEE';
  for (const sourceKind of ['transcript_raw', 'transcript_corrected']) {
    const reading = { ...transcript, projectionID, sourceKind, timingStatus: 'word_timestamps' };
    assert.deepEqual(readASRState({ state: { ...state, transcript: reading } }, 7).transcript, reading);
    assert.deepEqual(readTranscriptPage({ ...page, projectionID }, reading, 0, 100), page.segments);
    for (const patch of [{ projectionID: null }, { sourceKind: null }, { sourceKind: 'guessed' }, { timingStatus: 'interpolated' }]) {
      assert.throws(() => readASRState({ state: { ...state, transcript: { ...reading, ...patch } } }, 7));
    }
  }
});
