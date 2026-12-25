import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioImporter, readImportResult } from '../src/imports/audio-import-client.ts';
import { withDownloadAvailability, episodePresentation } from '../src/library/catalog.ts';
import { readLibrarySnapshot } from '../src/library/library-contract.ts';

test('import responses distinguish cancellation, success and malformed data without exposing paths', () => {
  assert.deepEqual(readImportResult({ cancelled: true }), { cancelled: true });
  assert.deepEqual(readImportResult({ cancelled: false, episodeID: 4, path: '/private/source' }), { cancelled: false, episodeID: 4 });
  for (const value of [null, {}, { cancelled: true, episodeID: 1 }, { cancelled: false }, { cancelled: false, episodeID: NaN }]) {
    assert.throws(() => readImportResult(value));
  }
});

test('explicit imports reject concurrent pickers, never auto retry, and unlock after cancellation or failure', async () => {
  let calls = 0;
  let finish!: (value: unknown) => void;
  const pick = createAudioImporter({ pickAudio: async options => {
    assert.equal(options.confirmed, true); calls++;
    return new Promise(resolve => { finish = resolve; });
  } }, () => {});
  assert.equal(calls, 0);
  const first = pick(); await assert.rejects(pick(), /正在导入/);
  finish({ cancelled: true }); assert.deepEqual(await first, { cancelled: true });
  const second = pick(); finish({ wrong: true }); await assert.rejects(second);
  const third = pick(); finish({ cancelled: false, episodeID: 2 }); assert.deepEqual(await third, { cancelled: false, episodeID: 2 });
  assert.equal(calls, 3);
  await assert.rejects(createAudioImporter({ pickAudio: async () => { throw Error('should not call'); } }, () => { throw Error('iOS required'); })(), /iOS required/);
});

test('empty or deleted download snapshots cannot invalidate imported source availability', () => {
  const row = { id: 1, title: 'Imported', podcastTitle: 'Local', positionSeconds: 0,
    hasLocalAudio: true, audioOrigin: 'imported', remoteAudioUrl: null };
  const [imported] = readLibrarySnapshot({ episodes: [row] });
  assert.equal(imported.audioOrigin, 'imported');
  for (const state of [undefined, 'STREAM_ONLY', 'FAILED']) {
    assert.equal(episodePresentation(withDownloadAvailability(imported, true, state)).canPlay, true);
  }
  assert.equal(episodePresentation(withDownloadAvailability({ ...imported, hasLocalAudio: false }, true, 'DOWNLOADED')).canPlay, false);
  const rss = { ...imported, audioOrigin: 'rss' as const };
  assert.equal(withDownloadAvailability(rss, true, 'STREAM_ONLY').hasLocalAudio, false);
  assert.equal(withDownloadAvailability(rss, true, 'DOWNLOADED').hasLocalAudio, true);
  assert.throws(() => readLibrarySnapshot({ episodes: [{ ...row, audioOrigin: 'other' }] }));
  assert.throws(() => readLibrarySnapshot({ episodes: [{ ...row, remoteAudioUrl: 'https://wrong.invalid/source' }] }));
});
