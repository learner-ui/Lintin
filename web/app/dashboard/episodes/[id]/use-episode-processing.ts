"use client";
import { usePublicBrowsing } from "../../../../features/accounts/session-context";
import { useRequireMember } from "../../../../features/accounts/member-action";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../../../lib/api";
import { betaReadOnly } from "../../../../features/beta/beta-mode";
import { presentProcessingError } from "./episode-processing-errors";
import { adaptiveProcessingPollDelayMs, startVisibilityAwarePoll } from "./episode-processing-poll";
import {
  createdProcessingJob,
  createWebProviderConfigCache,
  effectiveAIProvider,
  effectiveASRProfile,
  isStaleProviderConflict,
  type CreatedProcessingPayload,
} from "./episode-provider-config-cache";
import {
  validateAIProviderSettingsList,
  validateASRProviderSettingsList,
  validateEpisodeDetailResponse,
  validateNullableProcessingJobResponse,
  validateProcessingJobResponse,
} from "../../../../lib/api-response-validators";
import type { AIProvider, ASRProfile, EpisodeDetail, ProcessingJob } from "./episode-types";

const webProviderConfigCache = createWebProviderConfigCache({
  fetchASR: () => api<ASRProfile[]>("/api/asr/providers", undefined, validateASRProviderSettingsList),
  fetchAI: () => api<AIProvider[]>("/api/ai/providers", undefined, validateAIProviderSettingsList),
});

type EpisodeText = (zh: string, en: string) => string;

function optimisticProcessingJob(
  episodeId: number,
  jobId: string,
  defaultKind: string,
  created?: CreatedProcessingPayload,
): ProcessingJob {
  return createdProcessingJob(episodeId, created ?? { job_id: jobId }, defaultKind);
}

function failedProcessingJob(episodeId: number, message: string): ProcessingJob {
  return {
    ...optimisticProcessingJob(episodeId, `failed-${episodeId}`, "ASR_EPISODE_TRANSCRIPTION"),
    status: "FAILED",
    stage: "failed",
    activity: "failed",
    error_message: message,
  };
}

type ProcessingIntent = {
  mode: "draft" | "faithful";
  includeAI: boolean;
};

type UseEpisodeProcessingOptions = {
  episodeId: number;
  text: EpisodeText;
  onEpisodeUpdated: (detail: EpisodeDetail) => void;
  onError: (message: string) => void;
  onNoticeDismiss: () => void;
};

