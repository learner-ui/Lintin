"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { webEpisodeChatHistory, type EpisodeChatHistoryPort, type ChatMessage } from "./episode-chat-history";
export type { ChatMessage } from "./episode-chat-history";

export function useEpisodeChatHistory(episodeId: number, history: EpisodeChatHistoryPort = webEpisodeChatHistory) {
  const [messages, renderMessages] = useState<ChatMessage[]>([]);
  const [ready, setReady] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const state = useRef({ messages: [] as ChatMessage[], revision: 0, ready: false, blocked: false });
  const chain = useRef<Promise<void>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const persist = useCallback((snapshot: ChatMessage[]) => {
    chain.current = chain.current.then(async () => {
      if (!state.current.ready || state.current.blocked) throw new Error("聊天记录尚未加载或保存失败，请重新打开页面。");
      state.current.revision = (await history.save(episodeId, state.current.revision, snapshot)).revision;
    }).catch((reason) => {
      state.current.blocked = true;
      setHistoryError(reason instanceof Error ? reason.message : "聊天记录保存失败");
      throw reason;
    });
    // Keep the rejected chain to block later writes, but handle its rejection.
    void chain.current.catch(() => undefined);
    return chain.current;
  }, [episodeId, history]);

  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    return persist(state.current.messages);
  }, [persist]);

  const setMessages = useCallback((change: ChatMessage[] | ((current: ChatMessage[]) => ChatMessage[])) => {
    const next = typeof change === "function" ? change(state.current.messages) : change;
    state.current.messages = next;
    renderMessages(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { timer.current = null; void persist(next).catch(() => undefined); }, 300);
  }, [persist]);

  useEffect(() => {
    const controller = new AbortController();
    void history.read(episodeId, controller.signal).then(snapshot => {
      if (controller.signal.aborted) return;
      state.current = { ...snapshot, ready: true, blocked: false };
      renderMessages(snapshot.messages);
      setReady(true);
    }).catch(reason => { if (!controller.signal.aborted) setHistoryError(String(reason.message)); });
    return () => {
      controller.abort();
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
        void persist(state.current.messages).catch(() => undefined);
      }
    };
  }, [episodeId, history, persist]);

  const clearHistory = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    await persist([]);
    state.current.messages = [];
    renderMessages([]);
  }, [persist]);

  return { messages, setMessages, ready, historyError, flush, clearHistory };
}
