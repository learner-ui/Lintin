import type { AskAnswer, Citation } from '../../../../web/app/dashboard/ask/ask-types.ts';
import type { EpisodeChatRequest } from '../../../../web/app/dashboard/episodes/[id]/episode-chat-api.ts';
import type { EpisodeChatHistoryPort } from '../../../../web/app/dashboard/episodes/[id]/episode-chat-history.ts';
import { validateAskResultResponse } from '../../../../packages/podcast-domain/src/api-response-validators.ts';

export type EpisodeAnswerBridge = {
  addListener(name: 'answerEvent', listener: (event: { episodeID: number; requestID: string; type: string; citationsJSON?: string; text?: string }) => void): Promise<{ remove(): Promise<void> }>;
  answer(input: { episodeID: number; requestID: string; capabilityID: string; historyRevision: number;
    question: string; conversationJSON: string; confirmed: true }): Promise<{ episodeID: number; requestID: string; resultJSON: string }>;
  cancel(input: { requestID: string }): Promise<void>;
};

export function createEpisodeAnswerClient(bridge: EpisodeAnswerBridge, history: EpisodeChatHistoryPort, requireDevice: () => void) {
  return async (request: EpisodeChatRequest, capabilityID: string, signal: AbortSignal,
    onProgress: (answer: string, citations: Citation[]) => void): Promise<AskAnswer> => {
    requireDevice(); signal.throwIfAborted();
    const { revision } = await history.read(request.episode_id, signal);
    const requestID = crypto.randomUUID().toUpperCase();
    let answer = '', citations: Citation[] = [], haveSources = false, started = false;
    let fault: Error | null = null;
    let cancellation: Promise<Error | null> | null = null;
    const cancel = () => {
      if (started && !cancellation) cancellation = bridge.cancel({ requestID }).then(() => null,
        () => new Error('无法确认停止本机回答，请重新打开对话；供应商可能仍在处理。'));
    };
    const validate = (value: unknown) => {
      const result = validateAskResultResponse<AskAnswer>(value, 'EpisodeChat.native');
      if (result.question !== request.question || result.citations.some(item => item.episode_id !== request.episode_id)) {
        throw new Error('回答来源与当前问题或单集不一致。');
      }
      return result;
    };
    const listener = await bridge.addListener('answerEvent', event => {
      if (signal.aborted || fault || event.requestID !== requestID || event.episodeID !== request.episode_id) return;
      try {
        if (event.type === 'sources' && typeof event.citationsJSON === 'string' && !haveSources) {
          citations = validate({ question: request.question, answer: '', mode: 'streaming', citations: JSON.parse(event.citationsJSON) }).citations;
          haveSources = true;
        } else if (event.type === 'delta' && typeof event.text === 'string' && haveSources) {
          answer += event.text;
          onProgress(answer, citations);
        } else throw new Error('原生回答事件不完整。');
      } catch (error) { fault = error instanceof Error ? error : new Error('原生回答事件无效。'); cancel(); }
    });
    signal.addEventListener('abort', cancel, { once: true });
    let output: AskAnswer | undefined;
    let failure: unknown;
    try {
      signal.throwIfAborted();
      started = true;
      const result = await bridge.answer({ episodeID: request.episode_id, requestID, capabilityID,
        historyRevision: revision, question: request.question, conversationJSON: JSON.stringify(request.context), confirmed: true });
      signal.throwIfAborted();
      if (fault) throw fault;
      if (result.episodeID !== request.episode_id || result.requestID !== requestID) throw new Error('回答请求身份不一致。');
      output = validate(JSON.parse(result.resultJSON));
    } catch (error) {
      failure = fault ?? error;
    } finally {
      signal.removeEventListener('abort', cancel);
      await listener.remove();
    }
    const cancellationError = await cancellation;
    if (cancellationError) throw cancellationError;
    if (failure) throw failure;
    if (!output) throw new Error("回答未完成。");
    return output;
  };
}
