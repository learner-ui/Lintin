import { cloudApi, requireCloudDevice } from '../cloud/cloud-client';
import {
  defaultCloudProviderConfig,
  effectiveAIProvider,
  isProviderConfigStaleError,
} from '../cloud/cloud-provider-config';
import { createEpisodeAnswerClient, type EpisodeAnswerBridge } from './episode-answer-client';
import { nativeEpisodeChatHistory } from './native-episode-chat-history';

type AnswerEvent = Parameters<Parameters<EpisodeAnswerBridge['addListener']>[1]>[0];
type AnswerListener = (event: AnswerEvent) => void;

const listeners = new Set<AnswerListener>();
const controllers = new Map<string, AbortController>();
const cancelledRequests = new Set<string>();

function sanitizeContext(conversationJSON: string): Array<{ role: 'user' | 'assistant'; content: string }> {
  try {
    const parsed: unknown = JSON.parse(conversationJSON);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is { role: unknown; content: unknown } => Boolean(item && typeof item === 'object'))
      .flatMap(item => {
        const role: 'user' | 'assistant' | null = item.role === 'user'
          ? 'user'
          : item.role === 'assistant'
            ? 'assistant'
            : null;
        const content = typeof item.content === 'string' ? item.content.trim().slice(0, 1200) : '';
        return role && content ? [{ role, content }] : [];
      })
      .slice(-8);
  } catch {
    return [];
  }
}

function emit(event: AnswerEvent) {
  listeners.forEach(listener => listener(event));
}

const bridge: EpisodeAnswerBridge = {
  async addListener(_name, listener) {
    listeners.add(listener);
    return {
      remove: async () => {
        listeners.delete(listener);
      },
    };
  },

  async answer(input) {
    const controller = new AbortController();
    controllers.set(input.requestID, controller);
    cancelledRequests.delete(input.requestID);
    const providerID = /^\d+$/.test(input.capabilityID) ? Number(input.capabilityID) : undefined;
    const context = sanitizeContext(input.conversationJSON);

    try {
      const sendAsk = (activeProviderID: number | undefined) => cloudApi<{
        question: string;
        answer: string;
        mode: string;
        citations?: unknown[];
        ai?: unknown;
      }>('/api/ask', {
        method: 'POST',
        signal: controller.signal,
        body: {
          episode_id: input.episodeID,
          question: input.question,
          ...(activeProviderID && Number.isSafeInteger(activeProviderID) && activeProviderID > 0 ? { provider_id: activeProviderID } : {}),
          context,
        },
      });
      let result: Awaited<ReturnType<typeof sendAsk>>;
      try {
        result = await sendAsk(providerID);
      } catch (error) {
        if (!isProviderConfigStaleError(error) || controller.signal.aborted) throw error;
        defaultCloudProviderConfig.invalidateAI();
        const refreshed = effectiveAIProvider(await defaultCloudProviderConfig.readAIProviders({ signal: controller.signal, force: true }));
        if (!refreshed || refreshed.id === providerID) throw error;
        result = await sendAsk(refreshed.id);
      }
      if (cancelledRequests.has(input.requestID) || controller.signal.aborted) {
        throw new DOMException('Cancelled', 'AbortError');
      }
      const citations = Array.isArray(result?.citations) ? result.citations : [];
      emit({
        episodeID: input.episodeID,
        requestID: input.requestID,
        type: 'sources',
        citationsJSON: JSON.stringify(citations),
      });
      emit({
        episodeID: input.episodeID,
        requestID: input.requestID,
        type: 'delta',
        text: typeof result?.answer === 'string' ? result.answer : '',
      });
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('pnlab:credits-updated'));
      }
      return {
        episodeID: input.episodeID,
        requestID: input.requestID,
        resultJSON: JSON.stringify(result),
      };
    } finally {
      if (controllers.get(input.requestID) === controller) {
        controllers.delete(input.requestID);
      }
      cancelledRequests.delete(input.requestID);
    }
  },

  async cancel({ requestID }) {
    cancelledRequests.add(requestID);
    controllers.get(requestID)?.abort();
    controllers.delete(requestID);
  },
};

export const nativeEpisodeAnswer = createEpisodeAnswerClient(
  bridge,
  nativeEpisodeChatHistory,
  requireCloudDevice,
);
