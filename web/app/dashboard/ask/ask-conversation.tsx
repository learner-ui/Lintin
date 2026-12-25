"use client";

import { useMemo } from "react";
import { AppIcon } from "../../../components/AppIcon";
import { useLanguage } from "../../../components/LanguageProvider";
import { timeLabel } from "../../../lib/api";
import type { Citation, ConversationMessage } from "./ask-types";

type AskConversationProps = {
  messages: ConversationMessage[];
  loading: boolean;
  pendingQuestion: string;
  onOpenSource: (source: Citation, number: number) => void;
  onAsk: (question: string) => void;
};

function answerParts(answer: string, citationCount: number) {
  const pattern = /\[(\d+)\]/g;
  const parts: Array<{ text: string; source?: number }> = [];
  let lastIndex = 0;
  for (const match of answer.matchAll(pattern)) {
    if (match.index > lastIndex) parts.push({ text: answer.slice(lastIndex, match.index) });
    const number = Number(match[1]);
    parts.push(number >= 1 && number <= citationCount ? { text: match[0], source: number } : { text: match[0] });
    lastIndex = (match.index || 0) + match[0].length;
  }
  if (lastIndex < answer.length) parts.push({ text: answer.slice(lastIndex) });
  return parts;
}

export function AskConversation({ messages, loading, pendingQuestion, onOpenSource, onAsk }: AskConversationProps) {
  const { text } = useLanguage();
  const lastAnswer = useMemo(() => [...messages].reverse().find((message) => message.role === "assistant"), [messages]);
  const followUps = lastAnswer?.role === "assistant" && lastAnswer.result.citations.length ? [
    text("把关键结论整理成三点", "Summarize the key conclusions in three points"),
    text("来源之间有什么共同点？", "What do the sources have in common?"),
    text("哪些地方的证据还不充分？", "Where is the evidence still insufficient?"),
  ] : [];

  return (
    <div className="ask-conversation" aria-live="polite">
      {messages.map((message) => message.role === "user" ? (
        <article className="ask-message ask-message-user" key={message.id}>
          <div className="ask-user-avatar">你</div>
          <div><span className="ask-message-label">{text("你", "You")}</span><p>{message.content}</p></div>
        </article>
      ) : (
        <article className="ask-message ask-message-assistant" key={message.id}>
          <div className="ask-assistant-avatar"><AppIcon name="sparkles" size={18} /></div>
          <div className="ask-assistant-content">
            <div className="ask-assistant-heading">
              <div><span className="ask-message-label">{text("聆听回答", "Lintin answer")}</span><small>{message.result.ai ? `${message.result.ai.provider} · ${message.result.ai.model} · ${(message.result.ai.latency_ms / 1000).toFixed(1)}s` : text("本地抽取 · 未调用外部模型", "Local extractive · no external model")}</small></div>
              <span className="ask-grounded-badge"><AppIcon name="check" size={13} />{text("来源约束", "Grounded")}</span>
            </div>
            <div className="ask-answer-copy">
              {answerParts(message.result.answer, message.result.citations.length).map((part, index) => part.source ? <button type="button" key={`${part.text}-${index}`} onClick={() => onOpenSource(message.result.citations[part.source! - 1], part.source!)} aria-label={text(`打开来源 ${part.source}`, `Open source ${part.source}`)}>{part.source}</button> : <span key={`${part.text}-${index}`}>{part.text}</span>)}
            </div>
            {message.result.ai_error ? <div className="ask-fallback-note"><AppIcon name="info" size={15} />{text("模型调用失败，本条回答已安全回退到本地抽取。", "The model call failed, so this answer safely fell back to local extraction.")}</div> : null}
            {message.result.citations.length ? <section className="ask-citation-section" aria-label={text("回答来源", "Answer sources")}>
              <div className="ask-citation-heading"><strong>{text("引用来源", "Sources")}</strong><span>{message.result.citations.length}</span></div>
              <div className="ask-citation-list">{message.result.citations.map((citation, index) => <button type="button" key={`${citation.episode_id}-${citation.start_seconds}-${index}`} onClick={() => onOpenSource(citation, index + 1)}>
                <b>{index + 1}</b>
                <span><small>{citation.podcast_title} · {timeLabel(citation.start_seconds)}</small><strong>{citation.episode_title}</strong><p>{citation.text}</p></span>
                <AppIcon name="chevron-right" size={15} />
              </button>)}</div>
            </section> : <div className="ask-no-sources"><AppIcon name="search" size={18} /><div><strong>{text("没有找到足够相关的原文", "Not enough relevant source text")}</strong><p>{text("试试节目中实际出现的公司名、人物或主题词。", "Try a company, person, or topic that appears in your episodes.")}</p></div></div>}
          </div>
        </article>
      ))}

      {loading ? <article className="ask-message ask-message-assistant ask-message-loading" role="status">
        <div className="ask-assistant-avatar is-thinking"><AppIcon name="sparkles" size={18} /></div>
        <div className="ask-assistant-content"><span className="ask-message-label">{text("正在查找可靠依据", "Finding reliable evidence")}</span><p>{pendingQuestion}</p><div className="ask-retrieval-steps"><span className="is-active"><i />{text("检索忠实逐字稿", "Searching faithful transcripts")}</span><span><i />{text("整理来源", "Organizing sources")}</span><span><i />{text("生成带引用回答", "Writing a cited answer")}</span></div></div>
      </article> : null}

      {!loading && followUps.length ? <div className="ask-follow-ups"><span>{text("继续追问", "Follow up")}</span><div>{followUps.map((item) => <button type="button" key={item} onClick={() => onAsk(item)}>{item}<AppIcon name="chevron-right" size={14} /></button>)}</div></div> : null}
    </div>
  );
}