export function useEpisodeProcessing({
  episodeId,
  text,
  onEpisodeUpdated,
  onError,
  onNoticeDismiss,
}: UseEpisodeProcessingOptions) {
  const guest = usePublicBrowsing();
  const requireMember = useRequireMember();
  const [job, setJob] = useState<ProcessingJob | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [intent, setIntent] = useState<ProcessingIntent>({ mode: "draft", includeAI: false });
  const [asrProfile, setASRProfile] = useState<ASRProfile | null>(null);
  const [aiProvider, setAIProvider] = useState<AIProvider | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const confirmationIdRef = useRef<string | null>(null);
  const inFlightRef = useRef(false);
  const planRequestRef = useRef(0);
  const jobRequestRef = useRef(0);
  const mutationRef = useRef<AbortController | null>(null);
  const autoStartRef = useRef(false);
  const [loadedJobKey, setLoadedJobKey] = useState("");

  useEffect(() => () => {
    mutationRef.current?.abort();
    planRequestRef.current += 1;
    jobRequestRef.current += 1;
  }, [episodeId]);

  const closeConfirmation = useCallback(() => {
    if (inFlightRef.current || autoStartRef.current) return;
    setConfirmOpen(false);
    setError("");
    planRequestRef.current += 1;
    setPlanLoading(false);
    confirmationIdRef.current = null;
    window.requestAnimationFrame(() => triggerRef.current?.focus());
  }, []);

  const requestConfirmation = useCallback((trigger: HTMLButtonElement, mode: ProcessingIntent["mode"], includeAI: boolean) => {
    if (!requireMember() || inFlightRef.current || autoStartRef.current) return;
    triggerRef.current = trigger;
    confirmationIdRef.current = null;
    inFlightRef.current = false;
    setIntent({ mode, includeAI });
    setError("");
    setASRProfile(null);
    setAIProvider(null);
    autoStartRef.current = true;
    setStarting(true);
    setConfirmOpen(false);
    setPlanLoading(true);
    const requestId = planRequestRef.current + 1;
    planRequestRef.current = requestId;
    Promise.all([
      webProviderConfigCache.readASR(),
      webProviderConfigCache.readAI(),
    ])
      .then(([profiles, providers]) => {
        if (planRequestRef.current !== requestId) return;
        const selectedASR = effectiveASRProfile(profiles.filter((profile) => profile.active_for_tasks.includes("episode_processing")));
        const selectedAI = effectiveAIProvider(providers.filter((provider) => provider.is_active));
        setASRProfile(selectedASR);
        setAIProvider(selectedAI);
        if (!selectedASR || (includeAI && !selectedAI)) {
          autoStartRef.current = false;
          setStarting(false);
          setJob(failedProcessingJob(episodeId, text("当前没有可用的处理配置，请先检查 Developer 设置。", "No usable processing configuration is available. Check Developer settings.")));
        }
      })
      .catch((requestError) => {
        if (planRequestRef.current !== requestId) return;
        autoStartRef.current = false;
        setStarting(false);
        const message = requestError instanceof Error
          ? requestError.message
          : text("无法读取 Developer 处理配置", "Could not load the Developer processing configuration");
        setJob(failedProcessingJob(episodeId, message));
      })
      .finally(() => {
        if (planRequestRef.current === requestId) setPlanLoading(false);
      });
  }, [episodeId, text, requireMember]);

  useEffect(() => {
    if (betaReadOnly || guest) return;
    webProviderConfigCache.warm();
    const controller = new AbortController();
    const requestId = jobRequestRef.current;
    const frame = window.requestAnimationFrame(() => {
      api<ProcessingJob | null>(
        `/api/episodes/${episodeId}/processing`,
        { signal: controller.signal },
        validateNullableProcessingJobResponse,
      )
        .then((nextJob) => {
          if (controller.signal.aborted || requestId !== jobRequestRef.current) return;
          // Initial detail loading already reads completed artifacts. A historic
          // success is not a newly completed job and must not fetch it again.
          // Jobs observed running (or explicitly submitted below) still refresh
          // detail when their subsequent poll first reports success.
          if (nextJob?.status === "SUCCEEDED") setLoadedJobKey(`${nextJob.job_id}:${nextJob.finished_at || ""}`);
          setJob(nextJob);
        })
        .catch((requestError: Error) => {
          if (!controller.signal.aborted && requestId === jobRequestRef.current) onError(requestError.message);
        });
    });
    return () => {
      controller.abort();
      window.cancelAnimationFrame(frame);
    };
  }, [episodeId, onError, guest]);

  const jobId = job?.job_id;
  const jobStatus = job?.status;
  const pollingJobId = jobStatus && ["PENDING", "RUNNING"].includes(jobStatus) ? jobId : null;
  const completedJobKey = jobStatus === "SUCCEEDED" ? `${jobId}:${job?.finished_at || ""}` : "";
  const completing = Boolean(completedJobKey && completedJobKey !== loadedJobKey);

  useEffect(() => {
    if (!pollingJobId) return;
    const controller = new AbortController();
    let pendingPolls = 0;
    let latestStatus: ProcessingJob["status"] | undefined = jobStatus;
    const stopPolling = startVisibilityAwarePoll({
      aborted: () => controller.signal.aborted,
      getDelayMs: (elapsedMs) => adaptiveProcessingPollDelayMs(elapsedMs, pendingPolls, latestStatus),
      step: async () => {
        let again = true;
        try {
          const next = await api<ProcessingJob>(
            `/api/jobs/${pollingJobId}`,
            { signal: controller.signal },
            validateProcessingJobResponse,
          );
          if (controller.signal.aborted) return false;
          latestStatus = next.status;
          if (next.status === "PENDING") pendingPolls += 1;
          setJob(next);
          again = ["PENDING", "RUNNING"].includes(next.status);
          if (["FAILED", "STALE"].includes(next.status)) onError(presentProcessingError(next.error_message, text));
        } catch (pollError) {
          if (!controller.signal.aborted) onError(pollError instanceof Error ? pollError.message : text("无法读取处理进度", "Could not load processing progress"));
        }
        return again;
      },
    });
    return () => { controller.abort(); stopPolling(); };
  }, [episodeId, pollingJobId, onError, text]);

  useEffect(() => {
    if (!completing) return;
    const controller = new AbortController();
    api<EpisodeDetail>(
      `/api/episodes/${episodeId}?include_related=false`,
      { signal: controller.signal },
      validateEpisodeDetailResponse,
    ).then((nextDetail) => {
      if (controller.signal.aborted) return;
      onEpisodeUpdated(nextDetail);
      setLoadedJobKey(completedJobKey);
      onNoticeDismiss();
    }).catch((requestError: Error) => {
      if (!controller.signal.aborted) onError(requestError.message);
    });
    return () => controller.abort();
  }, [completedJobKey, completing, episodeId, onEpisodeUpdated, onError, onNoticeDismiss]);

  const confirm = useCallback(async () => {
    if (!asrProfile || (intent.includeAI && !aiProvider) || inFlightRef.current) return;
    inFlightRef.current = true;
    const controller = new AbortController();
    mutationRef.current = controller;
    jobRequestRef.current += 1;
    setSubmitting(true);
    setError("");
    const confirmationId = confirmationIdRef.current || `episode-${episodeId}-${crypto.randomUUID()}`;
    confirmationIdRef.current = confirmationId;
    try {
      const submitOnce = (asrProfile: ASRProfile, aiProvider: AIProvider | null, confId: string) =>
        api<CreatedProcessingPayload>(`/api/episodes/${episodeId}/process`, {
          method: "POST",
          signal: controller.signal,
          body: JSON.stringify({
            mode: intent.mode,
            include_ai: intent.includeAI,
            provider_id: intent.includeAI ? aiProvider?.id : null,
            asr_profile_id: asrProfile.id,
            confirm_asr: true,
            confirmation_id: confId,
          }),
        });
      let created: CreatedProcessingPayload;
      try {
        created = await submitOnce(asrProfile, aiProvider, confirmationId);
      } catch (firstError) {
        if (!isStaleProviderConflict(firstError) || controller.signal.aborted) throw firstError;
        webProviderConfigCache.invalidate();
        const [freshASR, freshAI] = await Promise.all([
          webProviderConfigCache.readASR(true),
          webProviderConfigCache.readAI(true),
        ]);
        const nextASR = effectiveASRProfile(freshASR);
        const nextAI = effectiveAIProvider(freshAI);
        if (!nextASR || (intent.includeAI && !nextAI)) throw firstError;
        const retryConf = nextASR.id === asrProfile.id
          ? confirmationId
          : `episode-${episodeId}-${crypto.randomUUID()}`;
        confirmationIdRef.current = retryConf;
        setASRProfile(nextASR);
        setAIProvider(nextAI);
        created = await submitOnce(nextASR, nextAI, retryConf);
      }
      if (controller.signal.aborted) return;
      setJob(optimisticProcessingJob(episodeId, created.job_id, "ASR_EPISODE_TRANSCRIPTION", created));
      confirmationIdRef.current = null;
      setConfirmOpen(false);
      onNoticeDismiss();
    } catch (requestError) {
      if (!controller.signal.aborted) {
        const message = requestError instanceof Error ? requestError.message : text("任务创建失败", "Failed to create job");
        setJob(failedProcessingJob(episodeId, message));
      }
    } finally {
      inFlightRef.current = false;
      setStarting(false);
      if (!controller.signal.aborted) setSubmitting(false);
    }
  }, [aiProvider, asrProfile, episodeId, intent, onNoticeDismiss, text]);

  useEffect(() => {
    if (!autoStartRef.current || planLoading) return;
    if (!asrProfile || (intent.includeAI && !aiProvider)) {
      autoStartRef.current = false;
      return;
    }
    // Only the latest committed plan may submit. Unmount or a plan change
    // invalidates this pending handoff before it can start a request.
    let active = true;
    queueMicrotask(() => {
      if (!active || !autoStartRef.current) return;
      autoStartRef.current = false;
      void confirm();
    });
    return () => { active = false; };
  }, [aiProvider, asrProfile, confirm, episodeId, intent.includeAI, planLoading, text]);

  const retryAI = useCallback(async (trigger: HTMLButtonElement) => {
    if (inFlightRef.current) return;
    triggerRef.current = trigger;
    inFlightRef.current = true;
    const controller = new AbortController();
    mutationRef.current = controller;
    jobRequestRef.current += 1;
    setStarting(true);
    setSubmitting(true);
    setError("");
    try {
      const providers = await webProviderConfigCache.readAI();
      let current = effectiveAIProvider(providers);
      if (!current) {
        throw new Error(text(
          "当前没有可用的 AI 模型，请先检查 Developer 设置。",
          "No usable AI model is configured. Check Developer settings first.",
        ));
      }
      let created: CreatedProcessingPayload;
      try {
        created = await api<CreatedProcessingPayload>(`/api/episodes/${episodeId}/process-ai`, {
          method: "POST",
          signal: controller.signal,
          body: JSON.stringify({ provider_id: current.id }),
        });
      } catch (firstError) {
        if (!isStaleProviderConflict(firstError) || controller.signal.aborted) throw firstError;
        webProviderConfigCache.invalidate();
        current = effectiveAIProvider(await webProviderConfigCache.readAI(true));
        if (!current) throw firstError;
        created = await api<CreatedProcessingPayload>(`/api/episodes/${episodeId}/process-ai`, {
          method: "POST",
          signal: controller.signal,
          body: JSON.stringify({ provider_id: current.id }),
        });
      }
      if (controller.signal.aborted) return;
      setJob(optimisticProcessingJob(episodeId, created.job_id, "EPISODE_AI_PIPELINE", created));
      onNoticeDismiss();
    } catch (requestError) {
      if (!controller.signal.aborted) {
        const message = requestError instanceof Error
          ? requestError.message
          : text("AI 任务创建失败", "Failed to create the AI task");
        setJob(failedProcessingJob(episodeId, message));
      }
    } finally {
      inFlightRef.current = false;
      setStarting(false);
      if (!controller.signal.aborted) setSubmitting(false);
    }
  }, [episodeId, onNoticeDismiss, text]);

  return {
    job,
    starting,
    completing,
    requestConfirmation,
    retryAI,
    confirmation: {
      open: confirmOpen,
      asrProfile,
      aiProvider,
      loading: planLoading,
      busy: submitting,
      error,
      includeAI: intent.includeAI,
      cancel: closeConfirmation,
      confirm,
    },
  };
}
