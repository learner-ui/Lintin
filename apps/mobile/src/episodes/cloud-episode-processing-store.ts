import { presentProcessingError } from '../../../../web/app/dashboard/episodes/[id]/episode-processing-errors.ts';
import type { ProcessingJob } from '../../../../web/app/dashboard/episodes/[id]/episode-types.ts';
import { activeCloudCacheScope, cloudApi } from '../cloud/cloud-client.ts';
import { registerCloudScopeClearHandler } from '../cloud/cloud-persistent-cache.ts';
import {
  defaultCloudProviderConfig,
  effectiveAIProvider,
  effectiveASRProfile,
  isProviderConfigStaleError,
  type CloudAIProvider,
  type CloudASRProfile,
} from '../cloud/cloud-provider-config.ts';
import {
  failedProcessingJob,
  isFatalPollClientError,
  isNonTransientJobRouteError,
  jobFromSubmitResponse,
  mobileProcessingPollDelayMs,
  optimisticProcessingJob,
  startMobileVisibilityAwarePoll,
  type ProcessSubmitReply,
} from './cloud-episode-processing-poll.ts';

export {
  failedProcessingJob,
  isNonTransientJobRouteError,
  jobFromSubmitResponse,
  mobileProcessingPollDelayMs,
  optimisticProcessingJob,
  startMobileVisibilityAwarePoll,
  type ProcessSubmitReply,
};

export type EpisodeTextFn = (zh: string, en: string) => string;

export type EpisodeProcessingSnapshot = {
  job: ProcessingJob | null;
  starting: boolean;
  loadedJobKey: string;
};

const EMPTY_SNAPSHOT: EpisodeProcessingSnapshot = {
  job: null,
  starting: false,
  loadedJobKey: '',
};

export type ProcessSubmitBody = {
  mode: 'faithful';
  include_ai: true;
  provider_id: number;
  asr_profile_id: number;
  confirm_asr: true;
  confirmation_id: string;
};

type EpisodeProcessingRecord = {
  scope: string;
  episodeID: number;
  snapshot: EpisodeProcessingSnapshot;
  confirmationId: string | null;
  probeEpoch: number;
  probed: boolean;
  probePromise: Promise<void> | null;
  inFlightSubmission: Promise<void> | null;
  submissionAbort: AbortController | null;
  fallbackJobId: string | null;
  consecutivePollErrors: number;
  listeners: Set<() => void>;
};

const MAX_RETAINED_PROCESSING_ENTRIES = 32;
const MAX_CONSECUTIVE_POLL_ERRORS = 10;

