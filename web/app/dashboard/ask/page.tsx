"use client";

import { MemberOnlyPage } from "../../../features/accounts/member-only-page";
import { prefetchWebRoute } from "../../../features/navigation/web-route-intent";
import { useRouter } from "next/navigation";
import { startTransition, useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../../../lib/api";
import { validateAIProviderSettingsList } from "../../../lib/api-response-validators";
import { AskWelcomeSurface } from "./ask-welcome-surface";
import { cancelAskQuery, startAskQuery } from "./ask-query-session";
import type { AIProvider } from "./ask-types";

function AskPageBody() {
  const router = useRouter();
  const [question, setQuestion] = useState("");
  const [providerId, setProviderId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const submitting = useRef(false);
  const activeQuestion = useRef("");

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    prefetchWebRoute(router, "/dashboard/ask/q");
    const initialQuestion = new URLSearchParams(window.location.search).get("question");
    if (initialQuestion) queueMicrotask(() => { if (active) setQuestion(initialQuestion.slice(0, 500)); });
    api<AIProvider[]>("/api/ai/providers", { signal: controller.signal }, validateAIProviderSettingsList).then((items) => {
      if (!active) return;
      const available = items.filter((item) => item.enabled && item.has_api_key);
      setProviderId((available.find((item) => item.is_active) || available[0])?.id || null);
    }).catch(() => { if (active) setProviderId(null); });
    return () => { active = false; controller.abort(); };
  }, [router]);

  function ask(value: string) {
    const clean = value.trim();
    if (clean.length < 2 || submitting.current) return;
    submitting.current = true;
    activeQuestion.current = clean;
    setQuestion(clean);
    setLoading(true);
    startAskQuery(clean, providerId);
    startTransition(() => router.push(`/dashboard/ask/q?q=${encodeURIComponent(clean)}`));
  }

  function submit(event?: FormEvent) {
    event?.preventDefault();
    ask(question);
  }

  return <AskWelcomeSurface question={question} loading={loading} onChange={setQuestion} onSubmit={submit}
    onStop={() => { cancelAskQuery(activeQuestion.current); setLoading(false); submitting.current = false; }} onAsk={ask} />;
}

export default function AskPage() {
  return <MemberOnlyPage title="问播客" description="登录后向播客提问，获得回答、推荐并保存你的问答历史。"><AskPageBody /></MemberOnlyPage>;
}
