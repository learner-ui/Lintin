"use client";

import { Fragment, useId, useState, type ReactNode } from "react";
import { AppIcon, type AppIconName } from "../../../../components/AppIcon";
import { useLanguage } from "../../../../components/LanguageProvider";
import { timeLabel } from "../../../../../packages/podcast-domain/src/time-label";
import type {
  AIArtifact,
  AIKnowledge,
  AIReview,
  EpisodeDetail,
  EpisodeTranslationDisplayMode,
  EpisodeTranslationOutput,
} from "./episode-types";
import type { TranscriptSentence } from "./transcript-reader";
import { translatedChapterEntries } from "./episode-translation";
import styles from "./episode-summary.module.css";

type SummaryNavigationProps = {
  seek: (value?: number | null) => void;
  locate: (value?: number | null, anchor?: HTMLElement | null) => void;
};

export function SummaryView({ insights, seek, locate }: { insights: EpisodeDetail["insights"] } & SummaryNavigationProps) {
  const { text } = useLanguage();
  const qaItems = insights.outline.filter((item) => item.preview).slice(0, 6);
  return <div className="summary-view">
    <p className={`summary-lead ${styles.summaryText}`}>{insights.summary}</p>
    <section className="summary-section">
      <SummarySectionHeading icon="bike" label={text("关键要点", "Takeaways")} />
      <ul className="summary-takeaway-list">
        {insights.top_takeaways.map((item) => <li key={item}>{item}</li>)}
      </ul>
    </section>
    <SummaryOutlineList
      label={text("内容提纲", "Outlines")}
      items={insights.outline.map((item) => ({
        title: item.title,
        preview: item.preview,
        startSeconds: item.start_seconds,
      }))}
      seek={seek}
      locate={locate}
    />
    <SummaryQaList
      label={text("问答", "Q & A")}
      items={qaItems.map((item) => ({
        question: text(`节目如何介绍“${item.title}”？`, `What does the episode say about “${item.title}”?`),
        answer: item.preview || "",
      }))}
    />
  </div>;
}

function SummarySectionHeading({ icon, label }: { icon: AppIconName; label: string }) {
  return <div className="summary-section-heading"><span><AppIcon name={icon} size={20} /></span><strong>{label}</strong><i role="none" /></div>;
}

type SummaryOutlineEntry = {
  title: string;
  group?: string;
  translatedGroup?: string;
  preview?: string | null;
  translatedTitle?: string | null;
  translatedPreview?: string | null;
  translationMode?: EpisodeTranslationDisplayMode;
  startSeconds?: number | null;
};

