import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '../../../../web/components/LanguageProvider';
import { PlayerQueueDrawer } from '../../../../web/components/PlayerQueueDrawer';
import '../../src/navigation/web-shell-styles';

const initial = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, title: `Queue episode ${i + 1}`, podcastTitle: 'Synthetic queue fixture', durationSeconds: 900 }));
const test = window.longQueue = { writes: [], fail: false };
const Link = ({ href, ...props }) => <a href={href} {...props} />;
function Fixture() {
  const [queue, setQueue] = useState(initial);
  return <PlayerQueueDrawer Link={Link} state="open" current={initial[0]} currentTime={2} duration={900} queue={queue}
    onClose={() => {}} onClear={async () => {}} onPlayEpisode={() => {}} onRemoveEpisode={async () => {}}
    onRefresh={async () => {}} onSave={async () => {}}
    onReorder={async episodes => {
      test.writes.push(episodes.map(e => e.id));
      if (test.fail) throw Error('Fixture failure');
      setQueue([initial[0], ...episodes]);
    }} />;
}
createRoot(document.getElementById('root')).render(<LanguageProvider><Fixture /></LanguageProvider>);
