import { isASRActive, type ASREpisodeState } from '../asr/asr-contract.ts';
import { failureLabels } from '../asr/asr-presentation.ts';
import { knowledgeFailure, LOCAL_ENDPOINT_TIMEOUT_MESSAGE } from '../knowledge/knowledge-failure.ts';
import type { KnowledgeModel, KnowledgeStart, KnowledgeState } from '../knowledge/knowledge-client.ts';
import type { ProcessingJob } from '../../../../web/app/dashboard/episodes/[id]/episode-types.ts';

/** Web's one-tap "AI 处理" on the device: transcription with the current ASR service, then the episode's AI content
 * with the current model service, presented through Web's `EpisodeUnprocessedState` as one processing job.
 * Native supplies durable stage and batch facts; milestone percentages remain estimates, as Web's are. */
export function deviceProcessingJob({ episodeID, asr, knowledge, waitingForAI, failure }: {
  episodeID: number; asr: ASREpisodeState | null; knowledge: KnowledgeState | null; waitingForAI: boolean; failure: string | null;
}): ProcessingJob | null {
  const job = (status: ProcessingJob['status'], stage: ProcessingJob['stage'], progress: number, error: string | null = null): ProcessingJob => ({
    job_id: `device-${episodeID}`, episode_id: episodeID, kind: 'EPISODE_AI_PIPELINE', status, stage, activity: stage,
    progress, progress_is_estimate: true, error_message: error });
  if (failure) return job('FAILED', 'failed', 0, failure);
  const task = asr?.task ?? null;
  if (task && isASRActive(task)) {
    if (task.status === 'WAITING_REMOTE' && task.errorCode) {
      return job('FAILED', 'failed', 38, '转录进度暂时无法读取。点击重试会继续查询原任务，不会重新提交音频。');
    }
    // Web milestones: audio 22%, transcription 38%.
    const detail = task.processing;
    if (detail) {
      const activity = detail.activity === 'preparing_audio' ? 'preparing_audio' : detail.activity === 'queued' ? 'queued' : 'transcribing';
      return { ...job(activity === 'queued' ? 'PENDING' : 'RUNNING', activity, detail.progress),
        activity, estimated_duration_seconds: detail.estimatedDurationSeconds, elapsed_seconds: detail.elapsedSeconds,
        started_at: new Date(detail.startedAt * 1000).toISOString() };
    }
    return task.status === 'PENDING' ? job('PENDING', 'queued', 0) : job('RUNNING', 'transcribing', task.status === 'SUBMITTING' ? 22 : 38);
  }
  if (!asr?.transcript) {
    if (task?.status === 'FAILED') return job('FAILED', 'failed', 0, task.errorCode ? failureLabels[task.errorCode] : '转录未完成，请重试。');
    if (task?.status === 'CANCELLED') return job('FAILED', 'failed', 0, '转录任务已停止，请重新处理。');
    return waitingForAI ? job('PENDING', 'queued', 0) : null;
  }
  if (waitingForAI && !['PENDING', 'WAITING_FOREGROUND'].includes(knowledge?.status ?? '')) return job('PENDING', 'queued', 0);
  switch (knowledge?.status) {
    case 'PENDING': case 'WAITING_FOREGROUND': {
      const detail = knowledge.processing;
      return { ...job('RUNNING', detail?.activity === 'cleaning_transcript' ? 'cleaning_transcript' : 'generating_knowledge', detail?.progress ?? 55),
        activity: detail?.activity ?? 'generating_knowledge', batch_index: detail?.batchIndex,
        batch_count: detail?.batchCount, batch_completed: detail?.batchCompleted,
        estimated_duration_seconds: detail?.estimatedDurationSeconds, elapsed_seconds: detail?.elapsedSeconds,
        started_at: detail?.startedAt == null ? undefined : new Date(detail.startedAt * 1000).toISOString(),
        stage_detail: detail?.batchCount == null ? undefined : `已完成 ${detail.batchCompleted ?? 0}/${detail.batchCount} 批` };
    }
    case 'FAILED': return job('FAILED', 'failed', knowledge.processing?.progress ?? 0, knowledgeFailure(knowledge));
    case 'RESULT_UNKNOWN': return job('FAILED', 'failed', knowledge.processing?.progress ?? 0,
      `${knowledge?.errorCode && knowledge.errorCode !== 'RESULT_UNKNOWN' ? knowledgeFailure(knowledge) : ''}上次 AI 请求的结果未知，没有自动重发；供应商可能已处理并计费。点击重试将重新生成，可能再次计费。`);
    default: return null;
  }
}

