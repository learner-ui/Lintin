import { useMemo } from 'react';
import type { EpisodeTranslationPorts } from '../../../../web/app/dashboard/episodes/[id]/use-episode-translation-state';
import { currentModel, nativeKnowledge, nativeTranslation } from './native-knowledge';

/** Resolve the same Settings service as chat/AI at the moment Translate is pressed. */
export function useDeviceTranslationPorts(client = nativeTranslation, models = nativeKnowledge.models) {
  return useMemo<EpisodeTranslationPorts>(() => ({
    list: (episodeId, signal) => client.list(episodeId, signal),
    authorize: async (_languageCode, signal) => (await currentModel(signal, models)).capabilityID,
    translate: (episodeId, languageCode, capabilityID, signal) => client.translate(episodeId, languageCode, capabilityID, signal),
  }), [client, models]);
}
