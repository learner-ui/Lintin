import assert from 'node:assert/strict';
import test from 'node:test';
import { createEpisodeChatHistoryClient, type EpisodeChatHistoryBridge, type NativeChatSnapshot } from '../src/chat/episode-chat-history-client.ts';
import type { ChatMessage } from '../../../web/app/dashboard/episodes/[id]/episode-chat-history.ts';

const question: ChatMessage = { id: 'u1', role: 'user', content: '本期讨论什么？' };
const answer: ChatMessage = { id: 'a1', role: 'assistant', content: '回答[1]', incomplete: true,
  result: { question: question.content, answer: '回答[1]', mode: 'streaming', citations: [
    { episode_id: 7, episode_title: '本期', podcast_title: '节目', start_seconds: 12.5, text: '依据', source_layer: 'corrected' },
  ] } };

function fixture() {
  let value: NativeChatSnapshot = { episodeID: 7, revision: 0, messagesJSON: '[]' };
  let reads = 0; let writes = 0;
  const bridge: EpisodeChatHistoryBridge = {
    async history() { reads++; return value; },
    async saveHistory(input) {
      writes++;
      if (input.revision !== value.revision) throw new Error('CHAT_STALE_REVISION');
      value = { ...input, revision: input.revision + 1 }; return value;
    },
  };
  return { bridge, client: createEpisodeChatHistoryClient(bridge, () => undefined),
    counts: () => ({ reads, writes }), change: (next: NativeChatSnapshot) => { value = next; } };
}

test('native reads do not save and history retains incomplete answers, citations, and clear revisions', async () => {
  const f = fixture(); const signal = new AbortController().signal;
  assert.deepEqual(await f.client.read(7, signal), { revision: 0, messages: [] });
  assert.deepEqual(f.counts(), { reads: 1, writes: 0 });
  await f.client.save(7, 0, [question, answer]);
  assert.deepEqual(await f.client.read(7, signal), { revision: 1, messages: [question, answer] });
  await f.client.save(7, 1, []);
  await assert.rejects(f.client.save(7, 1, [answer]), /STALE_REVISION/);
  assert.deepEqual(await f.client.read(7, signal), { revision: 2, messages: [] });
});

test('cancellation rejects both pre-aborted reads and delayed bridge responses', async () => {
  const f = fixture(); const abort = new AbortController(); abort.abort();
  await assert.rejects(f.client.read(7, abort.signal), { name: 'AbortError' });
  assert.equal(f.counts().reads, 0);
  let release!: (value: NativeChatSnapshot) => void;
  f.bridge.history = () => new Promise(resolve => { release = resolve; });
  const controller = new AbortController(); const pending = f.client.read(7, controller.signal);
  controller.abort(); release({ episodeID: 7, revision: 1, messagesJSON: '[]' });
  await assert.rejects(pending, { name: 'AbortError' });
});

test('wrong episode or malformed assistant content cannot be read or saved', async () => {
  const f = fixture(); const signal = new AbortController().signal;
  f.change({ episodeID: 8, revision: 0, messagesJSON: '[]' });
  await assert.rejects(f.client.read(7, signal), /不一致/);
  const invalid = { ...answer, result: { ...answer.result, citations: [{ ...answer.result.citations[0], episode_id: 8 }] } };
  await assert.rejects(f.client.save(7, 0, [invalid]), /当前单集/);
  await assert.rejects(f.client.save(7, 0, [{ ...answer, content: '改写' }]), /当前单集/);
  assert.equal(f.counts().writes, 0);
});

test('unavailable Native runtime and failed storage remain errors', async () => {
  const f = fixture();
  const client = createEpisodeChatHistoryClient(f.bridge, () => { throw new Error('device required'); });
  await assert.rejects(client.save(7, 0, [question]), /device required/);
  assert.equal(f.counts().writes, 0);
  f.bridge.saveHistory = async () => { throw new Error('storage failed'); };
  await assert.rejects(f.client.save(7, 0, [question]), /storage failed/);
});
