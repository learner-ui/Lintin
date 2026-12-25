import assert from 'node:assert/strict';
import test from 'node:test';
import { presentASRState } from '../src/asr/asr-presentation.ts';
import type { ASREpisodeState, ASRStatus } from '../src/asr/asr-contract.ts';

const state: ASREpisodeState = { episodeID: 1, transcriptRevision: 1,
  task: { id: 'new-task', episodeID: 1, status: 'WAITING_REMOTE', providerName: 'ASR', model: 'chosen', hasRemoteTask: true, errorCode: null },
  transcript: { episodeID: 1, taskID: 'old-task', revision: 1, rawSHA256: 'a'.repeat(64), language: 'zh', segmentCount: 4, contentBytes: 60 } };

test('Native active stages reuse progress presentation without inventing a percentage or AI result', () => {
  for (const status of ['PENDING', 'SUBMITTING', 'WAITING_REMOTE'] as ASRStatus[]) {
    const result = presentASRState({ ...state, task: { ...state.task!, status } })!;
    assert.equal(result.progress?.progress, null);
    assert.equal(result.progress?.progressText, '');
    assert.equal(result.progress?.running, status !== 'PENDING');
    assert.match(result.message, /ASR · chosen/);
    assert.doesNotMatch(result.message, /\d+%|AI.*完成/);
  }
});

test('remote read errors remain active and unknown submissions expose duplicate charge risk', () => {
  const result = presentASRState({ ...state, task: { ...state.task!, errorCode: 'PROVIDER_UNAVAILABLE' } })!;
  assert.ok(result.progress);
  assert.match(result.message, /服务配置或密钥不可用/);
  const unknown = presentASRState({ ...state, task: { ...state.task!, status: 'FAILED', errorCode: 'SUBMISSION_OUTCOME_UNKNOWN' } })!;
  assert.equal(unknown.progress, undefined);
  assert.match(unknown.message, /不会自动再次提交.*重复计费/);
});

test('replacement failure and cancellation preserve independently published transcript readiness', () => {
  const before = structuredClone(state);
  for (const status of ['FAILED', 'CANCELLED', 'COMPLETED'] as ASRStatus[]) {
    const result = presentASRState({ ...state, task: { ...state.task!, status } })!;
    assert.equal(result.actionLabel, status === 'COMPLETED' ? 'AI 处理' : '重新识别');
    assert.equal(result.progress, undefined);
  }
  assert.deepEqual(state, before);
});

test('a ready workspace hides the idle surface like Web; transcript-only content offers AI processing', () => {
  const transcriptOnly = presentASRState({ ...state, task: null });
  assert.equal(transcriptOnly?.actionLabel, 'AI 处理');
  assert.equal(transcriptOnly?.action, 'manage');
  assert.match(transcriptOnly?.message ?? '', /逐字稿已经完成.*AI 处理/);
  assert.doesNotMatch(transcriptOnly?.message ?? '', /尚未接入/);
  for (const task of [null, { ...state.task!, status: 'COMPLETED' as const }]) assert.equal(presentASRState({ ...state, task }, true), null);
  // Running and failed replacements still need attention on a ready episode.
  assert.ok(presentASRState(state, true)?.progress);
  const failed = presentASRState({ ...state, task: { ...state.task!, status: 'FAILED', errorCode: 'REMOTE_FAILED' } }, true);
  assert.equal(failed?.actionLabel, '重新识别'); assert.equal(failed?.action, 'asr'); assert.match(failed?.message ?? '', /供应商未完成转录/);
  // Knowledge without a transcript cannot be ready: the transcript entry stays.
  assert.equal(presentASRState({ ...state, task: null, transcript: null }, true)?.actionLabel, '生成逐字稿');
});

test('historical completed tasks cannot claim a deleted transcript is still available', () => {
  const result = presentASRState({ ...state, transcript: null, task: { ...state.task!, status: 'COMPLETED' } })!;
  assert.equal(result.message, '尚未生成逐字稿');
  assert.equal(result.actionLabel, '生成逐字稿');
  assert.equal(result.progress, undefined);
});
