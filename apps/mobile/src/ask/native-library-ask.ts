import { createAskQuerySessions } from '../../../../web/app/dashboard/ask/ask-query-sessions';
import { isGuideAnswer, type AIRun, type AskAnswer } from '../../../../web/app/dashboard/ask/ask-types';
import { activeCloudCacheScope, activeCloudOrigin, cloudApi, cloudShareItem, requireCloudDevice } from '../cloud/cloud-client';
import {
  defaultCloudProviderConfig,
  effectiveAIProvider,
  isProviderConfigStaleError,
} from '../cloud/cloud-provider-config';
import {
  createCloudSwrStore,
  DEFAULT_FRESH_TTL_MS,
  registerCloudScopeClearHandler,
} from '../cloud/cloud-persistent-cache';
import { createLibraryAskClient, type LibraryAskBridge } from './library-ask-client';

type CloudRunDetail = AIRun & {
  provider_name?: string;
  api_mode?: string;
  model?: string;
  reasoning_effort?: string;
  prompt_version?: string;
  latency_ms?: number;
  citations?: unknown[];
  output?: unknown;
};

const controllers = new Map<string, AbortController>();
const cancelledRequests = new Set<string>();

function runOutputText(output: unknown): string | null {
  if (typeof output === 'string') return output;
  if (output && typeof output === 'object' && typeof (output as { answer?: unknown }).answer === 'string') {
    return (output as { answer: string }).answer;
  }
  return null;
}

function mapRunToAskAnswer(run: CloudRunDetail): AskAnswer | null {
  if (run.task !== 'ask' || run.status !== 'SUCCEEDED') return null;
  const answer = runOutputText(run.output);
  if (answer == null || typeof run.question !== 'string') return null;
  return {
    question: run.question,
    answer,
    citations: Array.isArray(run.citations) ? (run.citations as AskAnswer['citations']) : [],
    mode: isGuideAnswer(null, run.prompt_version) ? 'ai-podcast-guide' : 'saved',
    ai: {
      run_id: run.id,
      provider: String(run.provider_name ?? ''),
      model: String(run.model ?? ''),
      api_mode: String(run.api_mode ?? ''),
      reasoning_effort: String(run.reasoning_effort ?? ''),
      latency_ms: Number(run.latency_ms ?? 0),
    },
  };
}

const askHistoryStore = createCloudSwrStore<AIRun[]>({
  namespace: 'ask-history',
  readScope: activeCloudCacheScope,
  freshTtlMs: DEFAULT_FRESH_TTL_MS,
  maxMemoryEntries: 2,
  maxPersistentEntries: 1,
  maxEntryChars: 180_000,
  fetcher: async () => {
    const runs = await cloudApi<AIRun[]>('/api/ai/runs?limit=200');
    return (Array.isArray(runs) ? runs : []).filter(item => item && item.task === 'ask');
  },
});

const askSavedStore = createCloudSwrStore<AskAnswer | null>({
  namespace: 'ask-saved',
  readScope: activeCloudCacheScope,
  freshTtlMs: DEFAULT_FRESH_TTL_MS,
  maxMemoryEntries: 32,
  maxPersistentEntries: 20,
  maxEntryChars: 120_000,
  fetcher: async id => {
    const run = await cloudApi<CloudRunDetail>(`/api/ai/runs/${encodeURIComponent(id)}`);
    return mapRunToAskAnswer(run);
  },
});

function clearLibraryAskMemory(options?: { memoryOnly?: boolean }): void {
  askHistoryStore.clear(options);
  askSavedStore.clear(options);
}

registerCloudScopeClearHandler(() => {
  clearLibraryAskMemory({ memoryOnly: true });
});

export function clearLibraryAskCache(options?: { memoryOnly?: boolean }): void {
  clearLibraryAskMemory(options);
}

export function warmAskHistory(): void {
  askHistoryStore.warm('all');
}

export function warmSavedAsk(id: string): void {
  if (!id || !id.trim()) return;
  askSavedStore.warm(id.trim());
}

const bridge: LibraryAskBridge = {
  async answer({ requestID, question, capabilityID }) {
    const controller = new AbortController();
    controllers.set(requestID, controller);
    cancelledRequests.delete(requestID);
    const providerID = /^\d+$/.test(capabilityID) ? Number(capabilityID) : undefined;
    try {
      const sendAsk = (activeProviderID: number | undefined) => cloudApi<AskAnswer>('/api/ask', {
        method: 'POST',
        signal: controller.signal,
        body: {
          question,
          limit: 8,
          ...(activeProviderID && Number.isSafeInteger(activeProviderID) && activeProviderID > 0 ? { provider_id: activeProviderID } : {}),
          context: [],
        },
      });
      let result: AskAnswer;
      try {
        result = await sendAsk(providerID);
      } catch (error) {
        if (!isProviderConfigStaleError(error) || controller.signal.aborted) throw error;
        defaultCloudProviderConfig.invalidateAI();
        const refreshed = effectiveAIProvider(await defaultCloudProviderConfig.readAIProviders({ signal: controller.signal, force: true }));
        if (!refreshed || refreshed.id === providerID) throw error;
        result = await sendAsk(refreshed.id);
      }
      if (cancelledRequests.has(requestID) || controller.signal.aborted) {
        throw new DOMException('Cancelled', 'AbortError');
      }
      askHistoryStore.invalidate('all');
      if (result?.ai?.run_id) {
        askSavedStore.write(result.ai.run_id, result);
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('pnlab:credits-updated'));
      }
      return {
        requestID,
        result,
      };
    } finally {
      if (controllers.get(requestID) === controller) {
        controllers.delete(requestID);
      }
      cancelledRequests.delete(requestID);
    }
  },

  async cancel({ requestID }) {
    cancelledRequests.add(requestID);
    controllers.get(requestID)?.abort();
    controllers.delete(requestID);
  },

  async history() {
    const askRuns = await askHistoryStore.read('all');
    return { items: askRuns };
  },

  async saved({ id, question }) {
    let targetID = id;
    if (!targetID && question) {
      const askRuns = await askHistoryStore.read('all');
      const match = askRuns.find(
        run => run.task === 'ask' && run.status === 'SUCCEEDED' && run.question === question,
      );
      if (!match) return { result: null };
      targetID = match.id;
    }
    if (!targetID) return { result: null };
    const mapped = await askSavedStore.read(targetID);
    return { result: mapped ?? null };
  },

  async share({ id }) {
    const mapped = await askSavedStore.read(id);
    if (!mapped) throw new Error('无法分享未完成的问答记录。');
    const origin = activeCloudOrigin();
    const url = `${origin}/dashboard/ask/query?question=${encodeURIComponent(mapped.question)}`;
    const excerpt = mapped.answer.trim().slice(0, 600);
    const completed = await cloudShareItem(`${mapped.question}\n\n${excerpt}\n${url}`, url);
    if (!completed) throw new DOMException('Share cancelled', 'AbortError');
  },
};

export const nativeLibraryAsk = createLibraryAskClient(bridge, requireCloudDevice);
export const libraryAskSessions = createAskQuerySessions(nativeLibraryAsk.answer);