export type ProcessingPipelineDeps = {
  asrState(episodeID: number, signal: AbortSignal): Promise<ASREpisodeState>;
  knowledgeState(episodeID: number, signal: AbortSignal): Promise<KnowledgeState>;
  currentModel(signal: AbortSignal): Promise<KnowledgeModel>;
  startKnowledge(input: KnowledgeStart): Promise<unknown>;
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  schedule(callback: () => void, milliseconds: number): unknown;
  cancel(handle: unknown): void;
  requestID(): string;
  native?: {
    start(input: NativeProcessingStart): Promise<NativeProcessingState>;
    state(requestID: string): Promise<NativeProcessingState>;
  };
};

export type NativeProcessingStart = {
  episodeID: number; requestID: string; capabilityID: string; confirmed: true; resume?: boolean;
  asrTaskID?: string; asrProviderID?: string; asrProviderRevision?: number; replacingUnknownTaskID?: string;
};
export type NativeProcessingState = { request: { requestID: string; episodeID: number }; status: string; errorCode?: string | null };

const STORAGE_KEY = 'lintin.episodeAIAfterTranscript';

type ProcessingIntent = {
  episodeID: number;
  requestID: string;
  asrTaskID?: string;
  capabilityID?: string;
  submitted?: boolean;
  replacingUnknownTaskID?: string;
  error?: string;
  asrProviderID?: string;
  asrProviderRevision?: number;
  nativeAccepted?: boolean;
  nativeTerminal?: boolean;
  nativePaused?: boolean;
  resume?: boolean;
};

/** Persist the handoff before submitting AI and retain its UUID until Native acknowledges it.
 * Native owns the durable ASR/knowledge jobs and provider idempotency; this queue only joins them.
 * Read failures retain the intent. Submission failures pause it for explicit retry with the same UUID. */
