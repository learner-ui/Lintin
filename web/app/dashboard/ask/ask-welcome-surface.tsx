"use client";

import type { FormEvent } from "react";
import { ShellLink as Link } from "../../../components/ShellPlatform";
import { AppIcon } from "../../../components/AppIcon";
import { useLanguage } from "../../../components/LanguageProvider";
import { AskComposer } from "./ask-composer";

export function AskWelcomeSurface({ question, loading, onChange, onSubmit, onStop, onAsk }: {
  question: string; loading: boolean; onChange: (value: string) => void;
  onSubmit: (event?: FormEvent) => void; onStop: () => void; onAsk: (value: string) => void;
}) {
  const { text } = useLanguage();
  const suggestions = [
    text("我怎样才能更高效地学习人工智能？", "How can I learn AI more effectively?"),
    text("独立开发者有哪些鼓舞人心的故事？", "Inspiring stories of independent developers."),
    text("找出埃隆·马斯克参加过的播客单集。", "Find the episodes Elon Musk has appeared on."),
  ];

  return <div className="ask-workbench">
    <main className="ask-welcome">
      <h1><span>{text("发现值得收听的播客单集", "Discover interesting episodes")}</span><span>{text("从提问开始", "by asking questions")}<AppIcon name="ask-question" size={24} /></span></h1>
      <div className="ask-welcome-composer"><AskComposer question={question} loading={loading} onChange={onChange} onSubmit={onSubmit} onStop={onStop} /></div>
      <p className="ask-suggestion-label">{text("试试这些问题：", "Try these questions:")}</p>
      <ul className="ask-suggestion-list">{suggestions.map((item) => <li key={item}><button type="button" disabled={loading} onClick={() => onAsk(item)}><AppIcon name="ask-question" size={16} /><span>{item}</span></button></li>)}</ul>
      <Link className="ask-history-link" href="/dashboard/ask/history"><AppIcon name="archive" size={16} /><span>{text("历史", "History")}</span></Link>
    </main>
  </div>;
}
