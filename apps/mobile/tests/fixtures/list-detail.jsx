import { createRoot } from 'react-dom/client';
import { HashRouter, useLocation, useNavigate } from 'react-router';
import { LanguageProvider } from '../../../../web/components/LanguageProvider';
import { MobileShell } from '../../src/navigation/MobileShell';
import { CollectionDetailSurface } from '../../../../web/app/dashboard/lists/[id]/collection-detail-surface';
import { LibraryEpisodeRowSurface } from '../../../../web/app/dashboard/episodes/library-episode-row-surface';
import { ShellLink } from '../../../../web/components/ShellPlatform';
import { useRef } from 'react';
import '../../src/navigation/web-shell-styles';
import '../../src/lists/list-detail-styles';

const episode = { id: 7, title: '测试单集', podcast_title: '测试播客', published_at: null, duration_seconds: 120, description: '来源保持不变', workspace_ready: false };
const f = window.detailFixture = { calls: [], collection: { id: 1, name: '测试列表', kind: 'episodes', episode_count: 0, podcast_count: 0, episodes: [], podcasts: [] } };
const copy = () => structuredClone(f.collection);
const port = {
  async read() { f.calls.push('read'); return copy(); },
  async episodes() { f.calls.push('episodes'); return [episode]; },
  async add(id) { f.calls.push('add:' + id); f.collection.episodes = [episode]; f.collection.episode_count = 1; return copy(); },
  async queue(items) { f.calls.push('queue:' + items.map(item => item.id)); },
  async save(draft) { f.calls.push('save'); Object.assign(f.collection, draft); return copy(); },
  async remove() { f.calls.push('delete'); },
  review() {},
};
function Row({ episode }) {
  const ref = useRef(null);
  return <LibraryEpisodeRowSurface episode={episode} read={false} queued={false} menuOpen={false} triggerRef={ref} onToggleMenu={() => {}} Link={ShellLink} />;
}
const surfaces = { episode: episode => <Row key={episode.id} episode={episode} />, podcast: () => null, clips: () => null, share: () => null };
function Fixture() {
  const location = useLocation(), navigate = useNavigate();
  return <MobileShell pathname={location.pathname} navigate={navigate} back={() => navigate(-1)} openHotkeys={() => {}}>
    <CollectionDetailSurface port={port} surfaces={surfaces} />
  </MobileShell>;
}
createRoot(document.getElementById('root')).render(<LanguageProvider><HashRouter><Fixture /></HashRouter></LanguageProvider>);
