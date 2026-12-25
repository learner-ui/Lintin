"use client";


import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLanguage } from "../../../components/LanguageProvider";
import { api } from "../../../lib/api";
import { AskResultView } from "./ask-result-view";
import { cancelAskQuery, getAskQuerySession, startAskQuery } from "./ask-query-session";
import { isGuideAnswer, type AIRun, type AIRunDetail, type AskAnswer, type AskSource } from "./ask-types";
import { AskQuerySurface } from "./ask-query-surface";

async function savedAnswer(question: string, signal: AbortSignal): Promise<AskAnswer<AskSource> | null> {
  const runs = await api<AIRun[]>("/api/ai/runs?limit=100", { signal });
  const match = runs.find((run) => run.task === "ask" && run.status === "SUCCEEDED" && run.question === question);
  if (!match) return null;
  const run = await api<AIRunDetail>(`/api/ai/runs/${encodeURIComponent(match.id)}`, { signal });
  if (run.task !== "ask" || run.status !== "SUCCEEDED" || typeof run.output !== "string") return null;
  return {
    question,
    answer: run.output,
    citations: run.citations || [],
    mode: isGuideAnswer(null, run.prompt_version) ? "ai-podcast-guide" : "saved",
    ai: {
      run_id: run.id,
      provider: run.provider_name,
      model: run.model,
      api_mode: run.api_mode,
      reasoning_effort: run.reasoning_effort,
      latency_ms: run.latency_ms || 0,
    },
  };
}

export function AskQueryWorkspace({ question }: { question: string }) {
  const { text } = useLanguage();
  const router = useRouter();
  const [answer, setAnswer] = useState<AskAnswer<AskSource> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const mounted = useRef(false);
  const releaseRetry = useRef<(() => void) | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; releaseRetry.current?.(); };
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const pending = getAskQuerySession(question);
    const detach = pending?.attach();
    const request = pending ? pending.promise : savedAnswer(question, controller.signal);
    void request.then((result) => {
      if (!active) return;
      if (result) setAnswer(result);
      else setError(text("没有找到已保存的回答。", "No saved answer was found."));
    }).catch((reason) => {
      if (!active || controller.signal.aborted) return;
      setError(reason instanceof Error ? reason.message : text("问答请求失败。", "The question failed."));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; controller.abort(); detach?.(); };
  }, [question, text]);

  function retry() {
    if (loading) return;
    setAnswer(null);
    setError("");
    setLoading(true);
    const session = startAskQuery(question, null);
    releaseRetry.current?.();
    releaseRetry.current = session.attach();
    void session.promise.then((result) => {
      if (mounted.current) setAnswer(result);
    }).catch((reason) => {
      if (mounted.current) setError(reason instanceof Error ? reason.message : text("问答请求失败。", "The question failed."));
    }).finally(() => {
      releaseRetry.current?.();
      releaseRetry.current = null;
      if (mounted.current) setLoading(false);
    });
  }

  return <AskQuerySurface question={question} loading={loading} error={error} onRetry={retry} onStop={() => {
    cancelAskQuery(question);
    router.push('/dashboard/ask?question=' + encodeURIComponent(question));
  }}>
    {answer ? <AskResultView question={question} answer={answer.answer} citations={answer.citations} runId={answer.ai?.run_id ?? null} guide={isGuideAnswer(answer.mode)} /> : null}
  </AskQuerySurface>;
}
