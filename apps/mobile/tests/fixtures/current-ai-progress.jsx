import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '../../../../web/components/LanguageProvider';
import { EpisodeUnprocessedState } from '../../../../web/app/dashboard/episodes/[id]/episode-unprocessed-state';
import { deviceProcessingJob } from '../../src/episodes/episode-processing';
import '../../src/navigation/web-shell-styles';
import '../../../../web/app/episode-unprocessed.css';
const text = (zh, en) => zh;
function Fixture() {
  const [activity, setActivity] = useState('cleaning_transcript'), [progress, setProgress] = useState(19);
  const [mode, setMode] = useState('native'), [failed, setFailed] = useState(false);
  window.aiProgress = { select: (name, value, source = 'native', fail = false) => {
    setActivity(name); setProgress(value); setMode(source); setFailed(fail);
  }, retries: window.aiProgress?.retries ?? 0 };
  const knowledge = { episodeID: 7, generation: 1, sourceAvailable: true, sourceKind: 'canonical_asr', status: failed ? 'RESULT_UNKNOWN' : 'PENDING',
    errorCode: failed ? 'REQUEST_TIMEOUT' : null, failedStage: failed ? 'transcript.cleanup.2' : null,
    processing: { activity, progress, batchIndex: 2, batchCount: 9, batchCompleted: 1, startedAt: 100, elapsedSeconds: 120, estimatedDurationSeconds: 600 } };
  const native = deviceProcessingJob({ episodeID: 7, asr: { episodeID: 7, task: null, transcript: { revision: 1 } }, knowledge, waitingForAI: false, failure: null });
  const web = { job_id: 'web-fixture', kind: 'EPISODE_AI_PIPELINE', status: failed ? 'FAILED' : 'RUNNING',
    stage: activity === 'cleaning_transcript' ? 'cleaning_transcript' : 'generating_knowledge', activity, progress,
    progress_is_estimate: true, batch_index: 2, batch_count: 9, batch_completed: 1, error_message: native.error_message };
  return <main style={{ margin: '24px 16px' }}><EpisodeUnprocessedState title="两小时节目进度隔离回归" transcriptReady
    processingJob={mode === 'native' ? native : web} text={text} onRequestProcess={() => {}}
    onRetry={() => { window.aiProgress.retries++; }} /></main>;
}
createRoot(document.getElementById('root')).render(<LanguageProvider><Fixture /></LanguageProvider>);
