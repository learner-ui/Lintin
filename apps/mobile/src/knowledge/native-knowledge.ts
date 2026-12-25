import type { AIKnowledge } from '../../../../web/app/dashboard/episodes/[id]/episode-types.ts';
import { activeCloudCacheScope, cloudApi, requireCloudDevice } from '../cloud/cloud-client.ts';
import {
  fetchCloudEpisodeDetail,
  getOrComputeEpisodeDerived,
  invalidateCloudEpisodeDetailAfterMutation,
  readCloudEpisodeAccess,
  type CloudEpisodeDetail,
} from '../cloud/cloud-episode-detail.ts';
import { normalizeEpochSeconds } from '../cloud/cloud-library-mappers.ts';
import {
  createCloudSwrStore,
  DEFAULT_FRESH_TTL_MS,
  registerCloudScopeClearHandler,
} from '../cloud/cloud-persistent-cache.ts';
import {
  defaultCloudProviderConfig,
  effectiveAIProvider,
  isProviderConfigStaleError,
} from '../cloud/cloud-provider-config.ts';
import {
  createKnowledgeClient,
  type KnowledgeBridge,
  type KnowledgeDocument,
  type KnowledgeModel,
  type KnowledgeState,
} from './knowledge-client.ts';
import { createTranslationClient, type TranslationBridge } from './translation-client.ts';

function hasUsableCloudSource(detail: CloudEpisodeDetail): boolean {
  const access = readCloudEpisodeAccess(detail);
  if (access.locked) return false;
  if (detail.quality?.has_corrected || detail.quality?.workspace_ready) return true;
  if (Array.isArray(detail.sentences) && detail.sentences.length > 0) return true;
  if (Array.isArray(detail.segments) && detail.segments.length > 0) return true;
  if (Array.isArray(detail.sections) && detail.sections.length > 0) return true;
  if (typeof detail.transcript_markdown === 'string' && Boolean(detail.transcript_markdown.trim())) return true;
  return false;
}

function resolveCloudKnowledgeSource(detail: CloudEpisodeDetail, episodeID: number): Record<string, unknown> | null {
  const access = readCloudEpisodeAccess(detail);
  if (access.locked) return null;
  if (detail.ai?.knowledge && typeof detail.ai.knowledge === 'object') {
    return detail.ai.knowledge;
  }
  const insights = detail.insights && typeof detail.insights === 'object'
    ? (detail.insights as Record<string, unknown>)
    : null;
  if (hasUsableCloudSource(detail) && insights && insights.generator !== 'pending-transcript-placeholder-v1') {
    const sha = typeof detail.quality?.corrected_sha256 === 'string' && detail.quality.corrected_sha256.trim()
      ? detail.quality.corrected_sha256.trim()
      : '';
    return {
      run_id: sha ? `insights-${sha.slice(0, 16)}` : `insights-${episodeID}`,
      provider: 'cloud',
      model: typeof insights.generator === 'string' ? insights.generator : 'transcript-insights',
      prompt_version: 'insights-v1',
      input_sha256: sha,
      created_at: detail.episode?.published_at ?? null,
      output: insights,
    };
  }
  return null;
}

function readBundleID(detail: CloudEpisodeDetail, episodeID: number, knowledge?: Record<string, unknown> | null): string {
  const source = knowledge ?? resolveCloudKnowledgeSource(detail, episodeID);
  const runID = source && typeof source.run_id === 'string' && source.run_id.trim()
    ? source.run_id.trim()
    : null;
  if (runID) return runID;
  const sha = typeof detail.quality?.corrected_sha256 === 'string' && detail.quality.corrected_sha256.trim()
    ? detail.quality.corrected_sha256.trim()
    : null;
  return sha ?? `cloud-${episodeID}`;
}

function pickNonEmptyArray(...candidates: unknown[]): unknown[] {
  for (const item of candidates) {
    if (Array.isArray(item) && item.length > 0) return item;
  }
  for (const item of candidates) {
    if (Array.isArray(item)) return item;
  }
  return [];
}

