"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AskAnswer } from "../../ask/ask-types";
import { streamEpisodeAnswer } from "./episode-chat-api";
import { resolveEpisodeQuestion, episodeConversationContext } from "./episode-chat-follow-ups";

import type { EpisodeChatHistoryPort } from "./episode-chat-history";
import { useEpisodeChatHistory, type ChatMessage } from "./use-episode-chat-history";

export type EpisodeChatPorts = { history: EpisodeChatHistoryPort; stream: typeof streamEpisodeAnswer };

export function useEpisodeChat(episodeId: number, providerId: number | null, ports?: EpisodeChatPorts) {
  const stream = ports?.stream ?? streamEpisodeAnswer;
  const { messages, setMessages, ready, historyError, flush, clearHistory } = useEpisodeChatHistory(episodeId, ports?.history);
  const [question, setQuestion] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [failedQuestion, setFailedQuestion] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const retryRef = useRef<{ question: string; context: { role: "user" | "assistant"; content: string }[]; answerId: string } | null>(null);
  const pendingQuestionRef = useRef("");

  useEffect(() => () => { abortRef.current?.abort(); abortRef.current = null; }, []);

  const ask = useCallback(async (value: string, { appendUser = true }: { appendUser?: boolean } = {}) => {
    const clean = resolveEpisodeQuestion(value, messages);
    if (!ready || historyError || clean.length < 2 || abortRef.current) return;
    const prior = !appendUser ? retryRef.current : null;
    const context = prior?.context ?? episodeConversationContext(messages);
    const answerId = prior?.answerId ?? `episode-assistant-${crypto.randomUUID()}`;
    retryRef.current = { question: clean, context, answerId };
    const controller = new AbortController();
    abortRef.current = controller;
    pendingQuestionRef.current = clean;
    setQuestion("");
    setError("");
    setFailedQuestion("");
    setLoading(true);
    setMessages((current) => {
      const next = current.filter((item) => item.id !== answerId);
      return appendUser ? [...next, { id: `episode-user-${crypto.randomUUID()}`, role: "user", content: value.trim() }] : next;
    });
    const update = (result: AskAnswer, incomplete: boolean) => {
      if (abortRef.current !== controller || controller.signal.aborted) return;
      const message: ChatMessage = { id: answerId, role: "assistant", content: result.answer, result, incomplete };
      setMessages((current) => current.some((item) => item.id === answerId)
        ? current.map((item) => item.id === answerId ? message : item) : [...current, message]);
    };
    try {
      await flush();
      const result = await stream({
        question: clean, episode_id: episodeId, provider_id: providerId ?? undefined, context,
      }, controller.signal, (answer, citations) => update({ question: clean, answer, citations, mode: "streaming" }, true));
      update(result, false);
      await flush();
    } catch (reason) {
      if (abortRef.current !== controller || controller.signal.aborted) return;
      setFailedQuestion(clean);
      setError(reason instanceof Error ? reason.message : "问答请求失败，请重试。");
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setLoading(false);
        pendingQuestionRef.current = "";
      }
    }
  }, [episodeId, messages, providerId, ready, historyError, setMessages, flush, stream]);

  const stop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
    setFailedQuestion(pendingQuestionRef.current);
    setError("回答已停止。");
    pendingQuestionRef.current = "";
  }, []);

  const clear = useCallback(async () => {
    abortRef.current?.abort();
    abortRef.current = null;
    retryRef.current = null;
    await clearHistory();
    setQuestion("");
    setLoading(false);
    setError("");
    setFailedQuestion("");
  }, [clearHistory]);
  return { ready, historyError, messages, question, setQuestion, loading, error, failedQuestion, ask, stop, clear };
}
