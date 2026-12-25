"use client";
import { usePublicBrowsing } from "../../../../features/accounts/session-context";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../../../../lib/api";
import { betaReadOnly } from "../../../../features/beta/beta-mode";
import { validateAIProviderSettingsList } from "../../../../lib/api-response-validators";
import type { AIProvider, EpisodeDetail } from "./episode-types";

type AITask = "knowledge" | "review";

type UseEpisodeAIActionsOptions = {
  episodeId: number;
  detail: EpisodeDetail | null;
  refreshDetail: () => Promise<EpisodeDetail | undefined>;
  text: (chinese: string, english: string) => string;
  notify: (message: string) => void;
  notifyError: (message: string) => void;
};

function activeProvider(providers: AIProvider[]) {
  return providers.find((provider) => provider.is_active
    && provider.enabled
    && provider.has_api_key
    && Boolean(provider.model));
}

function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === "AbortError";
}

export function useEpisodeAIActions({
  episodeId,
  detail,
  refreshDetail,
  text,
  notify,
  notifyError,
}: UseEpisodeAIActionsOptions) {
  const guest = usePublicBrowsing();
  const [providers, setProviders] = useState<AIProvider[]>([]);
  const [providersLoaded, setProvidersLoaded] = useState(false);
  const [providerId, setProviderId] = useState<number | null>(null);
  const [busy, setBusy] = useState<AITask | null>(null);
  const activeEpisodeIdRef = useRef(episodeId);
  const requestVersionRef = useRef(0);
  const requestControllersRef = useRef(new Set<AbortController>());

  useLayoutEffect(() => {
    activeEpisodeIdRef.current = episodeId;
  }, [episodeId]);

  const reconcileProviders = useCallback((nextProviders: AIProvider[]) => {
    setProviders(nextProviders);
    const active = activeProvider(nextProviders);
    setProviderId(active?.id ?? null);
    return active;
  }, []);

  const refreshProviders = useCallback(async (signal?: AbortSignal): Promise<AIProvider | undefined> => {
    if (betaReadOnly || guest) return undefined;
    const requestVersion = requestVersionRef.current + 1;
    requestVersionRef.current = requestVersion;
    const nextProviders = await api<AIProvider[]>(
      "/api/ai/providers",
      { signal },
      validateAIProviderSettingsList,
    );
    if (signal?.aborted || requestVersionRef.current !== requestVersion || activeEpisodeIdRef.current !== episodeId) return undefined;
    setProvidersLoaded(true);
    return reconcileProviders(nextProviders);
  }, [episodeId, reconcileProviders, guest]);

  useEffect(() => {
    const refresh = () => { void refreshProviders().catch(() => undefined); };
    const refreshWhenVisible = () => { if (document.visibilityState === "visible") refresh(); };
    const refreshFromSettings = (event: StorageEvent) => {
      if (event.key === "pnlab-ai-settings-revision") refresh();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("storage", refreshFromSettings);
    window.addEventListener("pnlab-ai-settings-updated", refresh);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("storage", refreshFromSettings);
      window.removeEventListener("pnlab-ai-settings-updated", refresh);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [refreshProviders]);

  useEffect(() => () => {
    for (const controller of requestControllersRef.current) controller.abort();
    requestControllersRef.current.clear();
  }, [episodeId]);

  const generate = useCallback(async (task: AITask) => {
    if (!detail || detail.episode.id !== episodeId || busy) return;
    const isRegeneration = task === "knowledge" && Boolean(detail.ai.knowledge);
    const controller = new AbortController();
    requestControllersRef.current.add(controller);
    setBusy(task);
    try {
      const selectedProvider = await refreshProviders(controller.signal);
      if (controller.signal.aborted || activeEpisodeIdRef.current !== episodeId) return;
      if (!selectedProvider?.enabled || !selectedProvider.has_api_key) {
        notifyError(text("请先在“设置”中保存并启用模型接口。", "Configure and enable an AI provider in Settings first."));
        return;
      }
      const providerLabel = `${selectedProvider.provider_name} · ${selectedProvider.model}`;
      notify(task === "knowledge" ? (isRegeneration
        ? text(`正在使用 ${providerLabel} 重新生成；现有结果会保留到新结果成功返回。`, `Regenerating with ${providerLabel}. The current result stays visible until the new result succeeds.`)
        : text(`正在把本集完整忠实审校稿发送给 ${providerLabel}；原稿不会被修改。`, `The complete faithful transcript is being sent to ${providerLabel}. The source will not be modified.`))
        : text("正在发送本机筛选的高风险片段；整份逐字稿不会用于风险审校，原稿也不会被修改。", "Locally selected high-risk snippets are being sent. Transcript review does not send the full transcript or modify the source."));
      await api(`/api/episodes/${episodeId}/ai`, {
        method: "POST",
        body: JSON.stringify({ task, provider_id: selectedProvider.id }),
        signal: controller.signal,
      });
      if (controller.signal.aborted || activeEpisodeIdRef.current !== episodeId) return;
      await refreshDetail();
      if (controller.signal.aborted || activeEpisodeIdRef.current !== episodeId) return;
      notify(task === "knowledge" ? (isRegeneration
        ? text(`已使用 ${providerLabel} 重新生成；上一次运行记录仍保留。`, `Regenerated with ${providerLabel}. The previous run remains archived.`)
        : text("AI 知识内容已生成并单独留档。", "AI knowledge content was generated and separately archived."))
        : text("AI 风险复核已完成；结果仅供审校，不会覆盖忠实稿。", "AI risk review completed; it is advisory and did not overwrite the faithful transcript."));
    } catch (error) {
      if (!controller.signal.aborted && !isAbortError(error)) {
        notifyError(error instanceof Error ? error.message : text("AI 任务失败", "AI task failed"));
      }
      if (controller.signal.aborted || isAbortError(error) || activeEpisodeIdRef.current !== episodeId) return;
    } finally {
      setBusy(null);
      requestControllersRef.current.delete(controller);
    }
  }, [busy, detail, episodeId, notify, notifyError, refreshDetail, refreshProviders, text]);

  const effectiveProviders = providersLoaded ? providers : detail?.ai.settings.providers || [];
  const effectiveProviderId = providerId ?? activeProvider(effectiveProviders)?.id ?? null;

  return {
    activeProvider: effectiveProviders.find((provider) => provider.id === effectiveProviderId) || null,
    busy,
    generate,
    providerId: effectiveProviderId,
    providers: effectiveProviders,
    reconcileProviders,
    refreshProviders,
  };
}
