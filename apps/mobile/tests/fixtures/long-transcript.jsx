import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { LanguageProvider } from '../../../../web/components/LanguageProvider';
import { TranscriptReader } from '../../../../web/app/dashboard/episodes/[id]/transcript-reader';
import '../../src/navigation/web-shell-styles';
import '../../../../web/app/episode-transcript.css';

const params = new URLSearchParams(location.search);
const units = Array.from({ length: 30 }, (_, i) => `这是原文第${i + 1}句，讲述播客中的一段完整内容。手机阅读时应保持适当的段落长度，并且保留原始时间与说话人。`);
const long = { id: 7, text: units.join(''), start_seconds: 10, end_seconds: 190, speaker: 'A', kind: 'sentence', source: 'transcript_corrected' };
const sentences = params.get('shape') === 'sentences'
  ? units.map((text, i) => ({ ...long, id: 7 + i, text, start_seconds: 10 + i * 6, end_seconds: 16 + i * 6 })) : [long];
const translated = Array.from({ length: 28 }, (_, i) => `Translated sentence ${i + 1} retains the complete spoken content, speaker identity and original playback timing. `).join('');
window.longTranscriptTest = { original: long.text, translated, events: [] };
function Fixture() {
  const [mode, setMode] = useState('hidden');
  const [following, setFollowing] = useState(false);
  return <LanguageProvider><main style={{ maxWidth: 760, margin: '0 auto', padding: 16 }}>
    <div style={{ marginBottom: 24 }}><button onClick={() => setMode(mode === 'hidden' ? 'bilingual' : mode === 'bilingual' ? 'translation_only' : 'hidden')} data-testid="language-mode">{mode}</button></div>
    <TranscriptReader sentences={sentences} activeTime={0} playing={false} displayLanguage="zh-Hans"
      episodeTitle="长逐字稿显示回归" podcastTitle="本地合成素材" translationMode={mode}
      translations={new Map([[String(long.id), translated]])} seek={time => window.longTranscriptTest.events.push({ type: 'seek', time })}
      createClip={async sentence => window.longTranscriptTest.events.push({ type: 'clip', sentence })}
      onMessage={() => {}} followPlayback={following} onFollowPlaybackChange={setFollowing} onLocateConsumed={() => {}} />
  </main></LanguageProvider>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