function pickNonEmptyString(...candidates: unknown[]): string {
  for (const item of candidates) {
    if (typeof item === 'string' && item.trim()) return item;
  }
  return '';
}

function pickMindmap(defaultTitle: string, ...candidates: unknown[]): Record<string, unknown> {
  for (const item of candidates) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const record = item as Record<string, unknown>;
      if (Array.isArray(record.children) && record.children.length > 0) return record;
    }
  }
  for (const item of candidates) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      return item as Record<string, unknown>;
    }
  }
  return { name: defaultTitle, children: [] };
}

function normalizeKnowledgePayload(detail: CloudEpisodeDetail, knowledge: Record<string, unknown>): Record<string, unknown> {
  const displayObj = knowledge.display_output && typeof knowledge.display_output === 'object'
    ? (knowledge.display_output as Record<string, unknown>)
    : null;
  const outputObj = knowledge.output && typeof knowledge.output === 'object'
    ? (knowledge.output as Record<string, unknown>)
    : null;
  const insightsObj = detail.insights && typeof detail.insights === 'object'
    ? (detail.insights as Record<string, unknown>)
    : null;
  const defaultTitle = typeof detail.title === 'string' && detail.title ? detail.title : 'Summary';
  const mindmapRaw = pickMindmap(defaultTitle, displayObj?.mindmap, outputObj?.mindmap, insightsObj?.mindmap);
  const coverageRaw = (displayObj?.coverage && typeof displayObj.coverage === 'object'
    ? displayObj.coverage
    : outputObj?.coverage && typeof outputObj.coverage === 'object'
      ? outputObj.coverage
      : {}) as Record<string, unknown>;

  return {
    summary: pickNonEmptyString(displayObj?.summary, outputObj?.summary, insightsObj?.summary),
    takeaways: pickNonEmptyArray(
      displayObj?.takeaways,
      displayObj?.top_takeaways,
      outputObj?.takeaways,
      outputObj?.top_takeaways,
      insightsObj?.takeaways,
      insightsObj?.top_takeaways,
    ),
    outline: pickNonEmptyArray(displayObj?.outline, outputObj?.outline, insightsObj?.outline),
    mindmap: mindmapRaw,
    keywords: pickNonEmptyArray(displayObj?.keywords, outputObj?.keywords, insightsObj?.keywords),
    highlights: pickNonEmptyArray(displayObj?.highlights, outputObj?.highlights, insightsObj?.highlights),
    qa: pickNonEmptyArray(displayObj?.qa, outputObj?.qa, insightsObj?.qa),
    coverage: coverageRaw,
  };
}

type CachedKnowledgeSnapshot = {
  locked: boolean;
  hasCorrected: boolean;
  sourceAvailable: boolean;
  bundleID: string | null;
  content: {
    resolvedBundleID: string;
    providerID: string;
    model: string;
    promptVersion: string;
    inputSHA256: string;
    publishedAt: number;
    parsed: AIKnowledge;
    readonly json: string;
  } | null;
};

