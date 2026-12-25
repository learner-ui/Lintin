import assert from 'node:assert/strict';
import test from 'node:test';
import { createASRClient, type ASRBridge, type ASRStart } from '../src/asr/asr-client.ts';

const state = { state: { episodeID: 1, transcriptRevision: 0 } };
function fixture() {
  const calls: { method: string; options: unknown }[] = [];
  const method = (name: string) => async (options: unknown) => { calls.push({ method: name, options }); return state; };
  const bridge: ASRBridge = { episodeState: method('state'), start: method('start'), cancel: method('cancel'),
    resumeRemote: method('resume'), segments: method('segments'), deleteTranscript: method('delete') };
  return { calls, bridge, client: createASRClient(bridge, () => {}) };
}

test('ASR reads and remote recovery never initiate a paid submission', async () => {
  const { client, calls } = fixture();
  await client.state(1, new AbortController().signal);
  await client.resumeRemote('existing-remote-task');
  assert.deepEqual(calls.map(call => call.method), ['state', 'resume']);
});

test('late read after page disposal is discarded without cancelling the native task', async () => {
  const { bridge, calls } = fixture();
  let finish!: (value: unknown) => void;
  bridge.episodeState = () => new Promise(resolve => { finish = resolve; });
  const client = createASRClient(bridge, () => {});
  const controller = new AbortController();
  const result = client.state(1, controller.signal);
  controller.abort(); finish(state);
  await assert.rejects(result, { name: 'AbortError' });
  assert.deepEqual(calls, []);
  await assert.rejects(client.state(1, controller.signal), { name: 'AbortError' });
});

test('ambiguous submit retry preserves request identity and confirmation is required', async () => {
  const { client, calls, bridge } = fixture();
  const request: ASRStart = { episodeID: 1, providerID: 'provider', providerRevision: 3,
    requestID: '00000000-0000-4000-8000-000000000001', confirmed: true };
  let attempt = 0;
  bridge.start = async options => {
    calls.push({ method: 'start', options });
    if (attempt++ === 0) throw new Error('bridge disconnected after native acceptance');
    return state;
  };
  await assert.rejects(client.start(request));
  await client.start(request);
  assert.deepEqual(calls.map(call => call.options), [request, request]);
  await assert.rejects(client.start({ ...request, confirmed: false } as unknown as ASRStart));
  await assert.rejects(client.cancel('task', false as true));
  await assert.rejects(client.remove(1, 0, false as true));
  assert.equal(calls.length, 2);
});

test('unsupported platform fails before any native action', async () => {
  const { bridge, calls } = fixture();
  const client = createASRClient(bridge, () => { throw new Error('iOS required'); });
  await assert.rejects(client.state(1, new AbortController().signal), /iOS required/);
  assert.deepEqual(calls, []);
});
