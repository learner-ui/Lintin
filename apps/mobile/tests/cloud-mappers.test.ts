import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearCloudEpisodeMapperCaches,
  EpisodeRevisionTracker,
  isCloudUploadStreamable,
  mapCloudClip,
  mapCloudClipDetail,
  mapCloudEpisodeUserState,
  mapCloudEpisodesSnapshot,
  mapCloudLibraryPodcasts,
  mapCloudPodcastDetail,
  mapCloudSavedList,
  mapCloudSavedListPodcast,
  needsSavedListHydration,
  normalizeEpochSeconds,
  normalizeIsoTimestamp,
  readEpisodeAccess,
  recordCloudEpisodeStreamability,
  sanitizeWebpageUrl,
} from '../src/cloud/cloud-library-mappers.ts';

test('timestamps, epoch seconds and webpage URLs normalize to strict native contracts', () => {
  assert.equal(normalizeIsoTimestamp('2026-09-26 08:30:00'), '2026-09-26T08:30:00.000Z');
  assert.equal(normalizeIsoTimestamp('2026-09-26T08:30:00+08:00'), '2026-09-26T00:30:00.000Z');
  assert.equal(normalizeIsoTimestamp('not-a-date'), null);
  assert.equal(normalizeEpochSeconds('2026-09-26T00:00:00.000Z'), 1790380800);
  assert.equal(normalizeEpochSeconds(1790380800000), 1790380800);
  assert.equal(normalizeEpochSeconds(-1), null);
  assert.equal(sanitizeWebpageUrl('https://example.com/ep/1'), 'https://example.com/ep/1');
  assert.equal(sanitizeWebpageUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeWebpageUrl('https://user:pass@example.com/ep'), null);
});

