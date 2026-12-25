import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '../../../../web/components/LanguageProvider';
import { AIKnowledgeSummary } from '../../../../web/app/dashboard/episodes/[id]/episode-summary';
import { EpisodeKeywords } from '../../../../web/app/dashboard/episodes/[id]/episode-keywords';
import { EpisodeHighlights } from '../../../../web/app/dashboard/episodes/[id]/episode-highlights';
import { PodcastMindmap } from '../../../../web/components/PodcastMindmap';
import { nativeHighlightActions } from '../../src/asr/NativeTranscriptReader';
import { DeviceKnowledgeContent } from '../../src/knowledge/DeviceKnowledgeContent';
import { shareDeviceTextFile } from '../../src/library/native-library';
import fixture from '../../native/Tests/LintinCoreTests/Resources/ReadingEditParity.json';
import '../../src/navigation/web-shell-styles';
const vector = fixture.cases.find(item => item.name === 'pipeline-faithful');
const output = vector.output.resolved;
const sentences = vector.arguments.segments.map((s, i) => ({ id: 'fixture-' + i, kind: 'sentence', text: s.text, start_seconds: s.start_seconds, end_seconds: s.start_seconds + 1, speaker: null }));
const params = new URLSearchParams(location.search), tab = params.get('tab') || 'summary';
const document = { sourceAvailable: params.get('source') !== 'missing', artifact: { run_id: 'fixture', provider: 'fixture', model: 'fixture', api_mode: 'responses',
  reasoning_effort: '', input_sha256: 'fixture', created_at: '2026-09-27T00:00:00Z', output } };
window.knowledgeSurface = { plays: [], locates: [], notices: [] };
const seek = time => window.knowledgeSurface.plays.push(time), locate = time => window.knowledgeSurface.locates.push(time);
const metadata = { episodeTitle: '隔离知识入口测试', podcastTitle: 'Fixture podcast', onNotice: message => window.knowledgeSurface.notices.push(message) };
const content = params.get('mode') === 'web'
  ? tab === 'summary' ? <AIKnowledgeSummary artifact={document.artifact} sentences={sentences} seek={seek} locate={locate} />
    : tab === 'mindmap' ? <PodcastMindmap mindmap={output.mindmap} episodeTitle={metadata.episodeTitle} locate={locate} onDownload={(blob, name) => void blob.text().then(text => shareDeviceTextFile(text, name))} />
    : tab === 'highlights' ? <EpisodeHighlights {...metadata} aiHighlights={output.highlights} savedHighlights={[]} sentences={sentences} seek={seek} locate={locate} onDelete={async () => {}} highlightActions={nativeHighlightActions} />
    : <EpisodeKeywords aiKeywords={output.keywords} fallbackKeywords={[]} segments={[]} />
  : <DeviceKnowledgeContent {...metadata} tab={tab} document={params.has('empty') ? null : document} error={params.has('error') ? 'Synthetic read failure' : ''} sentences={sentences} seek={seek} locate={locate} retry={() => metadata.onNotice('retry')} />;
createRoot(window.document.getElementById('root')).render(<LanguageProvider><main className="episode-layout"><div className="episode-workspace"><section className={'workspace-content workspace-content-' + tab}>{content}</section></div></main></LanguageProvider>);
