import test from 'node:test';
import assert from 'node:assert/strict';
import { createProcessingPipeline, deviceProcessingJob } from '../src/episodes/episode-processing.ts';
import type { ASREpisodeState, ASRStatus } from '../src/asr/asr-contract.ts';
import type { KnowledgeState } from '../src/knowledge/knowledge-client.ts';

const TASK = '11111111-2222-3333-4444-555555555555';
test('a stopped remote ASR poll exposes recovery instead of an endless processing bar', () => {
  const state = asrState('WAITING_REMOTE');
  state.task!.errorCode = 'PROVIDER_UNAVAILABLE';
  const result = job(state, knowledgeState('EMPTY'))!;
  assert.equal(result.status, 'FAILED');
  assert.match(result.error_message!, /原任务/);
  assert.match(result.error_message!, /不会重新提交/);
});
test('only unaccepted stale capability refreshes the model with the same UUID', async () => {
  for (const code of ['KNOWLEDGE_MODEL_CHANGED', 'NETWORK_UNKNOWN']) {
    let callback!: () => void;
    const calls: Array<{ capabilityID: string; requestID: string }> = [];
    let models = 0;
    const p = createProcessingPipeline({
      asrState: async () => asrState('COMPLETED', true), knowledgeState: async () => knowledgeState('EMPTY'),
      currentModel: async () => { models++; return { capabilityID: 'new', providerID: 'p', model: 'm', providerName: 'P', destination: 'd' }; },
      startKnowledge: async input => { calls.push(input); if (calls.length === 1) throw Object.assign(new Error('rejected'), { code }); },
      storage: null, schedule: next => { callback = next; return 1; }, cancel: () => {}, requestID: () => 'SAME',
    });
    p.request(7, { capabilityID: 'retired' }); callback();
    await new Promise(done => setImmediate(done));
    assert.equal(models, code === 'KNOWLEDGE_MODEL_CHANGED' ? 1 : 0);
    assert.deepEqual(calls.map(c => [c.capabilityID, c.requestID]), code === 'KNOWLEDGE_MODEL_CHANGED'
      ? [['retired', 'SAME'], ['new', 'SAME']] : [['retired', 'SAME']]);
  }
});

test('durable stage and batch counts reach the shared processing surface', () => {
  const k = { ...knowledgeState('PENDING'), processing: { activity: 'editing_content' as const, progress: 82, batchIndex: 3, batchCount: 8, batchCompleted: 2 } };
  const result = job(asrState('COMPLETED', true), k)!;
  assert.deepEqual([result.activity, result.batch_index, result.batch_count, result.batch_completed], ['editing_content', 3, 8, 2]);
  assert.equal(result.progress_is_estimate, true);
});

test('native elapsed estimate reaches the shared Web job and an accepted stage outranks the handoff', () => {
  const k = { ...knowledgeState('PENDING'), processing: { activity: 'cleaning_transcript' as const, progress: 19,
    batchIndex: 2, batchCount: 9, batchCompleted: 1, startedAt: 100, elapsedSeconds: 120, estimatedDurationSeconds: 600 } };
  const result = job(asrState('COMPLETED', true), k, true)!;
  assert.deepEqual([result.stage, result.progress, result.elapsed_seconds, result.estimated_duration_seconds], ['cleaning_transcript', 19, 120, 600]);
  assert.equal(result.batch_count, 9);
  assert.equal(result.started_at, new Date(100000).toISOString());
  const unknown = job(asrState('COMPLETED', true), { ...k, status: 'RESULT_UNKNOWN', failedStage: 'transcript.cleanup.2', errorCode: 'REQUEST_TIMEOUT' })!;
  assert.equal(unknown.progress, 19); assert.match(unknown.error_message!, /超时/); assert.match(unknown.error_message!, /没有自动重发/);
});