test('episodes snapshot maps FastAPI rows, preserves imported audio isolation, and tracks monotonic revisions', () => {
  const tracker = new EpisodeRevisionTracker();
  const rows = mapCloudEpisodesSnapshot([
    {
      id: 10,
      podcast_id: 4,
      title: 'Cloud Episode',
      podcast_title: 'Cloud Show',
      episode_image_url: 'https://cdn.example/ep.jpg',
      podcast_image_url: 'https://cdn.example/pod.jpg',
      published_at: '2026-09-26 12:00:00',
      duration_seconds: 1200,
      description: 'Summary text',
      episode_url: 'https://example.com/ep/10',
      play_position_seconds: 42.5,
      last_played_at: '2026-09-27T01:00:00+00:00',
      import_source_type: 'local_upload',
      workspace_ready: 1,
      transcript_status: 'succeeded',
      media: { kind: 'audio', source_url: '/api/episodes/10/audio' },
      starred: 1,
      completed: 1,
      is_read: 1,
      in_library: 1,
      in_inbox: 1, // FastAPI completed rows may still carry historical in_inbox; native contract requires !inInbox when completed.
    },
    {
      id: 11,
      podcast_id: 5,
      title: 'YouTube Episode',
      podcast_title: 'Video Show',
      published_at: null,
      duration_seconds: null,
      play_position_seconds: 0,
      import_source_type: 'youtube',
      transcript_status: 'missing',
      media: { kind: 'youtube', source_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', youtube_video_id: 'dQw4w9WgXcQ' },
    },
  ], tracker);

  assert.equal(rows.length, 2);
  assert.equal(rows[0].audioOrigin, 'imported');
  assert.equal(rows[0].remoteAudioUrl, null);
  assert.equal(rows[0].hasLocalAudio, false);
  assert.equal(rows[0].publishedAt, '2026-09-26T12:00:00.000Z');
  assert.equal(rows[0].lastPlayedAt, 1790470800);
  assert.equal(rows[0].workspaceReady, true);
  assert.equal(rows[0].hasTranscript, true);
  assert.deepEqual(rows[0].userState, {
    episodeID: 10,
    starred: true,
    completed: true,
    isRead: true,
    inLibrary: true,
    inInbox: false,
    revision: 0,
  });

  const nextState = mapCloudEpisodeUserState(10, { starred: 0, completed: 1, is_read: 1, in_library: 1, in_inbox: 0 }, {
    revision: tracker.bump(10, rows[0].userState?.revision),
  });
  assert.equal(nextState.revision, 1);
  assert.equal(nextState.starred, false);

  assert.equal(rows[1].audioOrigin, 'rss');
  assert.equal(rows[1].remoteAudioUrl, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(rows[1].hasTranscript, false);
});

test('episode access reads locked state, unlock cost and preview', () => {
  assert.deepEqual(readEpisodeAccess({
    access: { locked: true, unlock_cost: 10 },
    insights: { summary: 'Preview snippet' },
  }), { locked: true, unlock_cost: 10, preview: 'Preview snippet' });
  assert.deepEqual(readEpisodeAccess({ access: { locked: false, unlock_cost: 10 } }), {
    locked: false,
    unlock_cost: 10,
    preview: null,
  });
});

test('podcasts, saved lists and clips map cleanly through native validators', () => {
  const podcastRow = {
    id: 5,
    title: 'Podcast Five',
    image_url: 'https://cdn.example/p.jpg',
    feed_url: 'https://example.com/feed.xml',
    following: 1,
    starred: 0,
    episodes: 12,
    library_episodes: 3,
    notifications_enabled: 1,
    latest_published_at: '2026-09-01T00:00:00+00:00',
    resolved_at: '2026-09-02 01:02:03',
  };
  assert.equal(mapCloudSavedListPodcast(podcastRow).episode_count, 12);
  const detail = mapCloudPodcastDetail(podcastRow, 5);
  assert.equal(detail.in_library, true);
  assert.equal(detail.library_episodes, 3);
  assert.equal(detail.notifications_enabled, true);
  const listPodcasts = mapCloudLibraryPodcasts([podcastRow]);
  assert.equal(listPodcasts.length, 1);
  assert.equal(listPodcasts[0].resolved_at, '2026-09-02T01:02:03.000Z');

  assert.equal(needsSavedListHydration({ episode_count: 10, episodes: [{ id: 1 }] }), true);
  assert.equal(needsSavedListHydration({ episode_count: 1, podcast_count: 0, clip_count: 0, episodes: [{ id: 1 }] }), false);
  const savedList = mapCloudSavedList({
    id: 7,
    name: 'Queue Mix',
    kind: 'episodes',
    description: null,
    icon: '',
    episodes: [{ id: 1 }, { id: 2 }, { id: 1 }],
  });
  assert.deepEqual(savedList, {
    id: 7,
    name: 'Queue Mix',
    kind: 'episodes',
    description: null,
    icon: 'list-music',
    episodeIDs: [1, 2],
    podcastIDs: [],
    clipIDs: [],
  });

  const clipID = 'a'.repeat(32);
  const rawClip = {
    id: clipID,
    episode_id: 9,
    podcast_id: 3,
    start_seconds: 10.5,
    end_seconds: 25,
    title: 'Highlight',
    status: 'SUCCEEDED',
    created_at: '2026-09-28 00:00:00',
    episode_title: 'Ep 9',
    podcast_title: 'Pod 3',
    excerpt: 'Key quote',
  };
  const clip = mapCloudClip(rawClip);
  assert.equal(clip.duration_seconds, 14.5);
  const clipDetail = mapCloudClipDetail({
    ...rawClip,
    source_layer: 'corrected',
    sentences: [{ id: 's1', text: 'Key quote', speaker: 'Host', start_seconds: 11, end_seconds: 14 }],
    summary_status: 'SUCCEEDED',
    summary: { title: 'Clip Title', points: ['Point 1'] },
  }, clipID);
  assert.equal(clipDetail.summary?.title, 'Clip Title');
  assert.equal(clipDetail.sentences.length, 1);

  const [uploadRow, purgedUploadRow] = mapCloudEpisodesSnapshot([
    { id: 501, podcast_id: 2, title: 'Upload 1', podcast_title: 'Uploads', import_source_type: 'local_upload', audio_status: 'succeeded' },
    { id: 502, podcast_id: 2, title: 'Upload 2', podcast_title: 'Uploads', import_source_type: 'local_upload', audio_status: 'purged' },
  ]);
  assert.equal(isCloudUploadStreamable(uploadRow), true);
  assert.equal(isCloudUploadStreamable(purgedUploadRow), false);
  recordCloudEpisodeStreamability(uploadRow.id, false);
  assert.equal(isCloudUploadStreamable(uploadRow), false);
  recordCloudEpisodeStreamability(uploadRow.id, true);
  assert.equal(isCloudUploadStreamable(uploadRow), true);
});

test('episode mapper maps rich description_html onto CatalogEpisode.descriptionHtml and preserves it across list snapshots until scope reset', () => {
  clearCloudEpisodeMapperCaches();
  const richHtml = '<p>疯投圈首期韩国游学考察归来。</p><ul><li>文化影响力为什么是一门好生意？</li><li>中国企业可以借用什么能力？</li></ul><h2>疯投圈韩国考察</h2>';
  const strippedDescription = '疯投圈首期韩国游学考察归来。 * 文化影响力为什么是一门好生意？ * 中国企业可以借用什么能力？ 疯投圈韩国考察';

  const [detailMapped] = mapCloudEpisodesSnapshot([
    {
      id: 12209,
      podcast_id: 136,
      title: '152 ✪ 韩国考察回顾：文化乘数赋能消费品牌',
      podcast_title: '疯投圈',
      description: strippedDescription,
      description_html: richHtml,
    },
  ]);
  assert.equal(detailMapped.description, strippedDescription);
  assert.equal(detailMapped.descriptionHtml, richHtml);

  // Subsequent list-row snapshot omits description_html -> preserves known rich descriptionHtml!
  const [listRowMapped] = mapCloudEpisodesSnapshot([
    {
      id: 12209,
      podcast_id: 136,
      title: '152 ✪ 韩国考察回顾：文化乘数赋能消费品牌',
      podcast_title: '疯投圈',
      description: strippedDescription,
    },
  ]);
  assert.equal(listRowMapped.descriptionHtml, richHtml);

  // Account sign-out / scope clear wipes remembered shownotes HTML cleanly.
  clearCloudEpisodeMapperCaches();
  const [afterClear] = mapCloudEpisodesSnapshot([
    {
      id: 12209,
      podcast_id: 136,
      title: '152 ✪ 韩国考察回顾：文化乘数赋能消费品牌',
      podcast_title: '疯投圈',
      description: strippedDescription,
    },
  ]);
  assert.equal(afterClear.descriptionHtml, null);
});
