import assert from 'node:assert/strict';
import test from 'node:test';
import { createClipClient, readClip, type ClipBridge } from '../src/clips/clip-client.ts';
import { readPlayerState } from '../src/player/player-contract.ts';

const id = 'b'.repeat(32);
const clip = { id, episode_id: 4, podcast_id: 2, start_seconds: 1, end_seconds: 3.5, title: '片段', status: 'SUCCEEDED',
  created_at: '2026-09-28T00:00:00.000Z', episode_title: '单集', podcast_title: '播客', episode_image_url: null, podcast_image_url: null,
  list_id: null, added_at: null, list_name: null, excerpt: '摘录', duration_seconds: 2.5, byte_count: 100 };
const reply = (value: unknown) => ({ valueJSON: JSON.stringify(value) });
const signal = () => new AbortController().signal;
function fixture() {
  const calls: unknown[] = [];
  const bridge = {
    async list(input: unknown) { calls.push(['list', input]); return reply([clip]); },
    async byIDs(input: unknown) { calls.push(['byIDs', input]); return reply([clip]); },
    async episodeClips(input: unknown) { calls.push(['episode', input]); return reply([clip]); },
    async detail() { return reply({ clip, sentences: [{ id: 0, start_seconds: 1, end_seconds: 2, speaker: null, text: '原文' }], source_layer: 'raw' }); },
    async summaryState() { return reply({ status: 'NOT_STARTED', summary: null, run_id: null, error: null }); },
    async create(input: unknown) { calls.push(['create', input]); return reply({ clip, summary_status: 'RUNNING', summary_error: null }); },
    async planRange(input: unknown) { calls.push(['plan', input]); return reply({ start_seconds: 1, end_seconds: 3, run_id: 'r' }); },
    async generateSummary(input: unknown) { calls.push(['summary', input]); return reply({ status: 'RUNNING', summary: null }); },
    async delete(input: { id: string }) { calls.push(['delete', input]); return reply(input.id); },
    async move(input: { listID: number }) { calls.push(['move', input]); return reply({ id: input.listID }); },
    async removeFromList(input: { id: string }) { calls.push(['remove', input]); return reply(input.id); },
  } as ClipBridge;
  return { bridge, calls, client: createClipClient(bridge, () => {}) };
}

test('clip cards and details expose only validated native facts and combine the separate summary state', async () => {
  const { client } = fixture();
  assert.deepEqual((await client.list(signal())).map(item => item.id), [id]);
  const detail = await client.detail(id, signal());
  assert.equal(detail.summary_status, 'NOT_STARTED'); assert.equal(detail.summary, null);
  assert.deepEqual(detail.sentences.map(item => item.text), ['原文']);
  for (const invalid of [{ id: '../x' }, { end_seconds: 1 }, { end_seconds: 700 }, { status: 'RUNNING' }, { list_id: 0 }, { duration_seconds: 0 }]) {
    assert.throws(() => readClip({ ...clip, ...invalid }), /格式/);
  }
  await assert.rejects(client.detail('not-a-clip', signal()), /身份/);
});

test('global and list reads page beyond 500 while queue recovery fetches exact old IDs', async () => {
  const { bridge, client } = fixture();
  const clips = Array.from({ length: 501 }, (_, i) => ({ ...clip, id: i.toString(16).padStart(32, '0'), list_id: i === 500 ? 3 : null }));
  const calls: string[] = [];
  bridge.list = async ({ limit, beforeID, listID }) => {
    calls.push('list');
    const scope = clips.filter(item => !listID || item.list_id === listID);
    const start = beforeID ? scope.findIndex(item => item.id === beforeID) + 1 : 0;
    return reply(scope.slice(start, start + limit));
  };
  assert.equal((await client.list()).length, 501);
  assert.equal(calls.length, 3);
  assert.deepEqual((await client.listForList(3)).map(item => item.id), [clips[500].id]);
  const before = calls.length;
  bridge.byIDs = async ({ ids }) => reply(clips.filter(item => ids.includes(item.id)));
  assert.deepEqual((await client.byIDs([clips[500].id, clips[0].id])).map(item => item.id), [clips[500].id, clips[0].id]);
  assert.equal(calls.length, before, 'recovery must not depend on the global list');
  bridge.byIDs = async () => reply([]);
  await assert.rejects(client.byIDs([clips[500].id]), /已变更/);
});

test('pagination stops on abort and rejects a repeated page instead of looping', async () => {
  const { bridge, client } = fixture();
  const page = Array.from({ length: 200 }, (_, i) => ({ ...clip, id: i.toString(16).padStart(32, '0') }));
  bridge.list = async () => reply(page);
  await assert.rejects(client.list(), /分页身份重复/);
  const controller = new AbortController(); let calls = 0;
  bridge.list = async () => { calls++; controller.abort(); return reply(page); };
  await assert.rejects(client.list(controller.signal), { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('creation, planning and summaries are explicit confirmed commands with the caller identity', async () => {
  const { client, calls } = fixture();
  const request = crypto.randomUUID();
  const created = await client.create({ episodeID: 4, startSeconds: 1, endSeconds: 3.5, title: '片段', requestID: request, capabilityID: 'cap' }, signal());
  assert.equal(created.summary_status, 'RUNNING');
  await client.planRange(4, 7, 'cap', signal());
  await client.generateSummary(id, 'cap', signal());
  assert.deepEqual(calls.map(call => (call as [string, Record<string, unknown>])[1].confirmed), [true, true, true]);
  assert.equal((calls[0] as [string, { requestID: string }])[1].requestID, request);
  assert.throws(() => client.create({ episodeID: 4, startSeconds: 3, endSeconds: 2, title: 'x', requestID: request, capabilityID: 'cap' }), /范围无效/);
  assert.throws(() => client.planRange(4, -1, 'cap'), /参数无效/);
});

test('an episode read rejects Clips from another episode; membership commands verify identity', async () => {
  const { bridge, client, calls } = fixture();
  bridge.episodeClips = async () => reply([{ ...clip, episode_id: 9 }]);
  await assert.rejects(client.episodeClips(4, signal()), /不属于当前单集/);
  await client.move(id, 5, signal()); await client.removeFromList(id, signal()); await client.delete(id, signal());
  assert.deepEqual(calls.map(call => (call as [string])[0]), ['move', 'remove', 'delete']);
  bridge.move = async () => reply({ id: 6 });
  await assert.rejects(client.move(id, 5, signal()), /列表身份/);
});

test('the player snapshot carries a validated native Clip review beside the paused episode', () => {
  const base = { schemaVersion: 1, sessionId: '22222222-2222-4222-8222-222222222222', sequence: 3, episodeID: 4, title: '单集',
    status: 'paused', position: 12, duration: 600, rate: 1, volume: 1, error: null, hasPrevious: false, hasNext: false };
  const review = { clipIDs: [id, 'c'.repeat(32)], index: 0, autoplayNext: true, clipID: id, status: 'playing', position: 0.5, duration: 2.5, error: null };
  const state = readPlayerState({ ...base, clipReview: review });
  assert.equal(state.status, 'paused'); assert.equal(state.clipReview?.clipID, id); assert.equal(state.clipReview?.status, 'playing');
  assert.equal(readPlayerState(base).clipReview, null);
  for (const invalid of [{ index: 2 }, { clipID: 'c'.repeat(32) }, { clipIDs: [id, id] }, { status: 'done' }, { autoplayNext: 'yes' }]) {
    assert.throws(() => readPlayerState({ ...base, clipReview: { ...review, ...invalid } }), /片段回顾/);
  }
});
