import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter, useLocation, useNavigate } from 'react-router';
import { LanguageProvider } from '../../../../web/components/LanguageProvider';
import { MobileShell } from '../../src/navigation/MobileShell';
import { DeviceAskPage } from '../../src/ask/DeviceAskPage';
import { DeviceAskHistory } from '../../src/ask/DeviceAskHistory';
import { createLibraryAskClient } from '../../src/ask/library-ask-client';
import { createAskQuerySessions } from '../../../../web/app/dashboard/ask/ask-query-sessions';
import { AskWelcomeSurface } from '../../../../web/app/dashboard/ask/ask-welcome-surface';
import { AskHistorySurface } from '../../../../web/app/dashboard/ask/ask-history-surface';
import { AskQuerySurface } from '../../../../web/app/dashboard/ask/ask-query-surface';
import { AskAnswerDocument } from '../../../../web/app/dashboard/ask/ask-answer-document';
import { AskSourceDialog } from '../../../../web/app/dashboard/ask/ask-source-dialog';
import '../../src/navigation/web-shell-styles';

const f = window.askFixture = { calls: [], plays: [], shares: [], saved: null, finish: null, fail: null, cancel: null };
const question = '如何改善睡眠？';
const result = q => ({ question: q, answer: '规律作息有助于改善睡眠[1]。\n\n这是用于隔离回归的**合成资料**。', mode: 'ai-grounded-retrieval',
  citations: [{ episode_id: 7, episode_title: '睡眠与日常习惯', podcast_title: '隔离测试播客', start_seconds: 42, end_seconds: 58, text: '保持规律的睡眠时间，观察自己的精神状态。', source_layer: 'raw' }],
  ai: { run_id: 'saved-1', provider: 'fixture', model: 'fixture-model', api_mode: 'responses', reasoning_effort: '', latency_ms: 1 } });
const runs = () => f.saved ? [{ id: 'saved-1', task: 'ask', status: 'SUCCEEDED', question: f.saved.question, started_at: '2026-09-27T10:00:00Z', provider_name: 'fixture', model: 'fixture-model' }] : [];
const bridge = {
  answer(input) {
    f.calls.push('answer'); f.request = input;
    return new Promise((resolve, reject) => {
      f.finish = () => { f.saved = result(input.question); resolve({ requestID: input.requestID, resultJSON: JSON.stringify(f.saved) }); };
      f.fail = () => reject(new Error('隔离供应商失败'));
      f.cancel = () => reject(new DOMException('Aborted', 'AbortError'));
    });
  },
  async cancel() { f.calls.push('cancel'); f.cancel?.(); },
  async history() { f.calls.push('history'); return { itemsJSON: JSON.stringify(runs()) }; },
  async saved(input) { f.calls.push('saved'); return { resultJSON: f.saved && (input.id === 'saved-1' || input.question === f.saved.question) ? JSON.stringify(f.saved) : null }; },
  async share({ id }) { f.shares.push(id); },
};
const client = createLibraryAskClient(bridge, () => {});
const sessions = createAskQuerySessions(client.answer);
const models = async () => { f.calls.push('models'); return [{ capabilityID: 'fixture-cap', providerID: 'fixture', providerName: '测试供应商', destination: 'https://example.invalid/v1', model: 'fixture-model' }]; };
const play = async (episodeID, seconds) => { f.plays.push({ episodeID, seconds }); };

function Reference({ stage }) {
  const [source, setSource] = useState(null);
  const answer = result(question);
  if (stage === 'welcome') return <AskWelcomeSurface question="" loading={false} onChange={() => {}} onSubmit={() => {}} onStop={() => {}} onAsk={() => {}} />;
  if (stage === 'history') return <AskHistorySurface runs={[{ id: 'saved-1', task: 'ask', status: 'SUCCEEDED', question, started_at: '2026-09-27T10:00:00Z' }]} loading={false} error="" />;
  return <AskQuerySurface question={question} loading={stage === 'loading'} error="" onStop={() => {}} onRetry={() => {}}>
    {stage !== 'loading' && <AskAnswerDocument {...answer} onOpenSource={setSource} onShare={() => {}} onAskRelated={() => {}} />}
    {source && <AskSourceDialog source={source} onClose={() => setSource(null)} onPlay={() => setSource(null)} />}
  </AskQuerySurface>;
}
function Fixture() {
  const location = useLocation(), navigate = useNavigate();
  const stage = new URLSearchParams(window.location.search).get('reference');
  f.navigate = navigate;
  const path = location.pathname;
  const q = new URLSearchParams(location.search).get('q') ?? new URLSearchParams(location.search).get('question') ?? '';
  return <MobileShell pathname={path} navigate={navigate} back={() => navigate(-1)} openHotkeys={() => {}}>
    {stage ? <Reference stage={stage} /> : path.endsWith('/history') ? <DeviceAskHistory client={client} />
      : <DeviceAskPage key={path + location.search} mode={path.includes('/answer/') ? 'saved' : path.endsWith('/q') ? 'query' : 'welcome'}
        id={path.includes('/answer/') ? path.split('/').at(-1) : undefined} question={q} client={client} sessions={sessions} models={models} play={play} />}
  </MobileShell>;
}
createRoot(document.getElementById('root')).render(<LanguageProvider><HashRouter><Fixture /></HashRouter></LanguageProvider>);