test('an intermittent local handoff read retries without a failed job or duplicate submission', async () => {
  let callback!: () => void, reads = 0, starts = 0;
  const p = createProcessingPipeline({
    asrState: async () => { if (++reads === 1) throw Error('local bridge busy'); return asrState('COMPLETED', true); },
    knowledgeState: async () => knowledgeState('EMPTY'), currentModel: async () => ({ capabilityID: 'c', providerID: 'p', model: 'm', providerName: 'P', destination: 'd' }),
    startKnowledge: async () => { starts++; }, storage: null,
    schedule: next => { callback = next; return 1; }, cancel: () => {}, requestID: () => 'SAME',
  });
  p.request(7); callback(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(p.snapshot(7), { waiting: true, error: null }); assert.equal(starts, 0);
  callback(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(starts, 1); assert.equal(p.snapshot(7).waiting, false);
});
const asrState = (status: ASRStatus | null, transcript = false): ASREpisodeState => ({
  episodeID: 7, transcriptRevision: transcript ? 1 : 0,
  task: status ? { id: TASK, episodeID: 7, status, providerName: 'ElevenLabs', model: 'scribe_v2',
    hasRemoteTask: status === 'WAITING_REMOTE', errorCode: status === 'FAILED' ? 'REMOTE_FAILED' : null } : null,
  transcript: transcript ? { episodeID: 7, taskID: TASK, revision: 1, rawSHA256: 'a'.repeat(64), language: 'zh', segmentCount: 3, contentBytes: 90 } : null,
});
const knowledgeState = (status: string, bundleID: string | null = null): KnowledgeState =>
  ({ episodeID: 7, generation: 1, bundleID, sourceAvailable: true, sourceKind: 'canonical_asr', status });
const job = (asr: ASREpisodeState | null, knowledge: KnowledgeState | null = null, waitingForAI = false, failure: string | null = null) =>
  deviceProcessingJob({ episodeID: 7, asr, knowledge, waitingForAI, failure });

test('one processing job spans transcription and AI content, with Web stages and estimated progress', () => {
  assert.equal(job(asrState(null)), null, 'an unprocessed episode offers "AI 处理"');
  assert.deepEqual([job(asrState('PENDING'))?.status, job(asrState('PENDING'))?.stage], ['PENDING', 'queued']);
  assert.deepEqual([job(asrState('SUBMITTING'))?.stage, job(asrState('SUBMITTING'))?.progress], ['transcribing', 22]);
  assert.deepEqual([job(asrState('WAITING_REMOTE'))?.status, job(asrState('WAITING_REMOTE'))?.progress], ['RUNNING', 38]);
  assert.equal(job(asrState('WAITING_REMOTE'))?.progress_is_estimate, true);
  assert.deepEqual([job(asrState('COMPLETED', true), knowledgeState('EMPTY'), true)?.stage, job(asrState('COMPLETED', true), null, true)?.progress],
    ['queued', 0]);
  for (const status of ['PENDING', 'WAITING_FOREGROUND']) {
    assert.deepEqual([job(asrState('COMPLETED', true), knowledgeState(status))?.status, job(asrState('COMPLETED', true), knowledgeState(status))?.stage],
      ['RUNNING', 'generating_knowledge']);
  }
  assert.equal(job(asrState('COMPLETED', true), knowledgeState('PUBLISHED', 'bundle')), null);
});

test('failures surface as a failed job with the reason; a saved transcript keeps AI-only retry', () => {
  assert.match(job(asrState('FAILED'))?.error_message ?? '', /供应商未完成转录/);
  assert.equal(job(asrState('CANCELLED'))?.status, 'FAILED');
  // A later failed re-transcription does not hide the saved transcript.
  assert.equal(job(asrState('FAILED', true)), null);
  assert.match(job(asrState('COMPLETED', true), knowledgeState('FAILED'))?.error_message ?? '', /AI 处理未完成/);
  assert.match(job(asrState('COMPLETED', true), knowledgeState('RESULT_UNKNOWN'))?.error_message ?? '', /没有自动重发/);
  assert.equal(job(asrState(null), null, false, '当前没有可用的处理配置')?.error_message, '当前没有可用的处理配置');
});

function harness(options: { asr: ASREpisodeState[]; knowledge?: KnowledgeState; model?: boolean; saved?: string }) {
  const store = new Map<string, string>(options.saved ? [['lintin.episodeAIAfterTranscript', options.saved]] : []);
  const timers: Array<() => void> = [];
  const started: unknown[] = [];
  let reads = 0;
  const pipeline = createProcessingPipeline({
    asrState: async () => options.asr[Math.min(reads++, options.asr.length - 1)],
    knowledgeState: async () => options.knowledge ?? knowledgeState('EMPTY'),
    currentModel: async () => { if (options.model === false) throw new Error('请先在「设置 › 开发者」中启用模型服务。'); return { capabilityID: 'cap-1', providerID: 'p', model: 'm', providerName: 'P', destination: 'd' }; },
    startKnowledge: async input => { started.push(input); },
    storage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => { store.set(key, value); } },
    schedule: callback => { timers.push(callback); return timers.length; },
    cancel: () => {},
    requestID: () => 'REQ-1',
  });
  const runNext = async () => { timers.shift()?.(); for (let i = 0; i < 5; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  return { pipeline, store, started, runNext };
}

test('AI content starts by itself once the transcription finishes, with the current model', async () => {
  const h = harness({ asr: [asrState('WAITING_REMOTE'), asrState('COMPLETED', true)] });
  h.pipeline.request(7);
  assert.deepEqual(h.pipeline.snapshot(7), { waiting: true, error: null });
  assert.equal(JSON.parse(h.store.get('lintin.episodeAIAfterTranscript')!)[0].episodeID, 7);
  await h.runNext();                          // still transcribing
  assert.deepEqual(h.started, []);
  await h.runNext();                          // transcript saved
  assert.deepEqual(h.started, [{ episodeID: 7, capabilityID: 'cap-1', requestID: 'REQ-1', confirmed: true }]);
  assert.deepEqual(h.pipeline.snapshot(7), { waiting: false, error: null });
  assert.equal(h.store.get('lintin.episodeAIAfterTranscript'), '[]');
});

test('no transcript, a running AI step, or a missing model never starts a second request', async () => {
  const failed = harness({ asr: [asrState('FAILED')] });
  failed.pipeline.request(7); await failed.runNext();
  assert.deepEqual([failed.started, failed.pipeline.snapshot(7)], [[], { waiting: false, error: null }]);

  const running = harness({ asr: [asrState('COMPLETED', true)], knowledge: knowledgeState('WAITING_FOREGROUND') });
  running.pipeline.request(7); await running.runNext();
  assert.deepEqual(running.started, []);

  const noModel = harness({ asr: [asrState('COMPLETED', true)], model: false });
  noModel.pipeline.request(7); await noModel.runNext();
  assert.deepEqual(noModel.started, []);
  assert.deepEqual(noModel.pipeline.snapshot(7), { waiting: true, error: '请先在「设置 › 开发者」中启用模型服务。' });
  noModel.pipeline.request(7);
  assert.equal(noModel.pipeline.snapshot(7).error, null);
});

test('a waiting AI step survives an app restart; invalid saved data is ignored', async () => {
  const h = harness({ asr: [asrState('COMPLETED', true)], saved: '[7,"x",-1]' });
  assert.equal(h.pipeline.snapshot(7).waiting, true);
  h.pipeline.resume(); await h.runNext();
  assert.equal(h.started.length, 1);
  assert.equal(harness({ asr: [asrState(null)], saved: '{' }).pipeline.snapshot(7).waiting, false);
});

test('no task or an older failed task cannot consume a new ASR handoff', async () => {
  const old = asrState('FAILED'); old.task!.id = 'OLD';
  const h = harness({ asr: [asrState(null), old, asrState('WAITING_REMOTE'), asrState('COMPLETED', true)] });
  h.pipeline.request(7, { asrTaskID: TASK });
  for (let index = 0; index < 3; index++) {
    await h.runNext();
    assert.equal(h.pipeline.snapshot(7).waiting, true);
    assert.equal(h.started.length, 0);
  }
  await h.runNext(); assert.equal(h.started.length, 1);
});

test('a cancelled in-flight read cannot start AI after its late completion', async () => {
  let resolve!: (value: ASREpisodeState) => void;
  let callback!: () => void;
  let starts = 0;
  const p = createProcessingPipeline({
    asrState: () => new Promise(done => { resolve = done; }),
    knowledgeState: async () => knowledgeState('EMPTY'),
    currentModel: async () => ({ capabilityID: 'c', providerID: 'p', model: 'm', providerName: 'P', destination: 'd' }),
    startKnowledge: async () => { starts++; }, storage: null,
    schedule: next => { callback = next; return 1; }, cancel: () => {}, requestID: () => 'REQUEST',
  });
  p.request(7); callback(); p.cancel(7); resolve(asrState('COMPLETED', true));
  await new Promise(done => setImmediate(done));
  assert.equal(starts, 0);
});

test('restart during handoff retains the submission UUID and the selected model', async () => {
  let callback!: () => void;
  let saved = '[]';
  let submitted!: unknown;
  const p = createProcessingPipeline({
    asrState: async () => asrState('COMPLETED', true), knowledgeState: async () => knowledgeState('EMPTY'),
    currentModel: async () => { throw Error('must keep selected model'); },
    startKnowledge: input => { submitted = input; return new Promise(() => {}); },
    storage: { getItem: () => saved, setItem: (_, value) => { saved = value; } },
    schedule: next => { callback = next; return 1; }, cancel: () => {}, requestID: () => 'STABLE-UUID',
  });
  p.request(7, { capabilityID: 'selected-cap' }); callback();
  await new Promise(done => setImmediate(done));
  assert.equal(JSON.parse(saved)[0].requestID, 'STABLE-UUID');
  const restarted = harness({ asr: [asrState('COMPLETED', true)], saved });
  restarted.pipeline.resume(); await restarted.runNext();
  assert.deepEqual(restarted.started, [submitted]);
});

test('a native result after a lost response is not regenerated on restart', async () => {
  const saved = JSON.stringify([{ episodeID: 7, requestID: 'REQ-1', submitted: true, capabilityID: 'cap-1' }]);
  for (const status of ['PUBLISHED', 'FAILED', 'RESULT_UNKNOWN']) {
    const h = harness({ asr: [asrState('COMPLETED', true)], saved, knowledge: { ...knowledgeState(status), taskID: 'REQ-1' } });
    h.pipeline.resume(); await h.runNext();
    assert.equal(h.started.length, 0, status);
    assert.equal(h.pipeline.snapshot(7).waiting, false);
  }
});

test('explicit replacement names the exact unknown task and survives the handoff', async () => {
  const saved = JSON.stringify([{ episodeID: 7, requestID: 'NEW', capabilityID: 'cap-1', replacingUnknownTaskID: 'OLD' }]);
  const h = harness({ asr: [asrState('COMPLETED', true)], saved, knowledge: { ...knowledgeState('RESULT_UNKNOWN'), taskID: 'OLD' } });
  h.pipeline.resume(); await h.runNext();
  assert.deepEqual(h.started, [{ episodeID: 7, requestID: 'NEW', capabilityID: 'cap-1', replacingUnknownTaskID: 'OLD', confirmed: true }]);
  assert.equal(h.pipeline.snapshot(7).waiting, false);
});

test('submission failure pauses and explicit retry reuses the same native request', async () => {
  let callback!: () => void;
  let fail = true;
  const calls: unknown[] = [];
  let saved = '[]';
  const p = createProcessingPipeline({
    asrState: async () => asrState('COMPLETED', true), knowledgeState: async () => knowledgeState('EMPTY'),
    currentModel: async () => ({ capabilityID: 'c', providerID: 'p', model: 'm', providerName: 'P', destination: 'd' }),
    startKnowledge: async input => { calls.push(input); if (fail) throw Error('bridge response lost'); },
    storage: { getItem: () => saved, setItem: (_, value) => { saved = value; } },
    schedule: next => { callback = next; return 1; }, cancel: () => {}, requestID: () => 'STABLE',
  });
  const tick = async () => { callback(); await new Promise(done => setImmediate(done)); };
  p.request(7); p.request(7); await tick();
  assert.equal(calls.length, 1);
  assert.equal(p.snapshot(7).error, 'bridge response lost');
  assert.equal(JSON.parse(saved)[0].requestID, 'STABLE');
  fail = false; p.request(7); await tick();
  assert.equal(calls.length, 2); assert.deepEqual(calls[0], calls[1]);
  assert.equal(saved, '[]');
});

test('explicit retry of a confirmed failed native attempt replaces a lost-response handoff exactly once', async () => {
  for (const status of ['FAILED', 'RESULT_UNKNOWN']) {
    let callback!: () => void, serial = 0;
    let current = knowledgeState('EMPTY');
    const calls: Array<{ requestID: string; replacingUnknownTaskID?: string }> = [];
    const p = createProcessingPipeline({
      asrState: async () => asrState('COMPLETED', true), knowledgeState: async () => current,
      currentModel: async () => ({ capabilityID: 'cap', providerID: 'p', model: 'm', providerName: 'P', destination: 'd' }),
      startKnowledge: async input => {
        calls.push(input);
        if (calls.length === 1) {
          current = { ...knowledgeState(status), taskID: input.requestID };
          throw new Error('reply lost after native acceptance');
        }
      }, storage: null,
      schedule: next => { callback = next; return 1; }, cancel: () => {}, requestID: () => `REQUEST-${++serial}`,
    });
    const tick = async () => { callback(); await new Promise(done => setImmediate(done)); };
    p.request(7); await tick();
    const options = { retryingTaskID: 'REQUEST-1', ...(status === 'RESULT_UNKNOWN' ? { replacingUnknownTaskID: 'REQUEST-1' } : {}) };
    p.request(7, options); p.request(7, options); await tick();
    assert.deepEqual(calls.map(c => c.requestID), ['REQUEST-1', 'REQUEST-2'], status);
    assert.equal(calls[1]?.replacingUnknownTaskID, status === 'RESULT_UNKNOWN' ? 'REQUEST-1' : undefined);
    assert.equal(p.snapshot(7).waiting, false);
  }
});
