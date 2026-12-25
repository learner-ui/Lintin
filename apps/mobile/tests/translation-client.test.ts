import assert from 'node:assert/strict';
import test from 'node:test';
import { createTranslationClient, type TranslationBridge } from '../src/knowledge/translation-client.ts';

const output = { language_code: 'en', language_label: 'English', summary: 'S', takeaways: [], outline: [], keywords: [], highlights: [], qa: [],
  transcript: [{ sentence_id: '0', text: 'First' }], mindmap: { name: 'Root', children: [] } };
const run = (code: string, status = 'MISSING', extra = {}) => ({ language_code: code, language_label: code, short_code: code, status, ...extra });
const reply = (value: unknown) => ({ valueJSON: JSON.stringify(value) });

function fixture(list: unknown, translated: unknown) {
  const calls: unknown[] = [];
  const bridge: TranslationBridge = {
    async translations(input) { calls.push(['list', input]); return typeof list === 'string' ? { valueJSON: list } : reply(list); },
    async translate(input) { calls.push(['translate', input]); return reply(translated); },
  };
  return { calls, client: createTranslationClient(bridge, () => {}) };
}

test('translation list and run replies follow the Web contract and a request is one confirmed call', async () => {
  const { client, calls } = fixture([run('en', 'SUCCEEDED', { output }), run('ja', 'FAILED', { error_message: '失败' })],
    run('en', 'SUCCEEDED', { output }));
  const items = await client.list(3);
  assert.deepEqual(items.map(item => item.status), ['SUCCEEDED', 'FAILED']);
  const result = await client.translate(3, 'en', 'cap', new AbortController().signal);
  assert.equal(result.output?.summary, 'S');
  const [, request] = calls[1] as [string, { requestID: string; confirmed: boolean; capabilityID: string; languageCode: string }];
  assert.equal(request.confirmed, true); assert.equal(request.capabilityID, 'cap'); assert.equal(request.languageCode, 'en');
  assert.match(request.requestID, /^[0-9a-f-]{36}$/i);
});

test('unknown or duplicated languages, malformed output and a mismatched run are refused', async () => {
  await assert.rejects(fixture([run('fr')], null).client.list(1), /翻译结果无效/);
  await assert.rejects(fixture([run('en'), run('en')], null).client.list(1), /翻译结果无效/);
  await assert.rejects(fixture('{', null).client.list(1), /翻译结果无效/);
  await assert.rejects(fixture([run('en', 'SUCCEEDED', { output: { summary: 1 } })], null).client.list(1));
  await assert.rejects(fixture([], run('ja')).client.translate(1, 'en', 'cap', new AbortController().signal), /不一致/);
});

test('unsupported requests and aborted callers never reach the device', async () => {
  const { client, calls } = fixture([], run('en'));
  await assert.rejects(client.translate(1, 'fr', 'cap', new AbortController().signal), /不支持/);
  await assert.rejects(client.translate(1, 'en', '', new AbortController().signal), /不支持/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(client.translate(1, 'en', 'cap', controller.signal), { name: 'AbortError' });
  await assert.rejects(client.list(1, controller.signal), { name: 'AbortError' });
  assert.equal(calls.length, 0);
});

test('audited failed or pending native replies never resolve as a completed translation', async () => {
  for (const status of ['FAILED', 'RUNNING', 'MISSING']) {
    const { client, calls } = fixture([], run('en', status, { error_message: status === 'FAILED' ? '模型请求失败' : null }));
    await assert.rejects(client.translate(1, 'en', 'current-capability', new AbortController().signal),
      status === 'FAILED' ? /模型请求失败/ : status === 'RUNNING' ? /仍在处理中/ : /未完成/);
    assert.equal(calls.length, 1, 'the client never retries a submitted provider request');
  }
});

test('legacy partial output stays readable but cannot masquerade as a newly completed run', async () => {
  const partial = run('en', 'SUCCEEDED', { output, needs_retry: true });
  const { client, calls } = fixture([partial], partial);
  assert.equal((await client.list(1))[0].output?.summary, 'S');
  assert.equal(calls.length, 1, 'reading never translates automatically');
  await assert.rejects(client.translate(1, 'en', 'cap', new AbortController().signal), /未完成/);
  assert.equal(calls.length, 2);
});
