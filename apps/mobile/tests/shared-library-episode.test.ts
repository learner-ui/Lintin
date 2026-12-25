import assert from 'node:assert/strict';
import test from 'node:test';
import { readLibrarySnapshot } from '../src/library/library-contract.ts';
import { sharedLibraryEpisode } from '../src/library/shared-library-episode.ts';

test('the shared Web row receives real device metadata and no invented processing or user state', () => {
  const [source] = readLibrarySnapshot({ episodes: [{ id: 4, podcastID: 2, title: '单集', podcastTitle: '播客',
    positionSeconds: 18, hasLocalAudio: true, audioOrigin: 'imported', publishedAt: '2026-09-26T00:00:00.000Z',
    description: '原文', lastPlayedAt: 100 }] });
  const row = sharedLibraryEpisode(source);
  assert.equal(row.podcast_id, 2); assert.equal(row.id, 4);
  assert.equal(row.published_at, source.publishedAt); assert.equal(row.description, '原文');
  assert.equal(row.last_played_at, '1970-01-01T00:01:40.000Z'); assert.equal(row.play_position_seconds, 18);
  assert.equal(row.import_source_type, 'local_upload'); assert.equal(row.media?.source_url, null);
  for (const field of ['workspace_ready', 'starred', 'is_read', 'completed', 'transcript_status']) assert.equal(field in row, false);
});

test('an old bridge must not fabricate a podcast identifier to render a linked row', () => {
  const [source] = readLibrarySnapshot({ episodes: [{ id: 1, title: '集', podcastTitle: '播客', positionSeconds: 0, hasLocalAudio: false }] });
  assert.throws(() => sharedLibraryEpisode(source), /播客标识/);
});

test('native readiness passes through as the Web workspace and source-transcript states', () => {
  const [ready, pending] = readLibrarySnapshot({ episodes: [
    { id: 1, podcastID: 2, title: '一', podcastTitle: '播客', positionSeconds: 0, hasLocalAudio: false, workspaceReady: true, hasTranscript: true },
    { id: 2, podcastID: 2, title: '二', podcastTitle: '播客', positionSeconds: 0, hasLocalAudio: false, workspaceReady: false, hasTranscript: false },
  ] });
  assert.equal(sharedLibraryEpisode(ready).workspace_ready, true);
  assert.equal(sharedLibraryEpisode(ready).transcript_status, 'succeeded');
  assert.equal(sharedLibraryEpisode(pending).workspace_ready, false);
  assert.equal(sharedLibraryEpisode(pending).transcript_status, 'missing');
  assert.throws(() => readLibrarySnapshot({ episodes: [{ id: 3, podcastID: 2, title: '三', podcastTitle: '播客',
    positionSeconds: 0, hasLocalAudio: false, workspaceReady: 'yes' }] }), /无效/);
});
