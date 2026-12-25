import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { createDevicePodcastCatalog } from '../../src/podcasts/use-device-podcast-catalog';
import { PodcastCatalogFooter } from '../../../../web/app/dashboard/podcasts/[id]/podcast-catalog-footer';

const text = zh => zh;
const sparse = new URLSearchParams(location.search).has('sparse');
const test = window.historyTest = { calls: [], count: sparse ? 0 : 20, fail: false, delay: 0 };
const receipts = new Map();
const rows = Array.from({ length: 65 }, (_, i) => ({ id: i + 1, podcastID: 1, title: `Episode ${i + 1}`, podcastTitle: 'Archive',
  positionSeconds: 0, durationSeconds: 100, remoteAudioUrl: `https://example.test/${i}.mp3`, hasLocalAudio: false, audioOrigin: 'rss',
  publishedAt: new Date(1700000000000 - i * 86400000).toISOString(), userState: { inLibrary: false, isRead: false }, hasTranscript: i % 2 === 0 }));
const available = () => sparse ? rows.filter((_, i) => i < test.count || i === 1 || i === 60) : rows.slice(0, test.count);
const useCatalog = createDevicePodcastCatalog({ records: new Map(), refresh: async () => {}, client: {
  podcast: async () => {
    if (test.detailFailure && test.calls.length) { test.detailFailure = false; throw new Error('Detail read failed'); }
    return { id: 1, title: 'Archive', author: test.count ? 'Verified creator' : null,
      image_url: test.count ? 'https://example.test/channel-avatar.jpg' : null };
  },
  episodes: async (_id, offset, limit, oldest) => (oldest ? available().reverse() : available()).slice(offset, offset + limit),
  history: async (_id, _signal, key) => {
    const before = available().length;
    if (key) {
      test.calls.push(key);
      if (receipts.has(key)) return receipts.get(key);
      await new Promise(resolve => setTimeout(resolve, test.delay));
      if (test.fail) throw new Error('Network failed');
      test.count = Math.min(65, test.count + 20);
    }
    const more = test.count < 65 && !(key && test.stopAfterPage);
    const result = { status: more ? 'more' : 'exhausted', has_more: more, added: available().length - before };
    if (key) receipts.set(key, result);
    return result;
  },
} });
function Fixture() {
  const [sort, setSort] = useState('newest');
  const state = useCatalog(1, sort, text, new URLSearchParams(location.search).get('query') || '');
  return <main><header style={{ position: 'fixed', top: 0, background: 'white', zIndex: 2 }}>
    <button onClick={() => setSort(value => value === 'newest' ? 'oldest' : 'newest')}>排序</button><span>{sort}</span>
    <span data-author>{state.podcast?.author}</span><span data-avatar>{state.podcast?.image_url}</span>
  </header>{state.loadingEpisodes ? <p>Loading</p> : state.episodes.map(row => <article data-id={row.id} key={row.id} style={{ height: sparse ? 700 : 100 }}>{row.title}</article>)}
    {!state.loadingEpisodes && !state.loadError && <PodcastCatalogFooter hasMore={state.hasMore} manual={state.manualMore} limited={state.historyLimited} busy={state.loadingMore} error={state.moreError} onMore={state.loadMore} text={text} />}
  </main>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