export function createCloudEpisodeProcessingStore(deps: {
  readScope?: () => string | null;
  resolveProviders?: (options: {
    transcriptReady: boolean;
    signal?: AbortSignal;
  }) => Promise<{ asrProfile: CloudASRProfile | null; aiProvider: CloudAIProvider | null }>;
  refreshProvidersAfterConflict?: (options: {
    transcriptReady: boolean;
    signal?: AbortSignal;
  }) => Promise<{ asrProfile: CloudASRProfile | null; aiProvider: CloudAIProvider | null }>;
  fetchEpisodeProcessing?: (episodeID: number, signal?: AbortSignal) => Promise<ProcessingJob | null>;
  fetchJob?: (jobID: string, signal?: AbortSignal) => Promise<ProcessingJob>;
  submitProcess?: (
    episodeID: number,
    body: ProcessSubmitBody,
    signal?: AbortSignal,
  ) => Promise<ProcessSubmitReply>;
  submitProcessAI?: (
    episodeID: number,
    body: { provider_id: number },
    signal?: AbortSignal,
  ) => Promise<ProcessSubmitReply>;
  makeConfirmationID?: (episodeID: number) => string;
  onCreditsUpdated?: () => void;
} = {}) {
  const readScope = deps.readScope ?? activeCloudCacheScope;
  const resolveProviders = deps.resolveProviders ?? (options => defaultCloudProviderConfig.resolveProcessingProviders(options));
  const refreshProvidersAfterConflict = deps.refreshProvidersAfterConflict ?? (async options => {
    defaultCloudProviderConfig.invalidateAll();
    if (options.transcriptReady) {
      const aiRows = await defaultCloudProviderConfig.readAIProviders({ signal: options.signal, force: true });
      return { asrProfile: null, aiProvider: effectiveAIProvider(aiRows) };
    }
    const [asrRows, aiRows] = await Promise.all([
      defaultCloudProviderConfig.readASRProfiles({ signal: options.signal, force: true }),
      defaultCloudProviderConfig.readAIProviders({ signal: options.signal, force: true }),
    ]);
    return {
      asrProfile: effectiveASRProfile(asrRows),
      aiProvider: effectiveAIProvider(aiRows),
    };
  });
  const fetchEpisodeProcessing = deps.fetchEpisodeProcessing ?? ((episodeID, signal) => (
    cloudApi<ProcessingJob | null>(`/api/episodes/${episodeID}/processing`, { signal })
  ));
  const fetchJob = deps.fetchJob ?? ((jobID, signal) => (
    cloudApi<ProcessingJob>(`/api/jobs/${encodeURIComponent(jobID)}`, { signal })
  ));
  const submitProcess = deps.submitProcess ?? ((episodeID, body, signal) => (
    cloudApi<ProcessSubmitReply>(`/api/episodes/${episodeID}/process`, {
      method: 'POST',
      signal,
      body,
    })
  ));
  const submitProcessAI = deps.submitProcessAI ?? ((episodeID, body, signal) => (
    cloudApi<ProcessSubmitReply>(`/api/episodes/${episodeID}/process-ai`, {
      method: 'POST',
      signal,
      body,
    })
  ));
  const makeConfirmationID = deps.makeConfirmationID ?? (episodeID => `episode-${episodeID}-${crypto.randomUUID()}`);
  const onCreditsUpdated = deps.onCreditsUpdated ?? (() => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('pnlab:credits-updated'));
    }
  });

  const records = new Map<string, EpisodeProcessingRecord>();

  function activeScope(): string {
    return readScope() ?? 'none';
  }

  function recordKey(scope: string, episodeID: number): string {
    return `${scope}:${episodeID}`;
  }

  function pruneIdleRecords(): void {
    if (records.size <= MAX_RETAINED_PROCESSING_ENTRIES) return;
    for (const [key, rec] of records.entries()) {
      if (records.size <= MAX_RETAINED_PROCESSING_ENTRIES) break;
      if (rec.listeners.size === 0 && !rec.inFlightSubmission && !rec.snapshot.starting) {
        records.delete(key);
      }
    }
  }

  function getOrCreateRecord(scope: string, episodeID: number): EpisodeProcessingRecord {
    const key = recordKey(scope, episodeID);
    let rec = records.get(key);
    if (!rec) {
      rec = {
        scope,
        episodeID,
        snapshot: EMPTY_SNAPSHOT,
        confirmationId: null,
        probeEpoch: 0,
        probed: false,
        probePromise: null,
        inFlightSubmission: null,
        submissionAbort: null,
        fallbackJobId: null,
        consecutivePollErrors: 0,
        listeners: new Set(),
      };
      records.set(key, rec);
      pruneIdleRecords();
    } else {
      records.delete(key);
      records.set(key, rec);
    }
    return rec;
  }

  function updateSnapshot(rec: EpisodeProcessingRecord, patch: Partial<EpisodeProcessingSnapshot>): void {
    const prev = rec.snapshot;
    const next: EpisodeProcessingSnapshot = {
      job: patch.job !== undefined ? patch.job : prev.job,
      starting: patch.starting !== undefined ? patch.starting : prev.starting,
      loadedJobKey: patch.loadedJobKey !== undefined ? patch.loadedJobKey : prev.loadedJobKey,
    };
    if (
      next.job === prev.job
      && next.starting === prev.starting
      && next.loadedJobKey === prev.loadedJobKey
    ) {
      return;
    }
    rec.snapshot = next;
    rec.listeners.forEach(listener => listener());
  }

  function getSnapshot(episodeID: number): EpisodeProcessingSnapshot {
    if (!Number.isSafeInteger(episodeID) || episodeID <= 0) return EMPTY_SNAPSHOT;
    const scope = activeScope();
    return records.get(recordKey(scope, episodeID))?.snapshot ?? EMPTY_SNAPSHOT;
  }

  function subscribe(episodeID: number, listener: () => void): () => void {
    if (!Number.isSafeInteger(episodeID) || episodeID <= 0) return () => {};
    const scope = activeScope();
    const rec = getOrCreateRecord(scope, episodeID);
    rec.listeners.add(listener);
    return () => {
      rec.listeners.delete(listener);
    };
  }

  function probeInitialStatus(episodeID: number, signal?: AbortSignal): Promise<void> {
    if (!Number.isSafeInteger(episodeID) || episodeID <= 0) return Promise.resolve();
    const scope = activeScope();
    const rec = getOrCreateRecord(scope, episodeID);

    // Never clobber an active submission or an already-running/pending job with a redundant GET.
    if (
      rec.inFlightSubmission
      || rec.snapshot.starting
      || (rec.snapshot.job && ['PENDING', 'RUNNING'].includes(rec.snapshot.job.status))
    ) {
      return Promise.resolve();
    }
    if (rec.probePromise) return rec.probePromise;
    if (rec.probed && rec.snapshot.job !== null) return Promise.resolve();

    const epochAtStart = rec.probeEpoch;
    const task = fetchEpisodeProcessing(episodeID, signal)
      .then(nextJob => {
        if (signal?.aborted || activeScope() !== scope || rec.probeEpoch !== epochAtStart) return;
        if (rec.inFlightSubmission || rec.snapshot.starting) return;
        rec.probed = true;
        if (nextJob?.status === 'SUCCEEDED') {
          updateSnapshot(rec, {
            job: nextJob,
            loadedJobKey: `${nextJob.job_id}:${nextJob.finished_at || ''}`,
          });
        } else {
          updateSnapshot(rec, { job: nextJob });
        }
      })
      .catch(() => {
        // Best-effort status check; errors must not mark an untouched episode as failed.
      })
      .finally(() => {
        if (rec.probePromise === task) {
          rec.probePromise = null;
        }
      });

    rec.probePromise = task;
    return task;
  }

  async function pollStep(
    episodeID: number,
    jobID: string,
    text: EpisodeTextFn,
    signal: AbortSignal,
  ): Promise<boolean> {
    const scope = activeScope();
    const rec = getOrCreateRecord(scope, episodeID);

    const applyPolledJob = (next: ProcessingJob): boolean => {
      rec.consecutivePollErrors = 0;
      if (signal.aborted || activeScope() !== scope) return false;
      // Do not overwrite if user started a brand-new submission while poll was in flight.
      if (
        rec.snapshot.starting
        && rec.snapshot.job?.job_id !== jobID
        && rec.snapshot.job?.job_id !== next.job_id
      ) {
        return false;
      }
      const normalized = ['FAILED', 'STALE'].includes(next.status)
        ? { ...next, error_message: presentProcessingError(next.error_message, text) }
        : next;
      updateSnapshot(rec, { job: normalized });
      return ['PENDING', 'RUNNING'].includes(next.status);
    };

    const pollViaEpisodeEndpoint = async (): Promise<boolean> => {
      try {
        const fallback = await fetchEpisodeProcessing(episodeID, signal);
        if (signal.aborted || activeScope() !== scope) return false;
        if (fallback === null) {
          rec.consecutivePollErrors = 0;
          if (
            !rec.snapshot.starting
            && rec.snapshot.job?.job_id === jobID
            && ['PENDING', 'RUNNING'].includes(rec.snapshot.job.status)
          ) {
            updateSnapshot(rec, { job: null });
          }
          return false;
        }
        return applyPolledJob(fallback);
      } catch (fallbackError) {
        if (
          signal.aborted
          || activeScope() !== scope
          || (fallbackError instanceof DOMException && fallbackError.name === 'AbortError')
        ) {
          throw fallbackError;
        }
        rec.consecutivePollErrors += 1;
        if (isFatalPollClientError(fallbackError) || rec.consecutivePollErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
          const message = fallbackError instanceof Error
            ? presentProcessingError(fallbackError.message, text)
            : text('无法读取处理进度，请重新打开本集或稍后重试。', 'Could not load processing progress. Reopen this episode or retry later.');
          updateSnapshot(rec, { job: failedProcessingJob(episodeID, message) });
          return false;
        }
        throw fallbackError;
      }
    };

    if (rec.fallbackJobId === jobID) {
      return await pollViaEpisodeEndpoint();
    }

    try {
      const next = await fetchJob(jobID, signal);
      return applyPolledJob(next);
    } catch (jobError) {
      if (
        signal.aborted
        || activeScope() !== scope
        || (jobError instanceof DOMException && jobError.name === 'AbortError')
      ) {
        throw jobError;
      }
      if (isNonTransientJobRouteError(jobError)) {
        rec.fallbackJobId = jobID;
        return await pollViaEpisodeEndpoint();
      }
      rec.consecutivePollErrors += 1;
      if (rec.consecutivePollErrors >= 2) {
        return await pollViaEpisodeEndpoint();
      }
      throw jobError;
    }
  }

  function markCompletedLoaded(episodeID: number, completedJobKey: string): void {
    const scope = activeScope();
    const rec = records.get(recordKey(scope, episodeID));
    if (!rec) return;
    updateSnapshot(rec, { loadedJobKey: completedJobKey });
  }

  function request(
    episodeID: number,
    options: { transcriptReady: boolean; text: EpisodeTextFn },
  ): Promise<void> {
    if (!Number.isSafeInteger(episodeID) || episodeID <= 0) return Promise.resolve();
    const scope = activeScope();
    const rec = getOrCreateRecord(scope, episodeID);
    if (rec.inFlightSubmission || rec.snapshot.starting) {
      return rec.inFlightSubmission ?? Promise.resolve();
    }

    rec.probeEpoch += 1;
    rec.probed = true;
    rec.fallbackJobId = null;
    rec.consecutivePollErrors = 0;
    const controller = new AbortController();
    rec.submissionAbort = controller;

    // 0ms optimistic pending transition; clear any prior FAILED/STALE job so the shared surface
    // enters clean queued progress immediately rather than rendering stale failure state.
    const previousJob = rec.snapshot.job;
    const clearStaleFailure = Boolean(previousJob && ['FAILED', 'STALE'].includes(previousJob.status));
    updateSnapshot(rec, {
      starting: true,
      ...(clearStaleFailure ? { job: null } : {}),
    });

    const { transcriptReady, text } = options;
    let submission: Promise<void> | null = null;

    submission = (async () => {
      try {
        if (transcriptReady) {
          let { aiProvider } = await resolveProviders({ transcriptReady: true, signal: controller.signal });
          if (controller.signal.aborted || activeScope() !== scope) return;
          if (!aiProvider) {
            throw new Error(text('当前云端没有可用的 AI 模型，请联系管理员配置。', 'No usable cloud AI model is configured.'));
          }
          let created: ProcessSubmitReply;
          try {
            created = await submitProcessAI(episodeID, { provider_id: aiProvider.id }, controller.signal);
          } catch (error) {
            if (!isProviderConfigStaleError(error) || controller.signal.aborted) throw error;
            const refreshed = await refreshProvidersAfterConflict({ transcriptReady: true, signal: controller.signal });
            if (controller.signal.aborted || activeScope() !== scope) return;
            if (!refreshed.aiProvider || refreshed.aiProvider.id === aiProvider.id) throw error;
            aiProvider = refreshed.aiProvider;
            created = await submitProcessAI(episodeID, { provider_id: aiProvider.id }, controller.signal);
          }
          if (controller.signal.aborted || activeScope() !== scope) return;
          const nextJob = jobFromSubmitResponse(episodeID, created, 'EPISODE_AI_PIPELINE');
          updateSnapshot(rec, {
            starting: false,
            job: ['FAILED', 'STALE'].includes(nextJob.status)
              ? { ...nextJob, error_message: presentProcessingError(nextJob.error_message, text) }
              : nextJob,
          });
          onCreditsUpdated();
          return;
        }

        let { asrProfile, aiProvider } = await resolveProviders({ transcriptReady: false, signal: controller.signal });
        if (controller.signal.aborted || activeScope() !== scope) return;
        if (!asrProfile || !aiProvider) {
          throw new Error(text('当前云端没有可用的处理配置，请联系管理员检查。', 'No usable cloud processing configuration is available.'));
        }

        const confirmationID = rec.confirmationId || makeConfirmationID(episodeID);
        rec.confirmationId = confirmationID;
        const buildBody = (asrId: number, aiId: number, confId: string): ProcessSubmitBody => ({
          mode: 'faithful',
          include_ai: true,
          provider_id: aiId,
          asr_profile_id: asrId,
          confirm_asr: true,
          confirmation_id: confId,
        });

        let created: ProcessSubmitReply;
        try {
          created = await submitProcess(
            episodeID,
            buildBody(asrProfile.id, aiProvider.id, confirmationID),
            controller.signal,
          );
        } catch (error) {
          if (!isProviderConfigStaleError(error) || controller.signal.aborted) throw error;
          const refreshed = await refreshProvidersAfterConflict({ transcriptReady: false, signal: controller.signal });
          if (controller.signal.aborted || activeScope() !== scope) return;
          if (
            !refreshed.asrProfile
            || !refreshed.aiProvider
            || (refreshed.asrProfile.id === asrProfile.id && refreshed.aiProvider.id === aiProvider.id)
          ) {
            throw error;
          }
          const retryConfirmationID = refreshed.asrProfile.id === asrProfile.id
            ? confirmationID
            : makeConfirmationID(episodeID);
          rec.confirmationId = retryConfirmationID;
          asrProfile = refreshed.asrProfile;
          aiProvider = refreshed.aiProvider;
          created = await submitProcess(
            episodeID,
            buildBody(asrProfile.id, aiProvider.id, retryConfirmationID),
            controller.signal,
          );
        }
        if (controller.signal.aborted || activeScope() !== scope) return;
        rec.confirmationId = null;
        const nextJob = jobFromSubmitResponse(episodeID, created, 'ASR_EPISODE_TRANSCRIPTION');
        updateSnapshot(rec, {
          starting: false,
          job: ['FAILED', 'STALE'].includes(nextJob.status)
            ? { ...nextJob, error_message: presentProcessingError(nextJob.error_message, text) }
            : nextJob,
        });
        onCreditsUpdated();
      } catch (reason) {
        if (!controller.signal.aborted && activeScope() === scope) {
          const message = reason instanceof Error
            ? presentProcessingError(reason.message, text)
            : text('处理任务创建失败，请重试。', 'Failed to start cloud processing.');
          updateSnapshot(rec, {
            starting: false,
            job: failedProcessingJob(episodeID, message),
          });
        } else if (rec.snapshot.starting) {
          updateSnapshot(rec, { starting: false });
        }
      } finally {
        if (rec.submissionAbort === controller) {
          rec.submissionAbort = null;
        }
        if (rec.inFlightSubmission === submission) {
          rec.inFlightSubmission = null;
        }
      }
    })();

    rec.inFlightSubmission = submission;
    return submission;
  }

  function clear(): void {
    for (const rec of records.values()) {
      rec.probeEpoch += 1;
      rec.submissionAbort?.abort();
      rec.submissionAbort = null;
      rec.inFlightSubmission = null;
      rec.probePromise = null;
      rec.fallbackJobId = null;
      rec.consecutivePollErrors = 0;
      rec.snapshot = EMPTY_SNAPSHOT;
      rec.listeners.forEach(listener => listener());
    }
    records.clear();
  }

  return {
    getSnapshot,
    subscribe,
    probeInitialStatus,
    pollStep,
    markCompletedLoaded,
    request,
    clear,
  };
}

export const defaultEpisodeProcessingStore = createCloudEpisodeProcessingStore();

registerCloudScopeClearHandler(() => {
  defaultEpisodeProcessingStore.clear();
});
