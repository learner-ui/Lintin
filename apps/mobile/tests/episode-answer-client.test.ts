import assert from 'node:assert/strict';
import test from 'node:test';
import { createEpisodeAnswerClient, type EpisodeAnswerBridge } from '../src/chat/episode-answer-client.ts';

const request = { episode_id: 7, question: '本集说什么？', context: [] };
const citation = { episode_id: 7, episode_title: '本期', podcast_title: '节目', start_seconds: 12, text: '来源' };
function fixture() {
  const calls: string[] = [];
  let listener: Parameters<EpisodeAnswerBridge['addListener']>[1];
  let run!: Parameters<EpisodeAnswerBridge['answer']>[0];
  const result = { question: request.question, answer: '答案[1]', mode: 'ai-grounded-retrieval', citations: [citation] };
  const bridge: EpisodeAnswerBridge = {
    async addListener(_name, callback) { calls.push('listen'); listener = callback; return { async remove() { calls.push('remove'); } }; },
    async answer(input) {
      calls.push('answer'); run = input;
      listener({ ...input, type: 'sources', citationsJSON: JSON.stringify([citation]) });
      listener({ ...input, type: 'delta', text: '答案' });
      listener({ ...input, type: 'delta', text: '[1]' });
      return { ...input, resultJSON: JSON.stringify(result) };
    },
    async cancel() { calls.push('cancel'); },
  };
  const history = { async read() { calls.push('history'); return { revision: 3, messages: [] }; }, async save() { throw new Error('not owned'); } };
  const client = createEpisodeAnswerClient(bridge, history, () => undefined);
  return { calls, bridge, client, result, run: () => run, emit: (value: Parameters<typeof listener>[0]) => listener(value) };
}

test('native sources and deltas reach the shared hook before final answer with revision binding', async () => {
  const f = fixture(), progress: string[] = [];
  const result = await f.client(request, 'capability', new AbortController().signal, text => progress.push(text));
  assert.deepEqual(progress, ['答案', '答案[1]']); assert.deepEqual(result, f.result);
  assert.deepEqual(f.calls, ['history', 'listen', 'answer', 'remove']);
  assert.equal(f.run().historyRevision, 3); assert.equal(f.run().confirmed, true);
  assert.equal(f.run().question, request.question); assert.equal(f.run().conversationJSON, '[]');
});

test('abort cancels precisely the active native request, ignores late deltas and removes listener', async () => {
  const f = fixture(), abort = new AbortController(), progress: string[] = [];
  const original = f.bridge.answer;
  f.bridge.answer = async input => {
    const result = await original(input); abort.abort();
    f.emit({ ...input, type: 'delta', text: 'late' }); return result;
  };
  await assert.rejects(f.client(request, 'cap', abort.signal, text => progress.push(text)), { name: 'AbortError' });
  assert.deepEqual(progress, ['答案', '答案[1]']); assert.equal(f.calls.filter(x => x === 'cancel').length, 1);
  assert.equal(f.calls.at(-1), 'remove');
  const before = f.calls.length;
  await assert.rejects(f.client(request, 'cap', abort.signal, () => {}), { name: 'AbortError' });
  assert.equal(f.calls.length, before);
});

test('cross-episode source and malformed order fail and cancel instead of publishing', async () => {
  for (const event of [{ type: 'sources', citationsJSON: JSON.stringify([{ ...citation, episode_id: 8 }]) }, { type: 'delta', text: 'no sources' }]) {
    const f = fixture();
    f.bridge.answer = async input => { f.emit({ ...input, ...event }); return { ...input, resultJSON: JSON.stringify(f.result) }; };
    await assert.rejects(f.client(request, 'cap', new AbortController().signal, () => assert.fail()));
    assert.deepEqual(f.calls, ['history', 'listen', 'cancel', 'remove']);
  }
});

test('wrong request events are ignored and cancellation failure remains visible', async () => {
  const f = fixture(); const original = f.bridge.answer;
  f.bridge.answer = async input => { f.emit({ ...input, requestID: 'other', type: 'delta', text: 'wrong' }); return original(input); };
  const progress: string[] = [];
  await f.client(request, 'cap', new AbortController().signal, text => progress.push(text));
  assert.deepEqual(progress, ['答案', '答案[1]']);
  const abort = new AbortController(); f.bridge.cancel = async () => { throw new Error('storage failed'); };
  f.bridge.answer = async input => { const result = await original(input); abort.abort(); return result; };
  await assert.rejects(f.client(request, 'cap', abort.signal, () => {}), /无法确认停止/);
});
