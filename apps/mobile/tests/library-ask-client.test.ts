import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createLibraryAskClient, type LibraryAskBridge } from '../src/ask/library-ask-client.ts';
import { createAskQuerySessions } from '../../../web/app/dashboard/ask/ask-query-sessions.ts';
import type { AskAnswer } from '../../../web/app/dashboard/ask/ask-types.ts';

const answer = (question = '睡眠'): AskAnswer => ({ question, answer: '原文证据[1]', mode: 'ai-grounded-retrieval',
  citations: [{ episode_id: 1, episode_title: '第一集', podcast_title: '节目', text: '睡眠研究', start_seconds: 42 }],
  ai: { run_id: 'saved-1', provider: 'fixture', model: 'model', api_mode: 'responses', reasoning_effort: '', latency_ms: 1 } });
function fixture(overrides: Partial<LibraryAskBridge> = {}) {
  const calls: string[] = [];
  const bridge: LibraryAskBridge = {
    async answer(input) { calls.push('answer'); assert.equal(input.confirmed, true); return { requestID: input.requestID, resultJSON: JSON.stringify(answer(input.question)) }; },
    async cancel() { calls.push('cancel'); },
    async history() { calls.push('history'); return { itemsJSON: JSON.stringify([{ id: 'saved-1', task: 'ask', question: '睡眠', status: 'SUCCEEDED', started_at: '2026-09-27T00:00:00Z' }]) }; },
    async saved() { calls.push('saved'); return { resultJSON: JSON.stringify(answer()) }; },
    async share({ id }) { calls.push('share:' + id); }, ...overrides,
  };
  return { calls, client: createLibraryAskClient(bridge, () => {}), bridge };
}
test('Ask explicit request, offline history/saved and sharing preserve separate bridge operations', async () => {
  const { client, calls } = fixture(); const signal = new AbortController().signal;
  assert.equal((await client.answer('睡眠', 'chosen-cap', signal)).question, '睡眠');
  assert.equal((await client.history(signal))[0].id, 'saved-1');
  assert.equal((await client.saved({ id: 'saved-1' }, signal))?.question, '睡眠');
  await client.share('saved-1');
  assert.deepEqual(calls, ['answer', 'history', 'saved', 'share:saved-1']);
});
test('Ask rejects mismatched request and question identities and malformed sources', async () => {
  for (const kind of ['request', 'question', 'source']) {
    const { client } = fixture({ async answer(input) {
      const value = answer(kind === 'question' ? '别的问题' : input.question);
      if (kind === 'source') value.citations[0].start_seconds = NaN;
      return { requestID: kind === 'request' ? 'other' : input.requestID, resultJSON: JSON.stringify(value) };
    } });
    await assert.rejects(client.answer('睡眠', 'chosen-cap', new AbortController().signal));
  }
});
test('Ask pre-abort never submits; late completion after cancel cannot publish', async () => {
  const { client, calls } = fixture(); const pre = new AbortController(); pre.abort();
  await assert.rejects(client.answer('睡眠', 'cap', pre.signal), { name: 'AbortError' }); assert.deepEqual(calls, []);
  let finish!: () => void;
  const f = fixture({ answer: input => new Promise(resolve => { finish = () => resolve({ requestID: input.requestID, resultJSON: JSON.stringify(answer()) }); }) });
  const controller = new AbortController(), pending = f.client.answer('睡眠', 'cap', controller.signal);
  controller.abort(); controller.abort(); finish();
  await assert.rejects(pending, { name: 'AbortError' }); assert.deepEqual(f.calls, ['cancel']);
});
test('Ask exposes failed native cancellation instead of silently swallowing it', async () => {
  const controller = new AbortController();
  const { client } = fixture({ async answer(input) { controller.abort(); return { requestID: input.requestID, resultJSON: JSON.stringify(answer()) }; },
    async cancel() { throw new Error('offline bridge'); } });
  await assert.rejects(client.answer('睡眠', 'cap', controller.signal), /无法确认停止/);
});
test('Ask saved identity and late history reads are checked without generation', async () => {
  const f = fixture(); const controller = new AbortController();
  await assert.rejects(f.client.saved({ id: 'other' }, controller.signal), /身份不一致/);
  await assert.rejects(f.client.saved({ question: '其他问题' }, controller.signal), /身份不一致/);
  const pending = f.client.history(controller.signal); controller.abort();
  await assert.rejects(pending, { name: 'AbortError' }); assert.ok(!f.calls.includes('answer'));
});
test('shared Ask sessions preserve StrictMode handoff and cancel on actual route leave', async () => {
  let received!: AbortSignal;
  const sessions = createAskQuerySessions<string>((_q, _cap, signal) => { received = signal; return new Promise(() => {}); });
  assert.equal(sessions.getAskQuerySession('睡眠'), null);
  const session = sessions.startAskQuery('睡眠', 'chosen');
  const detach = session.attach(); detach(); const remount = session.attach();
  await wait(240); assert.equal(received.aborted, false);
  remount(); await wait(240); assert.equal(received.aborted, true);
});
test('new Ask cancels previous attempt; explicit stop clears only matching session', async () => {
  const signals: AbortSignal[] = [];
  const sessions = createAskQuerySessions<string>((q, _cap, signal) => { signals.push(signal); return Promise.resolve(answer(q)); });
  await sessions.startAskQuery('睡眠', 'first').promise;
  const second = sessions.startAskQuery('记忆', 'second'); assert.equal(signals[0].aborted, true);
  sessions.cancelAskQuery('睡眠'); assert.equal(signals[1].aborted, false);
  sessions.cancelAskQuery('记忆'); assert.equal(signals[1].aborted, true);
  assert.equal(sessions.getAskQuerySession(second.question), null);
});
