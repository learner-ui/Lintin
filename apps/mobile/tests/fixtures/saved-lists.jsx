import { createRoot } from 'react-dom/client';
import { HashRouter, useLocation, useNavigate } from 'react-router';
import { LanguageProvider } from '../../../../web/components/LanguageProvider';
import { MobileShell } from '../../src/navigation/MobileShell';
import { DeviceLists } from '../../src/lists/DeviceLists';
import { createSavedListsClient } from '../../src/lists/saved-lists-client';
import '../../src/navigation/web-shell-styles';

const f = window.listFixture = { lists: [{ id: 1, name: '保留的列表', description: '原有说明', kind: null, icon: 'book', episodeIDs: [7], podcastIDs: [5] }], calls: [], shares: [] };
const reply = value => ({ valueJSON: JSON.stringify(value) });
const bridge = {
  async all() { f.calls.push('all'); return reply(f.lists); },
  async podcasts({ id }) { f.calls.push('podcasts:' + id); return reply([{ id: 5, title: '成员播客', image_url: '/brand-mark.svg', feed_url: 'https://example.test/feed', following: true, starred: false, episode_count: 2, latest_published_at: null }]); },
  async create(input) { f.calls.push('create'); const item = { ...input, id: Math.max(...f.lists.map(list => list.id), 0) + 1, episodeIDs: [] }; f.lists.push(item); return reply(item); },
  async update(input) { f.calls.push('update'); const item = f.lists.find(item => item.id === input.id); Object.assign(item, input); return reply(item); },
  async delete({ id }) { f.calls.push('delete'); f.lists = f.lists.filter(item => item.id !== id); return reply(id); },
};
const client = createSavedListsClient(bridge, () => {});
const episodes = async () => [{ id: 7, title: '真实成员投影测试', podcastTitle: 'Fixture', artworkUrl: '/brand-mark.svg', positionSeconds: 0, hasLocalAudio: false, remoteAudioUrl: null }];
const share = async id => { f.shares.push(id); };
function Fixture() {
  const location = useLocation(), navigate = useNavigate();
  return <MobileShell pathname={location.pathname} navigate={navigate} back={() => navigate(-1)} openHotkeys={() => {}}>
    <DeviceLists client={client} episodes={episodes} share={share} />
  </MobileShell>;
}
createRoot(document.getElementById('root')).render(<LanguageProvider><HashRouter><Fixture /></HashRouter></LanguageProvider>);
