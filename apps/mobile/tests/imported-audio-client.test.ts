import assert from 'node:assert/strict';
import test from 'node:test';
import { createImportedAudioClient, readImportedAudioState } from '../src/episodes/imported-audio-client.ts';

test('management projection validates identity and real bytes without exposing native paths', () => {
  const source = { schemaVersion: 1, episodeID: 7, status: 'available', bytes: 9, path: '/private/source' };
  assert.deepEqual(readImportedAudioState(source, 7), { schemaVersion: 1, episodeID: 7, status: 'available', bytes: 9 });
  for (const status of ['missing', 'removalPending', 'removed']) {
    assert.deepEqual(readImportedAudioState({ schemaVersion: 1, episodeID: 7, status }, 7), { schemaVersion: 1, episodeID: 7, status, bytes: null });
    assert.throws(() => readImportedAudioState({ ...source, status }, 7));
  }
  for (const value of [null, {}, { ...source, schemaVersion: 2 }, { ...source, episodeID: 8 },
    { ...source, status: 'complete' }, { ...source, bytes: 0 }, { ...source, bytes: 1.5 }, { ...source, bytes: NaN }]) {
    assert.throws(() => readImportedAudioState(value, 7));
  }
});

test('deletion needs explicit confirmation, deduplicates pending work and validates acknowledgement', async () => {
  let calls = 0; let finish!: (value: unknown) => void;
  const client = createImportedAudioClient({ importedAudioState: async () => null, removeImportedAudio: async options => {
    assert.deepEqual(options, { episodeID: 7, confirmedUniqueSourceRemoval: true });
    calls++; return new Promise(resolve => { finish = resolve; });
  } }, () => {});
  const signal = new AbortController().signal;
  await assert.rejects(client.remove(7, false, signal));
  await assert.rejects(client.remove(-1, true, signal));
  assert.equal(calls, 0);
  const first = client.remove(7, true, signal);
  await assert.rejects(client.remove(7, true, signal), /正在进行/);
  finish({ schemaVersion: 1, episodeID: 8, removed: true }); await assert.rejects(first, /未确认/);
  const second = client.remove(7, true, signal);
  finish({ schemaVersion: 1, episodeID: 7, removed: true }); await second;
  assert.equal(calls, 2);
});

test('late reads and deletion replies cannot update a disposed page or repeat native work', async () => {
  let finish!: (value: unknown) => void; let calls = 0;
  const reply = async () => { calls++; return new Promise(resolve => { finish = resolve; }); };
  const client = createImportedAudioClient({ importedAudioState: reply, removeImportedAudio: reply }, () => {});
  for (const method of ['read', 'remove'] as const) {
    const abort = new AbortController();
    const pending = method === 'read' ? client.read(7, abort.signal) : client.remove(7, true, abort.signal);
    abort.abort(); finish({ schemaVersion: 1, episodeID: 7, status: 'removed', removed: true });
    await assert.rejects(pending, { name: 'AbortError' });
  }
  assert.equal(calls, 2);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(client.remove(7, true, abort.signal), { name: 'AbortError' });
  assert.equal(calls, 2);
});
