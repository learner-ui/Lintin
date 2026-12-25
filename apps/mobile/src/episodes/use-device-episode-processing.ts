import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import type { useEpisodeASR } from '../asr/use-episode-asr';
import { activeCloudScope } from '../cloud/cloud-client';
import {
  fetchCloudEpisodeDetail,
  invalidateCloudEpisodeDetailAfterMutation,
} from '../cloud/cloud-episode-detail';
import { warmCloudProviderConfig } from '../cloud/cloud-provider-config';
import { invalidateEpisodeTranslationsCache } from '../knowledge/native-knowledge';
import type { useEpisodeKnowledge } from '../knowledge/use-episode-knowledge';
import { recordUnlockedEpisodeDetail } from '../library/native-library';
import { patchCachedPodcastEpisodeReady } from '../podcasts/native-podcast-catalog';
import {
  defaultEpisodeProcessingStore,
  startMobileVisibilityAwarePoll,
} from './cloud-episode-processing-store';
import { evictEpisodeRamCaches } from './episode-ram-caches';

export function useDeviceEpisodeProcessing(
  episodeID: number,
  asr: ReturnType<typeof useEpisodeASR>,
  knowledge: ReturnType<typeof useEpisodeKnowledge>,
) {
  const { text } = useLanguage();
  const subscribe = useCallback(
    (listener: () => void) => defaultEpisodeProcessingStore.subscribe(episodeID, listener),
    [episodeID],
  );
  const getSnapshot = useCallback(
    () => defaultEpisodeProcessingStore.getSnapshot(episodeID),
    [episodeID],
  );
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const refreshASR = useRef(asr.refresh);
  const refreshKnowledge = useRef(knowledge.refresh);
  refreshASR.current = asr.refresh;
  refreshKnowledge.current = knowledge.refresh;

  const isLocked = Boolean(asr.access?.locked);
  const hasPublishedWorkspace = Boolean(knowledge.document && (asr.state?.transcript || asr.episode?.workspaceReady));

  useEffect(() => {
    if (!isLocked && !hasPublishedWorkspace) {
      warmCloudProviderConfig();
    }
  }, [episodeID, isLocked, hasPublishedWorkspace]);

  useEffect(() => {
    const controller = new AbortController();
    void defaultEpisodeProcessingStore.probeInitialStatus(episodeID, controller.signal);
    return () => {
      controller.abort();
    };
  }, [episodeID]);

  const { job, starting, loadedJobKey } = snapshot;
  const jobID = job?.job_id;
  const jobStatus = job?.status;
  const pollingJobID = jobStatus && ['PENDING', 'RUNNING'].includes(jobStatus) ? jobID : null;
  const completedJobKey = jobStatus === 'SUCCEEDED' && jobID ? `${jobID}:${job?.finished_at || ''}` : '';
  const completing = Boolean(!hasPublishedWorkspace && completedJobKey && completedJobKey !== loadedJobKey);
  const completingLoadKeyRef = useRef('');

  useEffect(() => {
    if (hasPublishedWorkspace && completedJobKey && completedJobKey !== loadedJobKey) {
      defaultEpisodeProcessingStore.markCompletedLoaded(episodeID, completedJobKey);
    }
  }, [completedJobKey, episodeID, hasPublishedWorkspace, loadedJobKey]);

  useEffect(() => {
    if (!pollingJobID) return;
    const controller = new AbortController();
    const stopPoll = startMobileVisibilityAwarePoll({
      aborted: () => controller.signal.aborted,
      isPending: () => defaultEpisodeProcessingStore.getSnapshot(episodeID).job?.status === 'PENDING',
      step: signal => defaultEpisodeProcessingStore.pollStep(episodeID, pollingJobID, text, signal),
    });
    return () => {
      controller.abort();
      stopPoll();
    };
  }, [episodeID, pollingJobID, text]);

  useEffect(() => {
    if (!completing) {
      completingLoadKeyRef.current = '';
      return;
    }
    const loadKey = `${episodeID}:${completedJobKey}`;
    if (completingLoadKeyRef.current === loadKey) return;
    completingLoadKeyRef.current = loadKey;

    invalidateCloudEpisodeDetailAfterMutation(episodeID);
    invalidateEpisodeTranslationsCache(episodeID);
    evictEpisodeRamCaches(activeCloudScope() ?? 'local', episodeID);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('pnlab:credits-updated'));
    }

    let cancelled = false;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    void fetchCloudEpisodeDetail(episodeID)
      .then(detail => {
        recordUnlockedEpisodeDetail(episodeID, detail);
        patchCachedPodcastEpisodeReady(Number(detail.episode?.podcast_id ?? 0), episodeID);
        if (cancelled) return;
        refreshASR.current({ keepDetailCache: true });
        refreshKnowledge.current({ keepDetailCache: true });
        const ready = Boolean(detail.quality?.workspace_ready || detail.ai?.knowledge);
        if (!ready) {
          defaultEpisodeProcessingStore.markCompletedLoaded(episodeID, completedJobKey);
        } else {
          settleTimer = setTimeout(() => {
            defaultEpisodeProcessingStore.markCompletedLoaded(episodeID, completedJobKey);
          }, 3000);
        }
      })
      .catch(() => {
        if (cancelled) return;
        completingLoadKeyRef.current = '';
        refreshASR.current();
        refreshKnowledge.current();
        defaultEpisodeProcessingStore.markCompletedLoaded(episodeID, completedJobKey);
      });
    return () => {
      cancelled = true;
      if (settleTimer !== undefined) clearTimeout(settleTimer);
    };
  }, [completedJobKey, completing, episodeID]);

  const transcriptReady = Boolean(asr.state?.transcript);
  const request = useCallback(
    () => defaultEpisodeProcessingStore.request(episodeID, { transcriptReady, text }),
    [episodeID, text, transcriptReady],
  );

  return { job, starting, completing, request };
}
