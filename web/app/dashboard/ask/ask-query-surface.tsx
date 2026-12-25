"use client";

import type { ReactNode } from "react";
import { ShellLink as Link } from "../../../components/ShellPlatform";
import { useLanguage } from "../../../components/LanguageProvider";
import { AskQueryLoading } from "./ask-query-loading";

export function AskQuerySurface({ question, loading, error, onStop, onRetry, children }: {
  question: string; loading: boolean; error: string;
  onStop: () => void; onRetry: () => void; children?: ReactNode;
}) {
  const { text } = useLanguage();
  return <main className="ask-answer-stage ask-query-stage">
    {loading ? <AskQueryLoading question={question} onStop={onStop} /> : null}
    {!loading && error ? <div className="ask-query-error" role="alert"><p>{error}</p><div><button type="button" onClick={onRetry}>{text("重试", "Retry")}</button><Link href={'/dashboard/ask?question=' + encodeURIComponent(question)}>{text("返回提问", "Back to Ask")}</Link></div></div> : null}
    {children}
  </main>;
}