function SummaryOutlineList({ label, items, seek, locate }: { label: string; items: SummaryOutlineEntry[] } & SummaryNavigationProps) {
  const { text } = useLanguage();
  const regionPrefix = useId().replaceAll(":", "");
  const [openItems, setOpenItems] = useState<Set<number>>(() => new Set());
  if (!items.length) return null;

  const toggleItem = (index: number) => {
    setOpenItems((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  return <section className="outline-block summary-outline-section">
    <SummarySectionHeading icon="list" label={label} />
    <div className="summary-outline-list">
      {items.map((item, index) => {
        const open = openItems.has(index);
        const regionId = `${regionPrefix}-summary-outline-${index}`;
        const titleId = `${regionId}-title`;
        const timestamp = timeLabel(item.startSeconds);
        return <Fragment key={`${item.title}-${index}`}>
          {item.group && item.group !== items[index - 1]?.group ? <h3 className={`summary-outline-group ${styles.groupHeading}`}><TranslatedCopy source={item.group} translation={item.translatedGroup} mode={item.translationMode} /></h3> : null}
          <article className="summary-outline-item" data-state={open ? "open" : "closed"} data-workspace-scroll-anchor={`summary-outline-${index}`}>
          <div className="summary-outline-header">
            <button
              className="summary-outline-toggle"
              type="button"
              aria-expanded={open}
              aria-controls={regionId}
              aria-labelledby={titleId}
              onClick={() => toggleItem(index)}
            />
            <span className="summary-outline-copy">
              <span className="summary-outline-meta">
                <button className="summary-outline-play timestamp-pill" type="button" disabled={item.startSeconds == null} onClick={() => seek(item.startSeconds)} aria-label={text(`从 ${timestamp} 播放`, `Play from ${timestamp}`)}><AppIcon name="play" size={16} /><span>{timestamp}</span></button>
                <button className="summary-outline-locate" type="button" disabled={item.startSeconds == null} onClick={(event) => locate(item.startSeconds, event.currentTarget.closest<HTMLElement>("[data-workspace-scroll-anchor]"))} aria-label={text(`在逐字稿中定位 ${timestamp}`, `Locate ${timestamp} in transcript`)}><AppIcon name="crosshair" size={16} /></button>
              </span>
              <h3 id={titleId}><TranslatedCopy source={item.title} translation={item.translatedTitle} mode={item.translationMode} /></h3>
            </span>
            <AppIcon className="summary-outline-chevron" name="chevron-down" size={20} />
          </div>
          <div className="summary-outline-region" data-state={open ? "open" : "closed"} id={regionId} role="region" aria-hidden={!open}>
            <div className="summary-outline-region-inner"><p><TranslatedCopy source={item.preview || ""} translation={item.translatedPreview} mode={item.translationMode} /></p></div>
          </div>
        </article></Fragment>;
      })}
    </div>
  </section>;
}

type SummaryQaEntry = {
  question: string;
  answer: string;
  translatedQuestion?: string | null;
  translatedAnswer?: string | null;
  translationMode?: EpisodeTranslationDisplayMode;
};

function SummaryQaList({ label, items }: { label: string; items: SummaryQaEntry[] }) {
  if (!items.length) return null;
  return <section className="ai-qa summary-qa-section">
    <SummarySectionHeading icon="circle-question" label={label} />
    <div className="qa-list">{items.map((item, index) => <article className="qa-pair" key={`${item.question}-${index}`}>
      <div className="qa-question-row"><h3><span>Q:</span><TranslatedCopy source={item.question} translation={item.translatedQuestion} mode={item.translationMode} translationPrefix="Q:" /></h3></div>
      <div className="qa-answer"><p><span className="qa-answer-prefix">A:</span>{"\u00a0"}<TranslatedCopy source={item.answer} translation={item.translatedAnswer} mode={item.translationMode} translationPrefix="A:" /></p></div>
    </article>)}</div>
  </section>;
}

function AIProvenance({ artifact, action }: { artifact: AIArtifact<unknown>; action?: ReactNode }) {
  const { text } = useLanguage();
  return <div className="ai-provenance"><div className="ai-provenance-result"><span><AppIcon name="sparkles" size={14} />{text("上次生成", "Last generated")}</span><strong>{artifact.provider} · {artifact.model}</strong><small>{artifact.prompt_version ? `${artifact.prompt_version} · ` : ""}{artifact.api_mode} · {artifact.reasoning_effort} · {artifact.latency_ms ? `${(artifact.latency_ms / 1000).toFixed(1)}s` : "--"}</small></div>{action}</div>;
}


export function AIKnowledgeSummary({
  artifact,
  seek,
  locate,
  translation,
  translationMode = "hidden",
}: {
  artifact: AIArtifact<AIKnowledge>;
  sentences: TranscriptSentence[];
  translation?: EpisodeTranslationOutput | null;
  translationMode?: EpisodeTranslationDisplayMode;
} & SummaryNavigationProps) {
  const { text } = useLanguage();
  const output = artifact.display_output ?? artifact.output;
  const outline = output.outline || [];
  const translatedOutline = translatedChapterEntries(output, translation);
  return <div className="summary-view">
    <p className={`summary-lead ${styles.summaryText}`}><TranslatedCopy source={output.summary || ""} translation={translation?.summary} mode={translationMode} /></p>
    {output.takeaways?.length ? <section className="summary-section">
      <SummarySectionHeading icon="bike" label={text("关键要点", "Takeaways")} />
      <ul className="summary-takeaway-list">{output.takeaways.map((item, index) => <Fragment key={`${item}-${index}`}>
        <li>{translationMode === "translation_only" ? translation?.takeaways[index] || item : item}</li>
        {translationMode === "bilingual" && translation?.takeaways[index] && translation.takeaways[index] !== item ? <li className="episode-translation-secondary-copy">{translation.takeaways[index]}</li> : null}
      </Fragment>)}</ul>
    </section> : null}
    <SummaryOutlineList
      label={text("内容提纲", "Outlines")}
      items={outline.map((item, index) => ({
        title: item.title,
        group: item.group,
        preview: item.preview,
        translatedTitle: translatedOutline[index]?.title,
        translatedGroup: translatedOutline[index]?.group,
        translatedPreview: translatedOutline[index]?.preview,
        translationMode,
        startSeconds: item.start_seconds ?? item.timestamp,
      }))}
      seek={seek}
      locate={locate}
    />
    <SummaryQaList
      label={text("问答", "Q & A")}
      items={(output.qa || []).map((item, index) => ({
        question: item.question,
        answer: item.answer,
        translatedQuestion: translation?.qa[index]?.question,
        translatedAnswer: translation?.qa[index]?.answer,
        translationMode,
      }))}
    />
  </div>;
}

function TranslatedCopy({
  source,
  translation,
  mode = "hidden",
  translationPrefix,
}: {
  source: string;
  translation?: string | null;
  mode?: EpisodeTranslationDisplayMode;
  translationPrefix?: string;
}) {
  const translated = translation?.trim() || "";
  if (mode === "translation_only") {
    return <span className="episode-translation-only-copy">{translated || source}</span>;
  }
  return <><span className="episode-translation-source-copy">{source}</span>{mode === "bilingual" && translated && translated !== source ? <span className="episode-translation-secondary-copy">{translationPrefix ? `${translationPrefix}\u00a0` : ""}{translated}</span> : null}</>;
}

export function AIReviewPanel({ artifact, seek }: { artifact: AIArtifact<AIReview>; seek: (value?: number | null) => void }) {
  const { text } = useLanguage();
  const issues = artifact.output.issues || [];
  return <section className="ai-review-panel"><AIProvenance artifact={artifact} /><div className="section-heading"><div><span className="eyebrow">{text("只读风险复核", "Read-only risk review")}</span><h2>{artifact.output.verdict || text("已完成", "Completed")}</h2></div><span className={issues.length ? "quality-warn" : "quality-pass"}>{issues.length} {text("项", "issues")}</span></div><p className="ai-review-boundary">{text("该模型没有直接听音频，不能替代本地音频审校。它只标记文本风险，绝不会自动改写忠实稿。", "This model did not listen to the audio and cannot replace local audio review. It only flags text risks and never edits the faithful transcript.")}</p>{artifact.output.limitations?.length ? <ul>{artifact.output.limitations.map((item) => <li key={item}>{item}</li>)}</ul> : null}<div>{issues.map((issue, index) => <article key={`${issue.type}-${index}`}><button onClick={() => seek(issue.start_seconds)}>▶ {timeLabel(issue.start_seconds)}</button><div><span className="eyebrow">{issue.type} · {issue.severity}</span><strong>{issue.corrected_quote || issue.raw_quote || text("待回听片段", "Span to review")}</strong><p>{issue.reason}</p>{issue.suggestion ? <small>{text("建议：", "Suggestion: ")}{issue.suggestion}</small> : null}{issue.needs_audio_review ? <em>NEEDS_AUDIO_REVIEW</em> : null}</div></article>)}</div></section>;
}
