import assert from 'node:assert/strict';
import test from 'node:test';
import { createSearchClient, readCatalogResolution, readDirectoryPayload, readSearchPayload, type SearchBridge } from '../src/search/search-client.ts';

const local = { query: 'swift', counts: { episodes: 1, podcasts: 1, transcripts: 0 }, transcripts: [],
  episodes: [{ id: 3, podcast_id: 2, title: 'Swift', published_at: null, description: '', duration_seconds: null, podcast_title: 'P',
    podcast_image_url: null, completed: 0, transcript_status: 'missing', match_excerpt: null }],
  podcasts: [{ id: 2, title: 'P', author: null, description: '', image_url: null, episode_count: 1, latest_published_at: null }] };
const directory = { errors: ['hk: partial'], podcasts: [{ collection_id: '77', title: 'Apple P', podcast_id: 2, country: 'cn' }],
  episodes: [{ track_id: '9', collection_id: '77', title: 'Apple E', podcast_title: 'Apple P', source_provider: 'apple', catalog_status: 'directory',
    episode_id: null, podcast_id: 2 }] };
const reply = (value: unknown) => ({ valueJSON: JSON.stringify(value) });

test('device search replies are validated before the shared search surface ranks them', async () => {
  const calls: unknown[] = [];
  const bridge = {
    async searchLocal(input: unknown) { calls.push(['local', input]); return reply(local); },
    async searchDirectory(input: unknown) { calls.push(['directory', input]); return reply(directory); },
    async resolveCatalog(input: unknown) { calls.push(['resolve', input]); return reply({ kind: 'episode', podcast_id: 2, episode_id: 5, episode_count: 21, catalog_status: 'CATALOGED' }); },
  } as SearchBridge;
  const client = createSearchClient(bridge, () => {});
  assert.deepEqual(await client.local('swift'), local);
  assert.deepEqual((await client.directory('swift', true)).errors, ['hk: partial']);
  assert.equal((await client.resolve({ kind: 'episode', collectionId: '77', trackId: '9', country: 'cn' })).episode_id, 5);
  assert.deepEqual(calls, [['local', { query: 'swift', limit: 100 }], ['directory', { query: 'swift', country: 'cn', podcastLimit: 50, episodeLimit: 100, expand: true }],
    ['resolve', { kind: 'episode', collectionID: '77', trackID: '9', country: 'cn', confirmed: true }]]);
  assert.throws(() => readSearchPayload({ ...local, episodes: [{ ...local.episodes[0], transcript_status: 'done' }] }), /格式无效/);
  assert.throws(() => readDirectoryPayload({ ...directory, episodes: [{ ...directory.episodes[0], source_provider: 'web' }] }), /格式无效/);
  assert.throws(() => readDirectoryPayload({ ...directory, podcasts: [{ collection_id: 'x', title: 'A' }] }), /格式无效/);
  const podcastIdentity = { kind: 'podcast' as const, collectionId: '77', trackId: '', country: 'cn' };
  assert.throws(() => readCatalogResolution({ kind: 'podcast', podcast_id: 2, episode_id: 4, catalog_status: 'CATALOGED' }, podcastIdentity), /本地身份/);
  assert.throws(() => readCatalogResolution({ kind: 'episode', podcast_id: 2, episode_id: null, catalog_status: 'CATALOGED' },
    { ...podcastIdentity, kind: 'episode', trackId: '9' }), /本地身份/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(client.local('swift', controller.signal), { name: 'AbortError' });
});
