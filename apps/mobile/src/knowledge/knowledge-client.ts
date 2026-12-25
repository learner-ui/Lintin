import type { AIArtifact, AIKnowledge } from '../../../../web/app/dashboard/episodes/[id]/episode-types.ts';

export type KnowledgeState = {
  episodeID: number; generation: number; bundleID?: string | null; sourceAvailable: boolean;
  sourceKind: string; taskID?: string | null; status: string;
  errorCode?: string | null; failedStage?: string | null;
  processing?: { activity: 'cleaning_transcript' | 'planning_content' | 'drafting_content' | 'editing_content' | 'summarizing_content';
    progress: number; batchIndex?: number; batchCount?: number; batchCompleted?: number;
    estimatedDurationSeconds?: number; elapsedSeconds?: number; startedAt?: number } | null;
};
export type KnowledgeModel = { capabilityID: string; providerID: string; model: string; providerName: string; destination: string };
export type KnowledgeStart = { episodeID: number; capabilityID: string; requestID: string; confirmed: true; replacingUnknownTaskID?: string; transcriptionTaskID?: string };
export type KnowledgeDocument = { artifact: AIArtifact<AIKnowledge>; sourceAvailable: boolean };
export type KnowledgeBridge = {
  episodeState(input: { episodeID: number }): Promise<{ state: KnowledgeState }>;
  models(): Promise<{ models: KnowledgeModel[] }>;
  content(input: { episodeID: number; bundleID: string }): Promise<{ content: {
    episodeID: number; bundleID: string; providerID: string; model: string; promptVersion: string;
    inputSHA256: string; publishedAt: number; sourceAvailable: boolean; json?: string; parsed?: AIKnowledge;
  } }>;
  start(input: KnowledgeStart): Promise<{ state: KnowledgeState }>;
  deleteContent(input: { episodeID: number; expectedGeneration: number; confirmed: true }): Promise<{ state: KnowledgeState }>;
};

function state(value: KnowledgeState, episodeID: number) {
  if (!value || value.episodeID !== episodeID || !Number.isSafeInteger(value.generation) || value.generation < 0
    || typeof value.status !== 'string' || typeof value.sourceAvailable !== 'boolean') throw new Error('本集 AI 状态无效，请刷新。');
  if (value.processing) {
    const p = value.processing;
    const count = (n: unknown, minimum = 0) => typeof n === 'number' && Number.isSafeInteger(n) && n >= minimum;
    const time = (n: unknown) => n == null || (typeof n === 'number' && Number.isFinite(n) && n >= 0);
    if (!['cleaning_transcript', 'planning_content', 'drafting_content', 'editing_content', 'summarizing_content'].includes(p.activity)
      || !count(p.progress) || p.progress > 100
      || (p.batchCount != null && !count(p.batchCount, 1)) || (p.batchIndex != null && (!count(p.batchIndex, 1) || p.batchCount == null || p.batchIndex > p.batchCount))
      || (p.batchCompleted != null && (!count(p.batchCompleted) || p.batchCount == null || p.batchCompleted > p.batchCount))
      || !time(p.startedAt) || !time(p.elapsedSeconds) || (p.estimatedDurationSeconds != null && !count(p.estimatedDurationSeconds, 1))) {
      throw new Error('本集 AI 进度无效，请重新读取。');
    }
  }
  return value;
}

export function createKnowledgeClient(bridge: KnowledgeBridge, requireDevice: () => void) {
  async function read<T>(signal: AbortSignal, operation: () => Promise<T>) {
    requireDevice(); signal.throwIfAborted();
    const result = await operation(); signal.throwIfAborted(); return result;
  }
  return {
    async state(episodeID: number, signal: AbortSignal) {
      return state((await read(signal, () => bridge.episodeState({ episodeID }))).state, episodeID);
    },
    async models(signal: AbortSignal) { return (await read(signal, () => bridge.models())).models; },
    async document(episodeID: number, bundleID: string, signal: AbortSignal): Promise<KnowledgeDocument> {
      const { content } = await read(signal, () => bridge.content({ episodeID, bundleID }));
      if (content.episodeID !== episodeID || content.bundleID !== bundleID || !Number.isFinite(content.publishedAt)
        || typeof content.sourceAvailable !== 'boolean') throw new Error('AI 内容版本已变化，请刷新。');
      const output = content.parsed !== undefined ? content.parsed : (JSON.parse(content.json ?? 'null') as AIKnowledge);
      if (!output || typeof output.summary !== 'string' || !Array.isArray(output.outline)) throw new Error('AI 内容不完整。');
      return { sourceAvailable: content.sourceAvailable, artifact: {
        run_id: bundleID, provider: content.providerID, model: content.model, api_mode: 'responses',
        reasoning_effort: '', prompt_version: content.promptVersion, input_sha256: content.inputSHA256,
        created_at: new Date(content.publishedAt * 1000).toISOString(), output,
      } };
    },
    async start(input: KnowledgeStart) {
      requireDevice(); if (input.confirmed !== true) throw new Error('请确认发送本集逐字稿。');
      return state((await bridge.start(input)).state, input.episodeID);
    },
    async remove(episodeID: number, expectedGeneration: number, confirmed: true) {
      requireDevice(); if (confirmed !== true) throw new Error('请确认删除 AI 内容。');
      return state((await bridge.deleteContent({ episodeID, expectedGeneration, confirmed })).state, episodeID);
    },
  };
}
