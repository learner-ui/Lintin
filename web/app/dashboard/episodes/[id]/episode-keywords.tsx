"use client";

import { useLanguage } from "../../../../components/LanguageProvider";
import type {
  AIKnowledge,
  EpisodeDetail,
  EpisodeTranslationDisplayMode,
  EpisodeTranslationOutput,
  Segment,
} from "./episode-types";

type AIKeyword = NonNullable<AIKnowledge["keywords"]>[number];
type InsightKeyword = EpisodeDetail["insights"]["keywords"][number];

type KeywordViewItem = {
  keyword: string;
  explanation: string;
  translatedKeyword?: string;
  translatedExplanation?: string;
};

export function EpisodeKeywords({
  aiKeywords,
  fallbackKeywords,
  segments,
  translatedKeywords,
  translationMode = "hidden",
}: {
  aiKeywords?: AIKnowledge["keywords"] | null;
  fallbackKeywords: InsightKeyword[];
  segments: Segment[];
  translatedKeywords?: EpisodeTranslationOutput["keywords"] | null;
  translationMode?: EpisodeTranslationDisplayMode;
}) {
  const { text } = useLanguage();
  const items = aiKeywords?.length
    ? aiKeywords.map((item, index) => toAIKeyword(item, translatedKeywords?.[index]))
    : fallbackKeywords.map((item) => toInsightKeyword(item, segments, text));

  if (!items.length) {
    return <div className="episode-keywords-empty" role="status">{text("还没有可显示的关键词。", "No keywords are available yet.")}</div>;
  }

  return <div className="episode-keywords" data-testid="episode-keywords">
    {items.map((item, index) => <KeywordItem
      key={`${item.keyword}-${index}`}
      item={item}
      translationMode={translationMode}
    />)}
  </div>;
}

function KeywordItem({ item, translationMode }: { item: KeywordViewItem; translationMode: EpisodeTranslationDisplayMode }) {
  return <article className="episode-keyword-item" data-keyword={item.keyword}>
    <span className="episode-keyword-title"><span className="episode-keyword-icon" aria-hidden="true">💡</span><span className="episode-keyword-copy"><KeywordTranslation source={item.keyword} translated={item.translatedKeyword} mode={translationMode} /></span></span>
    <div className="episode-keyword-description"><p><KeywordTranslation source={item.explanation} translated={item.translatedExplanation} mode={translationMode} /></p></div>
  </article>;
}

function toAIKeyword(item: AIKeyword, translation?: EpisodeTranslationOutput["keywords"][number]): KeywordViewItem {
  return {
    keyword: item.keyword,
    explanation: item.explanation || item.source_quote || "",
    translatedKeyword: translation?.keyword,
    translatedExplanation: translation?.explanation,
  };
}

function KeywordTranslation({ source, translated, mode }: { source: string; translated?: string; mode: EpisodeTranslationDisplayMode }) {
  if (mode === "translation_only") return <span className="episode-translation-only-copy">{translated || source}</span>;
  return <><span className="episode-translation-source-copy">{source}</span>{mode === "bilingual" && translated && translated !== source ? <span className="episode-translation-secondary-copy">{translated}</span> : null}</>;
}

function toInsightKeyword(item: InsightKeyword, segments: Segment[], text: (zh: string, en: string) => string): KeywordViewItem {
  const evidence = segments.find((segment) => normalize(segment.text).includes(normalize(item.keyword)));
  return {
    keyword: item.keyword,
    explanation: evidence?.text || text("该词来自忠实逐字稿的章节结构。", "This term comes from the faithful transcript structure."),
  };
}

function normalize(value: string): string {
  return value.toLocaleLowerCase().replace(/[^\p{L}\p{N}%]+/gu, "");
}
