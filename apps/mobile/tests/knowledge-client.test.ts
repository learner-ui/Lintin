import test from 'node:test';
import assert from 'node:assert/strict';
import { createKnowledgeClient, type KnowledgeBridge } from '../src/knowledge/knowledge-client.ts';

function fixture() {
  const calls: string[] = [];
  const state = { episodeID: 7, generation: 2, bundleID: 'saved', sourceAvailable: true, sourceKind: 'canonical_asr', status: 'COMPLETED' };
  const content = { episodeID: 7, bundleID: 'saved', providerID: 'provider', model: 'gemini-fixture',
    promptVersion: 'recorded-version', inputSHA256: 'recorded-hash', publishedAt: 1000, sourceAvailable: true,
    json: JSON.stringify({ summary: 'Fixture summary', takeaways: [], outline: [], mindmap: { name: 'Fixture' }, keywords: [], highlights: [], qa: [], coverage: {} }) };
  const bridge: KnowledgeBridge = {
    async episodeState() { calls.push('state'); return { state }; },
    async models() { calls.push('models'); return { models: [] }; },
    async content() { calls.push('content'); return { content }; },
    async start() { calls.push('start'); return { state }; },
    async deleteContent() { calls.push('delete'); return { state: { ...state, bundleID: null } }; },
  };
  return { calls, state, content, bridge, client: createKnowledgeClient(bridge, () => {}) };
}

test('opening content projects persisted provenance without any generation call', async () => {
  const f = fixture(), signal = new AbortController().signal;
  assert.equal((await f.client.state(7, signal)).bundleID, 'saved');
  assert.deepEqual(await f.client.models(signal), []);
  const document = await f.client.document(7, 'saved', signal);
  assert.equal(document.artifact.output.summary, 'Fixture summary');
  assert.equal(document.artifact.input_sha256, 'recorded-hash');
  assert.equal(document.artifact.created_at, '1970-01-01T00:16:40.000Z');
  assert.equal(document.artifact.prompt_version, 'recorded-version');
  assert.deepEqual(f.calls, ['state', 'models', 'content']);
});
test('stale episode or bundle responses are not displayed', async () => {
  const f = fixture(), signal = new AbortController().signal;
  await assert.rejects(f.client.state(8, signal), /状态无效/);
  await assert.rejects(f.client.document(7, 'new', signal), /版本已变化/);
  f.content.episodeID = 8;
  await assert.rejects(f.client.document(7, 'saved', signal), /版本已变化/);
});
test('abort discards a late read but does not claim cancellation of native work', async () => {
  const f = fixture(), controller = new AbortController();
  f.bridge.content = async () => { controller.abort(); return { content: f.content }; };
  await assert.rejects(f.client.document(7, 'saved', controller.signal), { name: 'AbortError' });
  assert.deepEqual(f.calls, []);
});
test('mutation confirmation is required and request identity is retained', async () => {
  const f = fixture();
  const input = { episodeID: 7, capabilityID: 'verified', requestID: 'same-request', confirmed: true as const };
  await assert.rejects(f.client.start({ ...input, confirmed: false as unknown as true }), /确认/);
  await assert.rejects(f.client.remove(7, 2, false as unknown as true), /确认/);
  assert.deepEqual(f.calls, []);
  f.bridge.start = async received => { assert.deepEqual(received, input); return { state: f.state }; };
  await f.client.start(input);
  f.bridge.deleteContent = async received => {
    assert.deepEqual(received, { episodeID: 7, expectedGeneration: 2, confirmed: true });
    return { state: { ...f.state, bundleID: null } };
  };
  assert.equal((await f.client.remove(7, 2, true)).bundleID, null);
});
test('retained AI remains readable with no source and malformed payloads fail visibly', async () => {
  const f = fixture(), signal = new AbortController().signal;
  f.content.sourceAvailable = false;
  assert.equal((await f.client.document(7, 'saved', signal)).sourceAvailable, false);
  f.content.json = '{}';
  await assert.rejects(f.client.document(7, 'saved', signal), /不完整/);
});
