import {
  processingPollDelayMs,
  type VisibilitySource,
} from '../../../../web/app/dashboard/episodes/[id]/episode-processing-poll.ts';
import type { ProcessingJob } from '../../../../web/app/dashboard/episodes/[id]/episode-types.ts';

export type ProcessSubmitReply = {
  job_id: string;
  kind?: string;
  status?: string | null;
  stage?: string | null;
  activity?: string | null;
  progress?: number | null;
  progress_is_estimate?: boolean | null;
  estimated_duration_seconds?: number | null;
  elapsed_seconds?: number | null;
  stage_detail?: string | null;
  batch_index?: number | null;
  batch_count?: number | null;
  batch_completed?: number | null;
  started_at?: string | null;
  finished_at?: string | null;
  error_message?: string | null;
  queued_behind_active?: boolean | null;
};

const VALID_STAGES = new Set<ProcessingJob['stage']>([
  'queued',
  'preparing_audio',
  'downloading_audio',
  'loading_model',
  'transcribing',
  'finalizing',
  'cleaning_transcript',
  'generating_knowledge',
  'completed',
  'failed',
]);

const RAW_STAGE_MAP: Record<string, ProcessingJob['stage']> = {
  QUEUED: 'queued',
  PREPARING_AUDIO: 'preparing_audio',
  DOWNLOADING_AUDIO: 'downloading_audio',
  LOADING_MODEL: 'loading_model',
  TRANSCRIBE: 'transcribing',
  TRANSCRIBING: 'transcribing',
  FINALIZING: 'finalizing',
  CLEANING_TRANSCRIPT: 'cleaning_transcript',
  GENERATING_KNOWLEDGE: 'generating_knowledge',
  COMPLETED: 'completed',
  FAILED: 'failed',
};

const VALID_ACTIVITIES = new Set<NonNullable<ProcessingJob['activity']>>([
  ...VALID_STAGES,
  'planning_content',
  'drafting_content',
  'editing_content',
  'summarizing_content',
  'publishing_content',
]);

function normalizeStage(raw: string | null | undefined): ProcessingJob['stage'] | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (VALID_STAGES.has(trimmed as ProcessingJob['stage'])) {
    return trimmed as ProcessingJob['stage'];
  }
  return RAW_STAGE_MAP[trimmed.toUpperCase()] ?? null;
}

function normalizeActivity(raw: string | null | undefined): NonNullable<ProcessingJob['activity']> | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (VALID_ACTIVITIES.has(trimmed as NonNullable<ProcessingJob['activity']>)) {
    return trimmed as NonNullable<ProcessingJob['activity']>;
  }
  return normalizeStage(trimmed);
}

export function optimisticProcessingJob(episodeID: number, jobID: string, kind: string): ProcessingJob {
  return {
    job_id: jobID,
    episode_id: episodeID,
    kind,
    status: 'PENDING',
    stage: 'queued',
    activity: 'queued',
    progress: 0,
    progress_is_estimate: true,
    error_message: null,
  };
}

export function jobFromSubmitResponse(
  episodeID: number,
  reply: ProcessSubmitReply,
  defaultKind: string,
): ProcessingJob {
  const kind = reply.kind || defaultKind;
  const parsedStage = normalizeStage(reply.stage);
  const parsedActivity = normalizeActivity(reply.activity);
  const rawStatus = typeof reply.status === 'string' ? reply.status.trim().toUpperCase() : '';

  let status: ProcessingJob['status'] = 'PENDING';
  if (rawStatus === 'SUCCEEDED') {
    status = 'SUCCEEDED';
  } else if (rawStatus === 'FAILED' || rawStatus === 'STALE') {
    status = rawStatus;
  } else if (
    rawStatus === 'RUNNING'
    || reply.queued_behind_active === false
    || (!rawStatus && parsedStage !== null && parsedStage !== 'queued')
  ) {
    status = 'RUNNING';
  }

  if (status === 'PENDING') {
    return optimisticProcessingJob(episodeID, reply.job_id, kind);
  }

  const defaultRunningStage: ProcessingJob['stage'] = kind === 'EPISODE_AI_PIPELINE'
    ? 'cleaning_transcript'
    : 'preparing_audio';
  const stage: ProcessingJob['stage'] = status === 'SUCCEEDED'
    ? 'completed'
    : status === 'FAILED' || status === 'STALE'
      ? 'failed'
      : parsedStage && parsedStage !== 'queued'
        ? parsedStage
        : defaultRunningStage;
  const activity: NonNullable<ProcessingJob['activity']> = status === 'SUCCEEDED'
    ? 'completed'
    : status === 'FAILED' || status === 'STALE'
      ? 'failed'
      : parsedActivity && parsedActivity !== 'queued'
        ? parsedActivity
        : stage;
  const rawProgress = typeof reply.progress === 'number' && Number.isFinite(reply.progress)
    ? Math.trunc(reply.progress)
    : 0;
  const progress = status === 'SUCCEEDED' ? 100 : Math.max(0, Math.min(99, rawProgress));

  return {
    job_id: reply.job_id,
    episode_id: episodeID,
    kind,
    status,
    stage,
    activity,
    progress,
    progress_is_estimate: reply.progress_is_estimate ?? status !== 'SUCCEEDED',
    ...(typeof reply.estimated_duration_seconds === 'number'
      ? { estimated_duration_seconds: reply.estimated_duration_seconds }
      : {}),
    ...(typeof reply.elapsed_seconds === 'number'
      ? { elapsed_seconds: reply.elapsed_seconds }
      : {}),
    stage_detail: reply.stage_detail ?? null,
    batch_index: reply.batch_index ?? null,
    batch_count: reply.batch_count ?? null,
    batch_completed: reply.batch_completed ?? null,
    started_at: reply.started_at ?? null,
    finished_at: reply.finished_at ?? null,
    error_message: reply.error_message ?? null,
  };
}

