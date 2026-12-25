import { createRoot } from 'react-dom/client';
import { LanguageProvider, useLanguage } from '../../../../web/components/LanguageProvider';
import { EpisodeAddToListDialog } from '../../../../web/app/dashboard/episodes/[id]/episode-add-to-list-dialog';
import { useEpisodeListPicker } from '../../src/lists/use-episode-list-picker';
import { createSavedListsClient } from '../../src/lists/saved-lists-client';
import '../../src/navigation/web-shell-styles';
const f = window.episodeListFixture = { changes: 0, calls: [], lists: [
  { id: 1, name: '原列表', kind: null, description: null, icon: 'book', episodeIDs: [7], podcastIDs: [] },
  { id: 2, name: '移动目标', kind: 'episodes', description: null, icon: 'book', episodeIDs: [], podcastIDs: [] },
] };
const reply = value => ({ valueJSON: JSON.stringify(value) });
const client = createSavedListsClient({
  async all() { return reply(f.lists); },
  async moveEpisode({ episodeID, listID }) { f.calls.push(['move', episodeID, listID]); f.lists.forEach(list => { list.episodeIDs = list.id === listID ? [episodeID] : []; }); return reply(f.lists.find(list => list.id === listID)); },
  async removeEpisode({ episodeID, listID }) { f.calls.push(['remove', episodeID, listID]); const list = f.lists.find(list => list.id === listID); list.episodeIDs = []; return reply(list); },
  async create(draft) { const list = { ...draft, id: 3, episodeIDs: [], podcastIDs: [] }; f.lists.push(list); return reply(list); },
}, () => {});
function Fixture() {
  const picker = useEpisodeListPicker(7, () => { f.changes++; }, client), { text } = useLanguage();
  return <><button onClick={() => void picker.refresh()}>打开列表归属</button>
    <EpisodeAddToListDialog open={picker.open} episode={{ title: '列表单集', imageUrl: '/brand-mark.svg' }} lists={picker.lists}
      currentListName={picker.currentListName} busy={picker.busy} text={text} onClose={picker.close} onRefresh={picker.refresh} onAssign={picker.assign} onCreate={picker.create} /></>;
}
createRoot(document.getElementById('root')).render(<LanguageProvider><Fixture /></LanguageProvider>);