export function createProcessingPipeline(deps: ProcessingPipelineDeps) {
  class StatusReadFailure extends Error {}
  const pending = new Map<number, ProcessingIntent>(load().map(intent => [intent.episodeID, intent]));
  const listeners = new Set<() => void>();
  let handle: unknown = null;
  let running = false;
  let version = 0;

  function load(): ProcessingIntent[] {
    try {
      const value: unknown = JSON.parse(deps.storage?.getItem(STORAGE_KEY) ?? '[]');
      if (!Array.isArray(value)) return [];
      return value.flatMap(item => {
        // Migrate the old episode-only queue without dropping existing user intent.
        if (Number.isSafeInteger(item) && item > 0) return [{ episodeID: item, requestID: deps.requestID() }];
        if (!item || !Number.isSafeInteger(item.episodeID) || item.episodeID <= 0 || typeof item.requestID !== 'string') return [];
        return [{ episodeID: item.episodeID, requestID: item.requestID,
          asrTaskID: typeof item.asrTaskID === 'string' ? item.asrTaskID : undefined,
          capabilityID: typeof item.capabilityID === 'string' ? item.capabilityID : undefined,
          replacingUnknownTaskID: typeof item.replacingUnknownTaskID === 'string' ? item.replacingUnknownTaskID : undefined,
          asrProviderID: typeof item.asrProviderID === 'string' ? item.asrProviderID : undefined,
          asrProviderRevision: Number.isSafeInteger(item.asrProviderRevision) && item.asrProviderRevision > 0 ? item.asrProviderRevision : undefined,
          nativeAccepted: item.nativeAccepted === true, nativeTerminal: item.nativeTerminal === true,
          nativePaused: item.nativePaused === true, resume: item.resume === true,
          submitted: item.submitted === true, error: typeof item.error === 'string' ? item.error : undefined }];
      });
    } catch { return []; }
  }
  function save() {
    try { deps.storage?.setItem(STORAGE_KEY, JSON.stringify([...pending.values()])); }
    catch { console.warn('The pending AI step could not be remembered on this device.'); }
  }
  function emit() { version += 1; for (const listener of listeners) listener(); }
  function wake(delay: number) {
    if (handle != null) deps.cancel(handle);
    if (deps.native && delay === 0) { handle = null; void tick(); return; }
    handle = [...pending.values()].some(intent => !intent.error || intent.nativePaused)
      ? deps.schedule(() => { handle = null; void tick(); }, delay) : null;
  }
  const current = (intent: ProcessingIntent) => pending.get(intent.episodeID) === intent;
  function finish(intent: ProcessingIntent) {
    if (!current(intent)) return;
    pending.delete(intent.episodeID); save(); emit();
  }
  async function advance(intent: ProcessingIntent) {
    const signal = new AbortController().signal;
    if (deps.native) {
      if (!intent.capabilityID) {
        const model = await deps.currentModel(signal);
        if (!current(intent)) return;
        intent.capabilityID = model.capabilityID; save();
      }
      const submit = () => deps.native!.start({ episodeID: intent.episodeID, requestID: intent.requestID,
          capabilityID: intent.capabilityID!, confirmed: true, asrTaskID: intent.asrTaskID,
          asrProviderID: intent.asrProviderID, asrProviderRevision: intent.asrProviderRevision,
          replacingUnknownTaskID: intent.replacingUnknownTaskID, resume: intent.resume });
      let result: NativeProcessingState;
      if (intent.nativeAccepted) result = await deps.native.state(intent.requestID).catch(() => { throw new StatusReadFailure(); });
      else {
        try { result = await submit(); }
        catch (error) {
          if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'KNOWLEDGE_MODEL_CHANGED') throw error;
          const model = await deps.currentModel(signal);
          if (!current(intent)) return;
          intent.capabilityID = model.capabilityID; save(); result = await submit();
        }
      }
      if (!current(intent)) return;
      if (result?.request?.requestID !== intent.requestID || result?.request?.episodeID !== intent.episodeID
        || !['QUEUED', 'TRANSCRIBING', 'GENERATING', 'SUCCEEDED', 'FAILED', 'RESULT_UNKNOWN', 'PAUSED'].includes(result.status)) {
        throw new StatusReadFailure();
      }
      intent.nativeAccepted = true; intent.resume = false;
      if (['QUEUED', 'TRANSCRIBING', 'GENERATING'].includes(result.status)) {
        // Native may have resumed a grant-paused root on foreground without a tap.
        intent.error = undefined; intent.nativePaused = false;
      }
      if (result.status === 'SUCCEEDED') { finish(intent); return; }
      if (['FAILED', 'RESULT_UNKNOWN', 'PAUSED'].includes(result.status)) {
        intent.nativeTerminal = result.status !== 'PAUSED'; intent.nativePaused = result.status === 'PAUSED';
        intent.error = result.status === 'PAUSED' ? '系统已停止后台执行，已保留处理进度，点击重试继续。'
          : result.status === 'RESULT_UNKNOWN' ? `${result.errorCode === 'LOCAL_ENDPOINT_TIMEOUT' ? LOCAL_ENDPOINT_TIMEOUT_MESSAGE : result.errorCode === 'EXECUTION_EXPIRED' ? '系统已停止后台执行。' : ''}上次请求的结果未知，已保留成功步骤。点击重试可能再次计费。`
          : result.errorCode === 'CONFIGURATION_CHANGED' ? '模型配置已变化，请检查设置后重试。'
          : 'AI 处理未完成，已保留成功步骤。请查看处理诊断或点击重试。';
      }
      // The timer only reads native facts. Native owns ASR submission and the
      // handoff, so suspension/destruction of this page cannot stop the chain.
      save(); emit(); return;
    }
    const asr = await deps.asrState(intent.episodeID, signal).catch(() => { throw new StatusReadFailure(); });
    if (!current(intent)) return;
    // request() is persisted BEFORE native ASR starts. No task (or an older task)
    // is not a completed transcription; wait for this exact submitted task.
    if (intent.asrTaskID && asr.task?.id !== intent.asrTaskID) return;
    if (isASRActive(asr.task)) return;
    if (!asr.transcript) {
      if (asr.task?.status === 'FAILED' || asr.task?.status === 'CANCELLED') finish(intent);
      return;
    }
    const knowledge = await deps.knowledgeState(intent.episodeID, signal).catch(() => { throw new StatusReadFailure(); });
    if (!current(intent)) return;
    // A lost native response must not create a new generation, including a failed/unknown result.
    if (knowledge.taskID === intent.requestID || knowledge.status === 'PENDING' || knowledge.status === 'WAITING_FOREGROUND') {
      finish(intent); return;
    }
    if (!intent.capabilityID) {
      const model = await deps.currentModel(signal);
      if (!current(intent)) return;
      intent.capabilityID = model.capabilityID;
    }
    intent.submitted = true;
    save();
    try {
      const submit = () => deps.startKnowledge({ episodeID: intent.episodeID, capabilityID: intent.capabilityID!,
        requestID: intent.requestID, confirmed: true,
        ...(intent.asrTaskID ? { transcriptionTaskID: intent.asrTaskID } : {}),
        ...(intent.replacingUnknownTaskID ? { replacingUnknownTaskID: intent.replacingUnknownTaskID } : {}) });
      try { await submit(); }
      catch (error) {
        // Only this native rejection proves no task was accepted. Unknown bridge
        // failures retain their original binding and UUID; never blindly reroute.
        if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'KNOWLEDGE_MODEL_CHANGED') throw error;
        const model = await deps.currentModel(signal);
        if (!current(intent)) return;
        intent.capabilityID = model.capabilityID; save();
        await submit();
      }
      finish(intent);
    } catch (error) {
      if (!current(intent)) return;
      intent.error = error instanceof Error && error.message ? error.message : 'AI 处理未能开始，请重试。';
      save(); emit();
    }
  }
  async function tick() {
    if (running) return;
    running = true;
    try {
      for (const intent of [...pending.values()]) {
        // Paused roots stay polled: native foreground recovery may resume the
        // same identity without a tap, and the next read clears the pause error.
        if (!current(intent) || (intent.error && !intent.nativePaused)) continue;
        try { await advance(intent); }
        catch (error) {
          // Local state reads are safe to retry; a read failure cannot prove that
          // ASR/AI submission failed. Keep the original identity and handoff.
          if (error instanceof StatusReadFailure) continue;
          // State/configuration reads cannot prove that the native job failed.
          // Preserve the handoff and expose an error; never silently discard it.
          if (current(intent)) {
            intent.error = error instanceof Error && error.message ? error.message : '无法读取处理状态，请重试。';
            save(); emit();
          }
        }
      }
    } finally { running = false; wake(2000); }
  }

  return {
    request(episodeID: number, options: { asrTaskID?: string; asrProviderID?: string; asrProviderRevision?: number;
      capabilityID?: string; replacingUnknownTaskID?: string; retryingTaskID?: string } = {}) {
      const previous = pending.get(episodeID);
      const { retryingTaskID, ...binding } = options;
      // A lost bridge reply alone cannot authorize another native task. Once
      // the user explicitly retries that exact known terminal attempt, retire
      // its handoff identity so this click starts new work rather than merely
      // acknowledging the old FAILED result. Duplicate clicks keep the new ID.
      const replacingTerminal = previous != null && (retryingTaskID === previous.requestID || previous.nativeTerminal === true);
      if (previous && !replacingTerminal && !previous.error) return;
      pending.set(episodeID, previous && !replacingTerminal ? { ...previous, error: undefined,
        ...(previous.nativePaused ? { nativeAccepted: false, nativePaused: false, resume: true } : {}) }
        : { episodeID, requestID: deps.requestID(), ...binding });
      save(); emit(); wake(0);
    },
    matchesRequest: (episodeID: number, taskID: string) => pending.get(episodeID)?.requestID === taskID,
    cancel(episodeID: number) { if (pending.delete(episodeID)) { save(); emit(); } },
    resume() { wake(0); },
    snapshot: (episodeID: number) => ({ waiting: pending.has(episodeID), error: pending.get(episodeID)?.error ?? null }),
    version: () => version,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
export type ProcessingPipeline = ReturnType<typeof createProcessingPipeline>;
