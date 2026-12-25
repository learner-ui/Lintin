import { createRoot } from 'react-dom/client';
import { HashRouter, useLocation, useNavigate } from 'react-router';
import { MobileShell } from '../../src/navigation/MobileShell';
import { LanguageProvider } from '../../../../web/components/LanguageProvider';
import { CollectionDetailSurface } from '../../../../web/app/dashboard/lists/[id]/collection-detail-surface';
import { LibraryPodcastRowSurface } from '../../../../web/app/dashboard/podcasts/library-podcast-row-surface';
import { createSavedListsClient } from '../../src/lists/saved-lists-client';
import { createListDetailPort } from '../../src/lists/list-detail-port';
import { createListPodcastPort } from '../../src/lists/list-podcast-port';
import '../../src/navigation/web-shell-styles';
import '../../src/lists/list-detail-styles';

const f = window.podcastFixture = { calls: [], lists: [
  { id: 1, name: '播客列表', kind: 'podcasts', icon: 'book', description: null, episodeIDs: [], podcastIDs: [5] },
  { id: 2, name: '移动目标', kind: 'podcasts', icon: 'book', description: null, episodeIDs: [], podcastIDs: [] },
], podcast: { id: 5, title: '播客成员测试', image_url: '/brand-mark.svg', feed_url: 'https://example.test/feed', following: true, starred: false, episode_count: 2, latest_published_at: '2026-09-27T00:00:00Z' } };
const reply = value => ({ valueJSON: JSON.stringify(value) });
const client = createSavedListsClient({
  async all() { return reply(f.lists); },
  async read({ id }) { return reply(f.lists.find(item => item.id === id)); },
  async podcasts({ id }) { return reply(f.lists.find(item => item.id === id).podcastIDs.length ? [f.podcast] : []); },
  async podcastState({ id, confirmed, ...update }) { f.calls.push(['state', id, confirmed, update]); Object.assign(f.podcast, update); return reply(id); },
  async movePodcast({ podcastID, listID }) { f.calls.push(['move', podcastID, listID]); f.lists.forEach(item => { item.podcastIDs = item.id === listID ? [podcastID] : []; }); return reply(f.lists.find(item => item.id === listID)); },
  async removePodcast({ podcastID, listID }) { f.calls.push(['remove', podcastID, listID]); const list = f.lists.find(item => item.id === listID); list.podcastIDs = []; return reply(list); },
  async create(draft) { const list = { ...draft, id: 3, episodeIDs: [], podcastIDs: [] }; f.lists.push(list); return reply(list); },
}, () => {});
const { port } = createListDetailPort(1, { lists: client, episode: async () => { throw Error('No episodes'); }, episodes: async () => [], enqueue: async () => {}, deleted() {} });
const podcastPort = createListPodcastPort(client, async (id, listID) => { f.calls.push(['share', id, listID]); });
const surfaces = { episode: () => null, clips: () => null, share: () => null,
  podcast: (podcast, _collection, changed) => <LibraryPodcastRowSurface key={podcast.id} podcast={podcast} onPodcastChange={changed} port={podcastPort} /> };
function Fixture() {
  const location = useLocation(), navigate = useNavigate();
  return <MobileShell pathname={location.pathname} navigate={navigate} back={() => navigate(-1)} openHotkeys={() => {}}>
    <CollectionDetailSurface port={port} surfaces={surfaces} requestedKind="podcasts" />
  </MobileShell>;
}
createRoot(document.getElementById('root')).render(<LanguageProvider><HashRouter><Fixture /></HashRouter></LanguageProvider>);
