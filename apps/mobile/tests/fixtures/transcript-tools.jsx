import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { LanguageProvider } from '../../../../web/components/LanguageProvider';
import { TranscriptReader } from '../../../../web/app/dashboard/episodes/[id]/transcript-reader';
import { PlayerQueueDrawer } from '../../../../web/components/PlayerQueueDrawer';
import '../../src/navigation/web-shell-styles';
import '../../../../web/app/episode-transcript.css';

const sentences = [
  { id: 0, start_seconds: 0, end_seconds: 10, text: '那相比之下，虽然索道票也同样受到监管，', speaker: 'A' },
  { id: 1, start_seconds: 10, end_seconds: 20, text: '不过它通常单独售卖，还可以按照不同的线路和上行下行分别收费，', speaker: 'A' },
  { id: 2, start_seconds: 20, end_seconds: 40, text: 'This is the next spoken sentence, with enough words to verify the English highlight card.', speaker: 'A' },
];
window.transcriptToolsTest = { events: [] };
function Fixture() {
  const [time, setTime] = useState(10.5);
  const [queue, setQueue] = useState(false);
  const event = value => window.transcriptToolsTest.events.push(value);
  return <LanguageProvider><main style={{ padding: '80px 16px', maxWidth: 760, margin: 'auto' }}>
    <button onClick={() => setQueue(true)}>打开测试队列</button>
    <TranscriptReader sentences={sentences} activeTime={time} playing={false} episodeTitle="索道赚钱能力堪比茅台" podcastTitle="本地回归" displayLanguage="zh-Hans"
      seek={seconds => { event({ type: 'seek', seconds }); setTime(seconds); }} createClip={async () => {}}
      onMessage={message => event({ type: 'notice', message })} followPlayback={false} onFollowPlaybackChange={() => {}} onLocateConsumed={() => {}}
      highlightActions={{ canCopyLink: false, copyLink: async () => {}, download: async (card, png) => event({ type: 'png', card, size: png.size, mime: png.type, signature: [...new Uint8Array(await png.arrayBuffer()).slice(0, 8)] }) }} />
    {queue && <PlayerQueueDrawer state="open" current={null} currentTime={0} duration={0} queue={[{ id: 1, title: '测试单集', podcastTitle: '回归', durationSeconds: 40 }]}
      onClose={() => setQueue(false)} onClear={async () => {}} onRefresh={async () => {}} onRemoveEpisode={async () => {}} onReorder={async () => {}} onPlayEpisode={() => {}}
      onSave={async name => event({ type: 'queue', name })} />}
  </main></LanguageProvider>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
