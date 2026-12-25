import type { ConversationMessage } from "../../ask/ask-types.ts";

export type ChatMessage = ConversationMessage & { incomplete?: boolean };
export type EpisodeChatSnapshot = { revision: number; messages: ChatMessage[] };
export type EpisodeChatHistoryPort = {
  read(episodeId: number, signal: AbortSignal): Promise<EpisodeChatSnapshot>;
  save(episodeId: number, revision: number, messages: ChatMessage[]): Promise<EpisodeChatSnapshot>;
};

/** Web stays HTTP; Mobile supplies an explicit Native adapter, not a fetch shim. */
export function createWebEpisodeChatHistory(transport: typeof fetch = (...args) => fetch(...args)): EpisodeChatHistoryPort {
  return {
    async read(episodeId, signal) {
      const response = await transport('/api/episodes/' + episodeId + '/chat-history', { signal, cache: "no-store" });
      if (!response.ok) throw new Error("聊天记录加载失败，请重新打开页面。");
      return response.json();
    },
    async save(episodeId, revision, messages) {
      const response = await transport('/api/episodes/' + episodeId + '/chat-history', {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision, messages }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(typeof payload?.detail === "string" ? payload.detail : "聊天记录保存失败，请勿关闭页面。");
      }
      return response.json();
    },
  };
}

export const webEpisodeChatHistory = createWebEpisodeChatHistory();