export function readCachedKnowledgeSnapshot(detail: CloudEpisodeDetail, episodeID: number): CachedKnowledgeSnapshot {
  return getOrComputeEpisodeDerived(detail, `knowledge:${episodeID}`, () => {
    const access = readCloudEpisodeAccess(detail);
    const hasCorrected = !access.locked && Boolean(detail.quality?.has_corrected);
    const sourceAvailable = hasUsableCloudSource(detail);
    const knowledge = resolveCloudKnowledgeSource(detail, episodeID);
    if (!knowledge) {
      return {
        locked: access.locked,
        hasCorrected,
        sourceAvailable,
        bundleID: null,
        content: null,
      };
    }
    const resolvedBundleID = readBundleID(detail, episodeID, knowledge);
    const output = normalizeKnowledgePayload(detail, knowledge);
    const publishedAt = normalizeEpochSeconds(knowledge.created_at ?? detail.episode?.published_at) ?? 0;
    const inputSHA256 = typeof knowledge.input_sha256 === 'string' && knowledge.input_sha256
      ? knowledge.input_sha256
      : typeof detail.quality?.corrected_sha256 === 'string'
        ? detail.quality.corrected_sha256
        : '';
    let lazyJson: string | null = null;
    return {
      locked: access.locked,
      hasCorrected,
      sourceAvailable,
      bundleID: resolvedBundleID,
      content: {
        resolvedBundleID,
        providerID: String(knowledge.provider ?? knowledge.provider_id ?? knowledge.provider_name ?? 'cloud'),
        model: typeof knowledge.model === 'string' ? knowledge.model : '',
        promptVersion: typeof knowledge.prompt_version === 'string' ? knowledge.prompt_version : 'cloud-v1',
        inputSHA256,
        publishedAt,
        parsed: output as unknown as AIKnowledge,
        get json(): string {
          lazyJson ??= JSON.stringify(output);
          return lazyJson;
        },
      },
    };
  });
}

const episodeTranslationsStore = createCloudSwrStore<unknown[]>({
  namespace: 'episode-translations',
  readScope: activeCloudCacheScope,
  freshTtlMs: DEFAULT_FRESH_TTL_MS,
  maxMemoryEntries: 16,
  maxPersistentEntries: 10,
  maxEntryChars: 200_000,
  fetcher: async id => {
    const runs = await cloudApi<unknown[]>(`/api/episodes/${id}/translations`);
    return Array.isArray(runs) ? runs : [];
  },
});

registerCloudScopeClearHandler(() => {
  episodeTranslationsStore.clear({ memoryOnly: true });
});

export function invalidateEpisodeTranslationsCache(episodeID: number): void {
  if (Number.isSafeInteger(episodeID) && episodeID > 0) {
    episodeTranslationsStore.invalidate(String(episodeID));
  }
}

export function deriveKnowledgeEntryFromDetail(
  detail: CloudEpisodeDetail,
  episodeID: number,
): { state: KnowledgeState; document: KnowledgeDocument | null } {
  const snapshot = readCachedKnowledgeSnapshot(detail, episodeID);
  const state: KnowledgeState = {
    episodeID,
    generation: snapshot.content ? (snapshot.hasCorrected ? 2 : 1) : 0,
    bundleID: snapshot.bundleID,
    sourceAvailable: snapshot.sourceAvailable,
    sourceKind: snapshot.hasCorrected ? 'transcript_corrected_ai' : 'canonical_asr',
    status: snapshot.content ? 'COMPLETED' : 'EMPTY',
  };
  if (!snapshot.content || !snapshot.bundleID) {
    return { state, document: null };
  }
  const output = snapshot.content.parsed;
  if (!output || typeof output.summary !== 'string' || !Array.isArray(output.outline)) {
    return { state, document: null };
  }
  return {
    state,
    document: {
      sourceAvailable: snapshot.sourceAvailable,
      artifact: {
        run_id: snapshot.bundleID,
        provider: snapshot.content.providerID,
        model: snapshot.content.model,
        api_mode: 'responses',
        reasoning_effort: '',
        prompt_version: snapshot.content.promptVersion,
        input_sha256: snapshot.content.inputSHA256,
        created_at: new Date(snapshot.content.publishedAt * 1000).toISOString(),
        output,
      },
    },
  };
}

