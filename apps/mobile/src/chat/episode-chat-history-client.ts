import type { ChatMessage, EpisodeChatSnapshot, EpisodeChatHistoryPort } from '../../../../web/app/dashboard/episodes/[id]/episode-chat-history.ts';
import { validateAskResultResponse } from '../../../../packages/podcast-domain/src/api-response-validators.ts';
import type { AskAnswer } from '../../../../web/app/dashboard/ask/ask-types.ts';

export type NativeChatSnapshot = { episodeID: number; revision: number; messagesJSON: string };
export type EpisodeChatHistoryBridge = {
  history(input: { episodeID: number }): Promise<NativeChatSnapshot>;
  saveHistory(input: { episodeID: number; revision: number; messagesJSON: string }): Promise<NativeChatSnapshot>;
};

function snapshot(value: NativeChatSnapshot, episodeID: number): EpisodeChatSnapshot {
  if (!value || value.episodeID !== episodeID || !Number.isSafeInteger(value.revision) || value.revision < 0) {
    throw new Error('聊天记录版本或单集不一致。');
  }
  const messages: unknown = JSON.parse(value.messagesJSON);
  if (!Array.isArray(messages)) throw new Error('聊天记录格式无效。');
  for (const message of messages) {
    if (!message || typeof message.id !== 'string' || !message.id || typeof message.content !== 'string'
      || !['user', 'assistant'].includes(message.role)
      || (message.incomplete !== undefined && typeof message.incomplete !== 'boolean')) {
      throw new Error('聊天记录格式无效。');
    }
    if (message.role === 'assistant') {
      const result = validateAskResultResponse<AskAnswer>(message.result, 'EpisodeChat.history');
      if (result.answer !== message.content || result.citations.some(item => item.episode_id !== episodeID)) {
        throw new Error('聊天记录引用不属于当前单集。');
      }
    }
  }
  return { revision: value.revision, messages: messages as ChatMessage[] };
}

export function createEpisodeChatHistoryClient(bridge: EpisodeChatHistoryBridge, requireDevice: () => void): EpisodeChatHistoryPort {
  function requireEpisode(episodeID: number) {
    requireDevice();
    if (!Number.isSafeInteger(episodeID) || episodeID <= 0) throw new Error('无效的单集。');
  }
  return {
    async read(episodeID, signal) {
      requireEpisode(episodeID); signal.throwIfAborted();
      const value = await bridge.history({ episodeID });
      signal.throwIfAborted();
      return snapshot(value, episodeID);
    },
    async save(episodeID, revision, messages) {
      requireEpisode(episodeID);
      const input = { episodeID, revision, messagesJSON: JSON.stringify(messages) };
      snapshot(input, episodeID);
      const saved = snapshot(await bridge.saveHistory(input), episodeID);
      if (saved.revision !== revision + 1) throw new Error('聊天记录保存版本不一致。');
      return saved;
    },
  };
}
