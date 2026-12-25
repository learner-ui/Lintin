import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { LanguageProvider } from '../../../../web/components/LanguageProvider';
import { NativeTranscriptReader } from '../../src/asr/NativeTranscriptReader';
import { readTranscriptDocument } from '../../src/asr/transcript-document';
import { readASRState, readTranscriptPage } from '../../src/asr/asr-contract';
import '../../src/navigation/web-shell-styles';

// Optional, local-only real replay exported by TranscriptReadingRepositoryTests.
// build/ is ignored and is never included in the production entry point.
const fixture = await fetch('/build/qa/timed-transcript.json').then(r => { if (!r.ok) throw new Error('Run native timing replay first'); return r.json(); });
const { summary, rows } = fixture;
const source = readASRState({ state: { episodeID: summary.episodeID, transcriptRevision: summary.revision, transcript: summary } }, summary.episodeID).transcript;
const sentences = await readTranscriptDocument(source, { page: async (identity, offset, _signal, limit) =>
  readTranscriptPage({ episodeID: identity.episodeID, taskID: identity.taskID, projectionID: identity.projectionID,
    offset, segments: rows.slice(offset, offset + limit) }, identity, offset, limit),
}, new AbortController().signal);
window.timedTranscriptTest = { rows, events: [] };
Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
  writeText: async text => window.timedTranscriptTest.events.push({ type: 'copy', text }),
} });
function Fixture() {
  const [time, setTime] = useState(-1);
  const [following, setFollowing] = useState(false);
  const [locate, setLocate] = useState(null);
  const seek = seconds => { window.timedTranscriptTest.events.push({ type: 'seek', seconds }); setTime(seconds); };
  const unavailable = new URLSearchParams(location.search).has('unavailable');
  const document = { key: source.projectionID, sentences, error: '', retry: () => {}, displayLanguage: 'zh-Hans',
    timingStatus: unavailable ? 'unavailable' : source.timingStatus };
  return <LanguageProvider><main style={{ maxWidth: 760, margin: '0 auto', padding: '80px 16px 16px' }}>
    <div style={{ position: 'fixed', zIndex: 100, top: 0, left: 0, background: 'var(--surface)', padding: 8 }}>
      <label>回放时间<input aria-label="回放时间" type="number" step="0.01" value={time} onChange={e => setTime(Number(e.target.value))} style={{ width: 80 }} /></label>
      <button data-testid="locate" onClick={() => setLocate({ requestId: Date.now(), sentenceId: 90, seconds: rows[90].start })}>定位第91句</button>
    </div>
    <NativeTranscriptReader document={document} activeTime={time} playing={time >= 0}
      onPlay={seek} episodeTitle="真实时间分句回归" podcastTitle="本地回放样本"
      createClip={async (sentence, contextual) => window.timedTranscriptTest.events.push({ type: 'clip', sentence, contextual })}
      onMessage={() => {}} following={following} onFollowingChange={setFollowing} locateTarget={locate}
      onLocateConsumed={() => setLocate(null)} />
  </main></LanguageProvider>;
}
createRoot(document.getElementById('root')).render(<Fixture />);