export function failedProcessingJob(episodeID: number, message: string): ProcessingJob {
  return {
    ...optimisticProcessingJob(episodeID, `failed-${episodeID}`, 'ASR_EPISODE_TRANSCRIPTION'),
    status: 'FAILED',
    stage: 'failed',
    activity: 'failed',
    error_message: message,
  };
}

export function mobileProcessingPollDelayMs(
  elapsedMs: number,
  options?: { isPending?: boolean; pendingPollCount?: number },
): number {
  if (options?.isPending) {
    const count = options.pendingPollCount ?? 1;
    if (count <= 1) return 250;
    if (count === 2) return 500;
  }
  return processingPollDelayMs(elapsedMs);
}

export function isNonTransientJobRouteError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') return false;
  const code = typeof (error as { code?: unknown } | null)?.code === 'string'
    ? String((error as { code: string }).code)
    : '';
  if (/^CLOUD_INVALID_(?:REQUEST|RESPONSE)$/i.test(code)) return true;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /cloud_invalid_request|invalid cloud api request|invalidrequest|invalid request|invalid path|invalid url|\b(400|404|405|414|422)\b|job not found|not found|请求失败：\s*(400|404|405|414|422)/i.test(message);
}

export function isFatalPollClientError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') return false;
  const code = typeof (error as { code?: unknown } | null)?.code === 'string'
    ? String((error as { code: string }).code)
    : '';
  if (/^CLOUD_INVALID_(?:REQUEST|RESPONSE)$/i.test(code)) return true;
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /cloud_invalid_request|invalid cloud api request|invalidrequest|invalid request|\b(400|401|403|404|422)\b|unauthorized|forbidden|请先登录|episode not found/i.test(message);
}

/**
 * Visibility-aware timeout-chained poller that aborts in-flight poll GETs on `hidden` and
 * guarantees immediate `0ms` resumption on `visible`, even if `visible` arrives while the
 * aborted `hidden` step is still unwinding its microtask `finally` block.
 */
export function startMobileVisibilityAwarePoll(options: {
  step: (signal: AbortSignal) => Promise<boolean>;
  aborted: () => boolean;
  isPending?: () => boolean;
  doc?: VisibilitySource | null;
  now?: () => number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
}): () => void {
  const {
    step,
    aborted,
    isPending,
    doc = typeof document !== 'undefined' ? document : null,
    now = Date.now,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
  } = options;
  const startedAt = now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stepController: AbortController | null = null;
  let inFlight = false;
  let resumeImmediately = false;
  let finished = false;
  let pendingPollCount = 0;
  const isHidden = () => doc?.visibilityState === 'hidden';

  const clearScheduled = () => {
    if (timer !== undefined) {
      clearTimer(timer);
      timer = undefined;
    }
  };

  const run = async () => {
    if (finished || aborted() || inFlight || isHidden()) return;
    inFlight = true;
    resumeImmediately = false;
    const currentController = new AbortController();
    stepController = currentController;
    let again = false;
    let wasAbortedStep = false;
    try {
      again = await step(currentController.signal);
    } catch (reason) {
      if (aborted() || finished) {
        again = false;
      } else if (currentController.signal.aborted || (reason instanceof DOMException && reason.name === 'AbortError')) {
        wasAbortedStep = true;
        again = true;
      } else {
        again = true;
      }
    } finally {
      if (stepController === currentController) {
        stepController = null;
      }
      inFlight = false;
      if (!again) {
        finished = true;
      } else if (!aborted() && !isHidden()) {
        if (resumeImmediately) {
          resumeImmediately = false;
          void run();
        } else {
          const currentlyPending = Boolean(isPending?.());
          if (!wasAbortedStep) {
            pendingPollCount = currentlyPending ? pendingPollCount + 1 : 0;
          }
          const delayMs = mobileProcessingPollDelayMs(Math.max(0, now() - startedAt), {
            isPending: currentlyPending,
            pendingPollCount,
          });
          timer = setTimer(() => void run(), delayMs);
        }
      }
    }
  };

  const handleVisibilityChange = () => {
    if (finished || aborted()) return;
    clearScheduled();
    if (isHidden()) {
      resumeImmediately = false;
      stepController?.abort();
      stepController = null;
      return;
    }
    if (inFlight) {
      resumeImmediately = true;
    } else {
      void run();
    }
  };

  doc?.addEventListener('visibilitychange', handleVisibilityChange);
  if (!isHidden()) void run();

  return () => {
    finished = true;
    resumeImmediately = false;
    clearScheduled();
    stepController?.abort();
    stepController = null;
    doc?.removeEventListener('visibilitychange', handleVisibilityChange);
  };
}
