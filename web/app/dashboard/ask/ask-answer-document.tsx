"use client";

/* eslint-disable @next/next/no-img-element -- Podcast cover URLs come from arbitrary RSS hosts. */

import { ShellLink as Link } from "../../../components/ShellPlatform";
import { ShellImage as Image } from "../../../components/ShellPlatform";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppIcon } from "../../../components/AppIcon";
import { useDashboardScrollChrome } from "../../../components/DashboardScrollChrome";
import { useLanguage } from "../../../components/LanguageProvider";
import { timeLabel } from "../../../../packages/podcast-domain/src/time-label";
import { dateLabel } from "../../../../packages/podcast-domain/src/date-label";
import type { AskSource, Citation } from "./ask-types";
import { citedGuideEpisodes, guideEpisodeHref } from "./ask-guide-episodes";
import { AskAnswerMarkdown } from "./ask-answer-markdown";
import styles from "./ask-query-motion.module.css";
import recommendationStyles from "./ask-recommendations.module.css";

type AskAnswerDocumentProps<S extends AskSource> = {
  answer: string;
  citations: S[];
  onOpenSource: (source: S, number: number) => void;
  onShare: () => void;
  onAskRelated: (question: string) => void;
  question: string;
  /** "guide": the podcast guide's answer comes first, then the episodes it cites. */
  variant?: "transcript" | "guide";
};

function sourceTimeLabel(seconds: number) {
  const label = timeLabel(seconds);
  return label.includes(":") && label.length < 5 ? label.padStart(5, "0") : label;
}