const knowledgeBridge: KnowledgeBridge = {
  async episodeState({ episodeID }) {
    const detail = await fetchCloudEpisodeDetail(episodeID);
    const snapshot = readCachedKnowledgeSnapshot(detail, episodeID);
    return {
      state: {
        episodeID,
        generation: snapshot.content ? (snapshot.hasCorrected ? 2 : 1) : 0,
        bundleID: snapshot.bundleID,
        sourceAvailable: snapshot.sourceAvailable,
        sourceKind: snapshot.hasCorrected ? 'transcript_corrected_ai' : 'canonical_asr',
        status: snapshot.content ? 'COMPLETED' : 'EMPTY',
      },
    };
  },

  async models() {
    return {
      models: await defaultCloudProviderConfig.readKnowledgeModels(),
    };
  },

  async content({ episodeID, bundleID }) {
    const detail = await fetchCloudEpisodeDetail(episodeID);
    const snapshot = readCachedKnowledgeSnapshot(detail, episodeID);
    if (!snapshot.content) {
      throw new Error('本集尚无已保存的 AI 内容。');
    }
    return {
      content: {
        episodeID,
        bundleID: bundleID || snapshot.content.resolvedBundleID,
        providerID: snapshot.content.providerID,
        model: snapshot.content.model,
        promptVersion: snapshot.content.promptVersion,
        inputSHA256: snapshot.content.inputSHA256,
        publishedAt: snapshot.content.publishedAt,
        sourceAvailable: snapshot.sourceAvailable,
        parsed: snapshot.content.parsed,
      },
    };
  },

  async start() {
    throw new Error('云端 AI 内容生成请使用云端处理任务入口。');
  },

  async deleteContent() {
    throw new Error('云端已生成的 AI 内容暂不支持从手机端删除。');
  },
};

export const nativeKnowledge = createKnowledgeClient(knowledgeBridge, requireCloudDevice);

export async function currentModel(
  signal: AbortSignal,
  models: (signal: AbortSignal) => Promise<KnowledgeModel[]> = nativeKnowledge.models,
): Promise<KnowledgeModel> {
  const usable = await models(signal);
  if (!usable.length) {
    throw new Error('当前云端尚未配置可用的 AI 模型，请联系管理员设置。');
  }
  return usable[0];
}

function hasRunningTranslationItem(rows: unknown[] | undefined): boolean {
  return Array.isArray(rows) && rows.some(
    row => Boolean(row && typeof row === 'object' && (row as { status?: unknown }).status === 'RUNNING'),
  );
}

const translationBridge: TranslationBridge = {
  async translations({ episodeID }) {
    const detail = await fetchCloudEpisodeDetail(episodeID);
    if (readCloudEpisodeAccess(detail).locked || !hasUsableCloudSource(detail)) {
      return { value: [] };
    }
    const key = String(episodeID);
    const peeked = episodeTranslationsStore.peek(key);
    const runs = hasRunningTranslationItem(peeked)
      ? await episodeTranslationsStore.read(key, { force: true })
      : await episodeTranslationsStore.read(key);
    return { value: Array.isArray(runs) ? runs : [] };
  },

  async translate({ episodeID, languageCode, capabilityID }) {
    const providerID = /^\d+$/.test(capabilityID) ? Number(capabilityID) : null;
    const sendTranslate = (activeProviderID: number | null) => cloudApi<Record<string, unknown>>(`/api/episodes/${episodeID}/translations`, {
      method: 'POST',
      body: {
        language_code: languageCode,
        ...(activeProviderID && Number.isSafeInteger(activeProviderID) && activeProviderID > 0 ? { provider_id: activeProviderID } : {}),
      },
    });
    let run: Record<string, unknown>;
    try {
      run = await sendTranslate(providerID);
    } catch (error) {
      if (!isProviderConfigStaleError(error)) throw error;
      defaultCloudProviderConfig.invalidateAI();
      const refreshed = effectiveAIProvider(await defaultCloudProviderConfig.readAIProviders({ force: true }));
      if (!refreshed || refreshed.id === providerID) throw error;
      run = await sendTranslate(refreshed.id);
    }
    episodeTranslationsStore.invalidate(String(episodeID));
    invalidateCloudEpisodeDetailAfterMutation(episodeID);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('pnlab:credits-updated'));
    }
    return { value: run };
  },
};

export const nativeTranslation = createTranslationClient(translationBridge, requireCloudDevice);
