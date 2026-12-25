"use client";
import { usePublicBrowsing } from "../../../../features/accounts/session-context";

import { useMemo } from "react";
import { api } from "../../../../lib/api";
import {
  validateEpisodeTranslationList,
  validateEpisodeTranslationResponse,
} from "../../../../lib/api-response-validators";
import type { EpisodeTranslationRun } from "./episode-types";
import {
  useEpisodeTranslationState,
  type EpisodeTranslationPorts,
  type EpisodeTranslationStateOptions,
} from "./use-episode-translation-state";

function httpTranslationPorts(aiProviderId: number | null, guest: boolean, hasSampleContent: boolean): EpisodeTranslationPorts {
  return {
    list: (episodeId, signal) => guest && !hasSampleContent ? Promise.resolve([]) : api<EpisodeTranslationRun[]>(
      guest ? `/api/public/episodes/${episodeId}/translations` : `/api/episodes/${episodeId}/translations`,
      { signal },
      validateEpisodeTranslationList,
    ),
    authorize: () => aiProviderId ? String(aiProviderId) : null,
    translate: (episodeId, languageCode, provider, signal) => api<EpisodeTranslationRun>(
      `/api/episodes/${episodeId}/translations`,
      {
        method: "POST",
        body: JSON.stringify({ language_code: languageCode, provider_id: Number(provider) }),
        signal,
      },
      validateEpisodeTranslationResponse,
    ),
  };
}

/** Web binding: the selected Developer LLM over the same-origin translation API. */
export function useEpisodeTranslations({
  aiProviderId,
  ...options
}: Omit<EpisodeTranslationStateOptions, "ports"> & { aiProviderId: number | null }) {
  const guest = usePublicBrowsing();
  const hasSampleContent = options.sentences.length > 0;
  const ports = useMemo(() => httpTranslationPorts(aiProviderId, guest, hasSampleContent), [aiProviderId, guest, hasSampleContent]);
  return useEpisodeTranslationState({ ...options, ports });
}
