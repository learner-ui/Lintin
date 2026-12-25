import type { ImportFlowController, ImportStep, ImportVisibility } from '../../../../web/components/import-flow-state.ts';
import { validateFeedImportIntent, type FeedImportIntent, type FeedImportResult } from './feed-import.ts';

export type FeedImportState = Pick<ImportFlowController, 'step' | 'job' | 'error'>;
export const emptyFeedImport: FeedImportState = { step: 'visibility', job: null, error: '' };

/** One confirmed intent per mounted dialog. Native owns durable replay; disposing only
 * stops UI publication, not a metadata transaction which may already have committed. */
export function createFeedImportSession(url: string, limit: number,
  importFeed: (intent: FeedImportIntent, signal: AbortSignal) => Promise<FeedImportResult>,
  publish: (state: FeedImportState) => void, requestID = () => crypto.randomUUID()) {
  let state = emptyFeedImport;
  let intent: FeedImportIntent | null = null;
  let pending = false;
  const lifetime = new AbortController();
  const update = (next: FeedImportState) => { if (!lifetime.signal.aborted) { state = next; publish(next); } };
  const setStep = (step: ImportStep) => {
    if (!pending && !intent && ['visibility', 'confirm'].includes(step)) update({ ...state, step });
  };
  async function launch(visibility: ImportVisibility) {
    if (pending || lifetime.signal.aborted || state.step === 'success') return;
    // Only the explicit confirmation (or retry of that same intent) may invoke Native.
    if (!intent && state.step !== 'confirm') return;
    pending = true;
    try {
      if (!intent) {
        // Apple Podcasts, Xiaoyuzhou and YouTube links are resolved natively (desktop resolvers / YouTube public endpoints).
        intent = validateFeedImportIntent({ url, limit, visibility, requestID: requestID() });
      }
      update({ step: 'progress', job: { job_id: intent.requestID, status: 'RUNNING' }, error: '' });
      const result = await importFeed({ ...intent }, lifetime.signal);
      update({ step: 'success', job: { job_id: intent.requestID, status: 'SUCCEEDED', result_podcast_id: result.podcastID }, error: '' });
    } catch (reason) {
      update({ step: 'failed', job: intent ? { job_id: intent.requestID, status: 'RETRYABLE' } : null,
        error: reason instanceof Error ? reason.message : '无法导入 RSS，请重试。' });
    } finally { pending = false; }
  }
  return { setStep, launch, retry: () => { if (intent && state.step === 'failed') void launch(intent.visibility); },
    dispose: () => lifetime.abort() };
}
