import test from 'node:test';
import assert from 'node:assert/strict';
import { createProcessingPipeline, type NativeProcessingStart, type NativeProcessingState } from '../src/episodes/episode-processing.ts';

const flush = () => new Promise(resolve => setImmediate(resolve));

test('unknown in-flight results retain the system-expiration cause and never auto-submit again', async () => {
  const h = harness(); h.pipeline.request(7, { capabilityID: 'cap' }); await flush();
  h.status('RESULT_UNKNOWN', 'EXECUTION_EXPIRED'); await h.tick();
  assert.match(h.pipeline.snapshot(7).error!, /系统已停止后台执行/);
  assert.match(h.pipeline.snapshot(7).error!, /结果未知.*保留成功步骤/);
  const reopened = createProcessingPipeline(h.deps); reopened.resume(); await flush();
  assert.equal(h.calls.length, 1);
});
function harness() {
  const calls: NativeProcessingStart[] = [], store = new Map<string, string>();
  let timer = () => {}, sequence = 0, status = 'TRANSCRIBING', failStart: boolean | string = false, failRead = false, errorCode: string | undefined;
  const snapshot = (id: string): NativeProcessingState => ({ request: { requestID: id, episodeID: 7 }, status, errorCode });
  const deps = {
    asrState: async () => { throw Error('JS must not coordinate ASR'); },
    knowledgeState: async () => { throw Error('JS must not coordinate knowledge'); },
    startKnowledge: async () => { throw Error('JS must not submit the next stage'); },
    currentModel: async () => ({ capabilityID: 'cap', providerID: 'p', model: 'm', providerName: 'P', destination: 'd' }),
    storage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } },
    requestID: () => `request-${++sequence}`, cancel: () => {},
    schedule: (next: () => void) => { timer = next; return 1; },
    native: {
      start: async (input: NativeProcessingStart) => { calls.push(input); if (failStart) { const code = failStart; failStart = false; throw Object.assign(Error('Lost bridge reply'), { code }); } return snapshot(input.requestID); },
      state: async (id: string) => { if (failRead) { failRead = false; throw Error('Temporary read failure'); } return snapshot(id); },
    },
  };
  return { deps, calls, pipeline: createProcessingPipeline(deps),
    status: (value: string, code?: string) => { status = value; errorCode = code; }, failStart: (code?: string) => { failStart = code ?? true; }, failRead: () => { failRead = true; },
    tick: async () => { timer(); await flush(); } };
}

test('a tap delegates the complete chain immediately, without waiting for the JS timer', async () => {
  const h = harness();
  h.pipeline.request(7, { capabilityID: 'cap', asrTaskID: 'asr', asrProviderID: 'asr-provider', asrProviderRevision: 3 });
  assert.equal(h.calls.length, 1);
  assert.deepEqual([h.calls[0].asrTaskID, h.calls[0].asrProviderID, h.calls[0].asrProviderRevision], ['asr', 'asr-provider', 3]);
  await flush(); h.status('GENERATING'); await h.tick();
  assert.equal(h.calls.length, 1, 'No additional model submission at the ASR handoff');
  h.status('SUCCEEDED'); await h.tick();
  assert.equal(h.pipeline.snapshot(7).waiting, false);
});

test('destroyed/reopened page resumes reads of the same native owner, never resubmits stages', async () => {
  const h = harness(); h.pipeline.request(7, { capabilityID: 'cap' }); await flush();
  const reopened = createProcessingPipeline(h.deps);
  h.status('SUCCEEDED'); reopened.resume(); await flush();
  assert.equal(reopened.snapshot(7).waiting, false); assert.equal(h.calls.length, 1);
});

test('lost native acknowledgement keeps identity and local read errors never restart native work', async () => {
  const h = harness(); h.failStart(); h.pipeline.request(7, { capabilityID: 'cap' }); await flush();
  assert.match(h.pipeline.snapshot(7).error!, /Lost bridge/);
  h.pipeline.request(7); await flush();
  assert.deepEqual(h.calls.map(c => c.requestID), ['request-1', 'request-1']);
  h.failRead(); await h.tick();
  assert.equal(h.pipeline.snapshot(7).error, null); assert.equal(h.calls.length, 2);
});

test('background expiry requires an explicit resume of the same native identity', async () => {
  const h = harness(); h.pipeline.request(7, { capabilityID: 'cap' }); await flush();
  h.status('PAUSED'); await h.tick();
  assert.match(h.pipeline.snapshot(7).error!, /保留处理进度/);
  assert.equal(h.calls.length, 1);
  h.status('GENERATING'); h.pipeline.request(7); await flush();
  assert.equal(h.calls[1].requestID, h.calls[0].requestID); assert.equal(h.calls[1].resume, true);
});

test('native foreground auto-resume clears the pause error without another submit', async () => {
  const h = harness(); h.pipeline.request(7, { capabilityID: 'cap' }); await flush();
  h.status('PAUSED'); await h.tick();
  assert.match(h.pipeline.snapshot(7).error!, /保留处理进度/);
  h.status('GENERATING'); await h.tick();
  assert.equal(h.pipeline.snapshot(7).error, null);
  assert.equal(h.calls.length, 1, 'native owns the continuation; JS only reads');
});

test('known failure and unknown submission only get a new identity on an explicit retry', async () => {
  for (const status of ['FAILED', 'RESULT_UNKNOWN']) {
    const h = harness(); h.pipeline.request(7, { capabilityID: 'cap' }); await flush();
    h.status(status); await h.tick(); assert.equal(h.calls.length, 1);
    h.status('GENERATING');
    h.pipeline.request(7, { capabilityID: 'cap', replacingUnknownTaskID: status === 'RESULT_UNKNOWN' ? 'request-1' : undefined });
    await flush(); assert.deepEqual(h.calls.map(c => c.requestID), ['request-1', 'request-2']);
  }
});

test('native stale-model rejection refreshes only the unaccepted binding with the same identity', async () => {
  const h = harness(); h.failStart('KNOWLEDGE_MODEL_CHANGED');
  h.pipeline.request(7, { capabilityID: 'retired' }); await flush();
  assert.deepEqual(h.calls.map(c => [c.requestID, c.capabilityID]), [['request-1', 'retired'], ['request-1', 'cap']]);
  assert.equal(h.pipeline.snapshot(7).error, null);
});

test('local API timeout explains network reachability while preserving the unknown-result retry boundary', async () => {
  const h = harness(); h.pipeline.request(7, { capabilityID: 'cap' }); await flush();
  h.status('RESULT_UNKNOWN', 'LOCAL_ENDPOINT_TIMEOUT'); await h.tick();
  const error = h.pipeline.snapshot(7).error!;
  assert.match(error, /本地 API 超时/); assert.match(error, /蜂窝或其他网络/);
  assert.match(error, /结果未知/); assert.match(error, /可能再次计费/);
  await h.tick(); assert.equal(h.calls.length, 1);
});
