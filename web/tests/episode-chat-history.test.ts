import assert from 'node:assert/strict';
import test from 'node:test';
// @ts-expect-error Node type-stripping loader.
import { createWebEpisodeChatHistory } from '../app/dashboard/episodes/[id]/episode-chat-history.ts';

test('Web history retains the existing GET/PUT endpoint, revision, and partial message body', async () => {
  const messages = [{ id: 'u1', role: 'user' as const, content: '原问题' }];
  const calls: { url: unknown; init?: RequestInit }[] = [];
  const port = createWebEpisodeChatHistory(async (url, init) => {
    calls.push({ url, init });
    return Response.json({ revision: init?.method === 'PUT' ? 4 : 3, messages });
  });
  const signal = new AbortController().signal;
  assert.deepEqual(await port.read(7, signal), { revision: 3, messages });
  assert.equal(calls[0].url, '/api/episodes/7/chat-history');
  assert.equal(calls[0].init?.signal, signal);
  assert.equal(calls[0].init?.cache, 'no-store');
  assert.equal((await port.save(7, 3, messages)).revision, 4);
  assert.equal(calls[1].init?.method, 'PUT');
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { revision: 3, messages });
});

test('Web clear is a revisioned empty snapshot and never hides a conflict', async () => {
  const port = createWebEpisodeChatHistory(async (_url, init) => {
    assert.deepEqual(JSON.parse(String(init?.body)), { revision: 9, messages: [] });
    return Response.json({ detail: '聊天记录已在其他页面改变' }, { status: 409 });
  });
  await assert.rejects(port.save(7, 9, []), /其他页面/);
});

test('Web load and non-JSON save failures remain failures', async () => {
  const port = createWebEpisodeChatHistory(async () => new Response('unavailable', { status: 503 }));
  await assert.rejects(port.read(7, new AbortController().signal), /加载失败/);
  await assert.rejects(port.save(7, 0, []), /保存失败/);
});