export function AskAnswerDocument<S extends AskSource = Citation>({ answer, citations, onOpenSource, onShare, onAskRelated, question, variant = "transcript" }: AskAnswerDocumentProps<S>) {
  const { locale, text } = useLanguage();
  const guide = variant === "guide";
  const recommended = useMemo(() => guide ? citedGuideEpisodes(answer, citations) : [], [answer, citations, guide]);
  const citationLabel = useMemo(() => {
    if (!guide) return undefined;
    const labels = new Map(recommended.map(({ number, label }) => [number, label]));
    return (number: number) => labels.get(number);
  }, [guide, recommended]);
  const [expanded, setExpanded] = useState(false);
  const questionRef = useRef<HTMLHeadingElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const [previewCount, setPreviewCount] = useState(4);
  const [overflowing, setOverflowing] = useState(false);
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid || expanded) return;
    const measure = () => {
      const bottom = grid.getBoundingClientRect().top + 392;
      setPreviewCount([...grid.children].filter((card) => card.getBoundingClientRect().bottom <= bottom + 1).length);
      setOverflowing(grid.scrollHeight > 392);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [citations, expanded]);
  const hasSupportedAnswer = !guide && citations.length > 0 && !/证据不足|没有找到足够相关|insufficient evidence|not enough relevant/i.test(answer.slice(0, 160));
  const relatedQuestions = hasSupportedAnswer ? [
    text(`关于“${question}”，这些来源有哪些不同观点？`, `What perspectives do these sources offer on “${question}”?`),
    text(`关于“${question}”，这些播客还给出了哪些具体案例？`, `What concrete examples do these podcasts discuss about “${question}”?`),
    text(`关于“${question}”，哪些结论还需要更多原文证据？`, `Which conclusions about “${question}” need more evidence from the transcripts?`),
  ] : [];
  const chromeContext = useMemo(() => ({
    kind: "ask" as const,
    label: question,
  }), [question]);
  useDashboardScrollChrome({
    context: chromeContext,
    titleAnchorRef: questionRef,
  });

  return (
    <article className={`ask-answer-document ${styles.result}`}>
      <header className="ask-answer-document-header">
        <div className="ask-answer-question">
          <AppIcon name="ask-question" size={30} />
          <h1 ref={questionRef}>{question}</h1>
        </div>
        <button className="ask-answer-share" type="button" onClick={onShare} aria-label={text("分享", "Share")}>
          <AppIcon name="share-up" size={17} />
          <span>{text("分享", "Share")}</span>
        </button>
      </header>

      <div className="ask-answer-divider" />

      {guide ? null : <section className={`ask-answer-sources ${styles.preview}`} aria-labelledby="ask-answer-sources-heading">
        <h2 id="ask-answer-sources-heading"><AppIcon name="library" size={20} />{text("来源", "Sources")}</h2>
        {citations.length ? (
          <div ref={gridRef} className={`ask-answer-source-grid${expanded ? "" : ` ${styles.grid}`}`}>
            {citations.map((citation, index) => (
              <button
                className="ask-answer-source-card"
                type="button"
                inert={!expanded && index >= previewCount}
                aria-hidden={!expanded && index >= previewCount ? true : undefined}
                key={`${citation.episode_id}-${citation.start_seconds}-${index}`}
                onClick={() => onOpenSource(citation, index + 1)}
                aria-label={text(`打开来源 ${index + 1}`, `Open source ${index + 1}`)}
              >
                <span className="ask-answer-source-meta">
                  <b>{index + 1}</b>
                  <span><AppIcon name="podcast" size={13} />{citation.podcast_title}</span>
                  <small><AppIcon name="feedback" size={14} />{sourceTimeLabel(citation.start_seconds)}</small>
                </span>
                <span className="ask-answer-source-episode">
                  {citation.podcast_image_url ? <img src={citation.podcast_image_url} alt="" /> : <i aria-hidden="true"><AppIcon name="podcast" size={18} /></i>}
                  <strong>{citation.episode_title}</strong>
                </span>
              </button>
            ))}
          </div>
        ) : <p className="ask-answer-no-sources">{text("没有找到足够相关的原文。", "Not enough relevant source text was found.")}</p>}
        {!expanded && overflowing ? <>
          <div className={styles.fade} aria-hidden="true" />
          <button className="ask-answer-show-more" type="button" onClick={() => setExpanded(true)}>
            {text("显示更多", "Show more")}
          </button>
        </> : null}
      </section>}

      <section className="ask-answer-body" aria-labelledby="ask-answer-body-heading">
        <h2 id="ask-answer-body-heading"><Image className="ask-answer-mark" src="/brand-mark.svg" alt="" width={20} height={20} />{text("回答", "Answer")}</h2>
        <div className="ask-answer-document-copy"><AskAnswerMarkdown answer={answer} citations={citations} onOpenSource={onOpenSource} citationLabel={citationLabel} /></div>
      </section>
      {recommended.length ? <section className={recommendationStyles.recommendations} aria-labelledby="ask-answer-recommendations-heading">
        <h2 id="ask-answer-recommendations-heading"><AppIcon name="podcast" size={20} />{text("推荐收听", "Episodes to listen to")}</h2>
        <div className={recommendationStyles.list}>
          {recommended.map(({ episode, number, label }) => <Link className={recommendationStyles.recommendation} href={guideEpisodeHref(episode)} key={number}>
            {episode.podcast_image_url ? <img className={recommendationStyles.cover} src={episode.podcast_image_url} alt="" /> : <i className={recommendationStyles.cover} aria-hidden="true"><AppIcon name="podcast" size={18} /></i>}
            <span className={recommendationStyles.copy}>
              <span className={recommendationStyles.number}>[{label}]</span>
              <strong className={recommendationStyles.title}>{episode.episode_title}</strong>
              <span className={recommendationStyles.episodeMeta}>{[episode.podcast_title, episode.published_at ? dateLabel(episode.published_at, locale) : ""].filter(Boolean).join(" · ")}</span>
              {episode.text ? <span className={recommendationStyles.episodeNotes}>{episode.text}</span> : null}
            </span>
            <AppIcon className={recommendationStyles.arrow} name="chevron-right" size={16} />
          </Link>)}
        </div>
      </section> : null}
      {relatedQuestions.length ? <section className="ask-answer-related" aria-labelledby="ask-answer-related-heading">
        <h2 id="ask-answer-related-heading"><AppIcon name="ask-question" size={20} />{text("相关问题", "Related")}</h2>
        <ul>{relatedQuestions.map((item) => <li key={item}><button type="button" onClick={() => onAskRelated(item)}>{item}</button></li>)}</ul>
      </section> : null}
      <nav className="ask-answer-footer" aria-label={text("问答导航", "Answer navigation")}>
        <Link href="/dashboard/ask/history"><AppIcon name="archive" size={16} />{text("历史", "History")}</Link>
        <Link href="/dashboard/ask"><AppIcon name="ask" size={16} />{text("提问", "Ask")}</Link>
      </nav>
    </article>
  );
}
