import { cloudApi, requireCloudDevice } from '../cloud/cloud-client';
import { createEpisodeChatHistoryClient, type EpisodeChatHistoryBridge } from './episode-chat-history-client';

type CloudChatHistoryReply = {
  revision?: number;
  messages?: unknown[];
};

const bridge: EpisodeChatHistoryBridge = {
  async history({ episodeID }) {
    const data = await cloudApi<CloudChatHistoryReply>(`/api/episodes/${episodeID}/chat-history`);
    const messages = Array.isArray(data?.messages) ? data.messages : [];
    return {
      episodeID,
      revision: Number.isSafeInteger(data?.revision) && Number(data.revision) >= 0 ? Number(data.revision) : 0,
      messagesJSON: JSON.stringify(messages),
    };
  },

  async saveHistory({ episodeID, revision, messagesJSON }) {
    const parsed: unknown = JSON.parse(messagesJSON);
    const messages = Array.isArray(parsed) ? parsed : [];
    const saved = await cloudApi<CloudChatHistoryReply>(`/api/episodes/${episodeID}/chat-history`, {
      method: 'PUT',
      body: { revision, messages },
    });
    const savedMessages = Array.isArray(saved?.messages) ? saved.messages : messages;
    return {
      episodeID,
      revision: Number.isSafeInteger(saved?.revision) && Number(saved.revision) >= 0
        ? Number(saved.revision)
        : revision + 1,
      messagesJSON: JSON.stringify(savedMessages),
    };
  },
};

export const nativeEpisodeChatHistory = createEpisodeChatHistoryClient(bridge, requireCloudDevice);
