"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../../../lib/api";
import { validateSummaryPreviewResponse } from "../../../../lib/api-response-validators";
import type { AIProvider, EpisodeDetail, SummaryPreview } from "./episode-types";

type EpisodeText = (chinese: string, english: string) => string;

type UseEpisodeSummaryPreviewOptions = {
  episodeId: number;
  detail: EpisodeDetail | null;
  provider: AIProvider | null;
  text: EpisodeText;
  notify: (message: string) => void;
  notifyError: (message: string) => void;
};

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

export function useEpisodeSummaryPreview({
  episodeId,
  detail,
  provider,
  text,
  notify,
  notifyError,
}: UseEpisodeSummaryPreviewOptions) {
  const [preview, setPreview] = useState<SummaryPreview | null>(null);
  const [previewEpisodeId, setPreviewEpisodeId] = useState<number | null>(null);
  const [busyEpisodeId, setBusyEpisodeId] = useState<number | null>(null);
  const activeEpisodeIdRef = useRef(episodeId);
  const requestVersionRef = useRef(0);
  const requestControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    activeEpisodeIdRef.current = episodeId;
    requestControllerRef.current?.abort();
    requestControllerRef.current = null;
  }, [episodeId]);

  useEffect(() => () => {
    requestControllerRef.current?.abort();
    requestControllerRef.current = null;
  }, []);

  const generate = useCallback(async () => {
    if (!detail || detail.episode.id !== episodeId || !provider || busyEpisodeId === episodeId) return;
    requestControllerRef.current?.abort();
    const controller = new AbortController();
    requestControllerRef.current = controller;
    const requestVersion = requestVersionRef.current + 1;
    requestVersionRef.current = requestVersion;
    setBusyEpisodeId(episodeId);
    try {
      const result = await api<SummaryPreview>(
        `/api/episodes/${episodeId}/summary-preview`,
        {
          method: "POST",
          body: JSON.stringify({ provider_id: provider.id }),
          signal: controller.signal,
        },
        validateSummaryPreviewResponse,
      );
      if (
        controller.signal.aborted
        || requestVersionRef.current !== requestVersion
        || activeEpisodeIdRef.current !== episodeId
      ) return;
      setPreviewEpisodeId(episodeId);
      setPreview(result);
      notify(text("候选摘要已生成，当前 Summary 未替换。", "Candidate summary generated; the current Summary was not replaced."));
    } catch (error) {
      if (!controller.signal.aborted && !isAbortError(error)) {
        notifyError(error instanceof Error ? error.message : text("候选摘要生成失败", "Candidate summary failed"));
      }
    } finally {
      if (requestVersionRef.current === requestVersion) {
        setBusyEpisodeId(null);
        requestControllerRef.current = null;
      }
    }
  }, [busyEpisodeId, detail, episodeId, notify, notifyError, provider, text]);

  const clear = useCallback(() => {
    setPreviewEpisodeId(null);
    setPreview(null);
  }, []);

  return {
    preview: previewEpisodeId === episodeId ? preview : null,
    busy: busyEpisodeId === episodeId,
    generate,
    clear,
  };
}
