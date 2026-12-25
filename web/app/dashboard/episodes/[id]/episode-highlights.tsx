"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { AppIcon } from "../../../../components/AppIcon";
import { useLanguage } from "../../../../components/LanguageProvider";
import { timeLabel } from "../../../../../packages/podcast-domain/src/time-label";
import { resolveTranscriptEvidence, resolveTranscriptQuoteStart } from "../../../../lib/transcript-evidence";
import type {
  AIKnowledge,
  EpisodeDetail,
  EpisodeTranslationDisplayMode,
  EpisodeTranslationOutput,
} from "./episode-types";
import { TranscriptHighlightDialog, type TranscriptHighlightActions } from "./transcript-highlight-dialog";
import type { TranscriptSentence } from "./transcript-reader";

type KnowledgeHighlight = NonNullable<AIKnowledge["highlights"]>[number];

type ResolvedHighlight = KnowledgeHighlight & {
  sentence: TranscriptSentence | null;
  startSeconds: number | null;
};

type EpisodeHighlightsProps = {
  episodeTitle: string;
  podcastTitle: string;
  podcastImageUrl?: string | null;
  aiHighlights?: AIKnowledge["highlights"] | null;
  savedHighlights: EpisodeDetail["highlights"];
  sentences: TranscriptSentence[];
  seek: (value?: number | null) => void;
  locate: (value?: number | null, anchor?: HTMLElement | null) => void;
  onDelete: (id: number) => Promise<void>;
  onNotice: (message: string, kind?: "success" | "error") => void;
  translatedHighlights?: EpisodeTranslationOutput["highlights"] | null;
  translationMode?: EpisodeTranslationDisplayMode;
  highlightActions?: TranscriptHighlightActions;
};

function finiteTime(value?: number | null): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function resolveHighlights(
  highlights: KnowledgeHighlight[],
  sentences: TranscriptSentence[],
): ResolvedHighlight[] {
  let chronologicalFloor = Number.NEGATIVE_INFINITY;
  return highlights.map((highlight) => {
    const explicitTime = finiteTime(highlight.start_seconds);
    const quoteStart = resolveTranscriptQuoteStart(highlight.source_quote || highlight.text, sentences, {
      afterSeconds: chronologicalFloor, nearSeconds: explicitTime,
    });
    if (quoteStart) {
      chronologicalFloor = quoteStart.startSeconds;
      return { ...highlight, sentence: quoteStart.sentence, startSeconds: quoteStart.startSeconds };
    }
    if (explicitTime != null) {
      chronologicalFloor = explicitTime;
      const sentence = sentences
        .filter((item) => item.kind === "sentence")
        .reduce<TranscriptSentence | null>((nearest, item) => {
          if (!nearest) return item;
          return Math.abs(item.start_seconds - explicitTime) < Math.abs(nearest.start_seconds - explicitTime)
            ? item
            : nearest;
        }, null);
      return { ...highlight, sentence, startSeconds: explicitTime };
    }

    const match = resolveTranscriptEvidence(highlight.text, sentences, { afterSeconds: chronologicalFloor });
    if (!match) return { ...highlight, sentence: null, startSeconds: null };
    chronologicalFloor = match.startSeconds;
    return { ...highlight, sentence: match.sentence, startSeconds: match.startSeconds };
  });
}

export function EpisodeHighlights({
  episodeTitle,
  podcastTitle,
  podcastImageUrl,
  aiHighlights,
  savedHighlights,
  sentences,
  seek,
  locate,
  onDelete,
  onNotice,
  translatedHighlights,
  highlightActions,
  translationMode = "hidden",
}: EpisodeHighlightsProps) {
  const { text } = useLanguage();
  const [sharedHighlight, setSharedHighlight] = useState<ResolvedHighlight | null>(null);
  const shareTriggerRef = useRef<HTMLButtonElement | null>(null);
  const resolvedHighlights = useMemo(
    () => resolveHighlights(aiHighlights || [], sentences),
    [aiHighlights, sentences],
  );

  const closeShare = useCallback(() => {
    setSharedHighlight(null);
    window.requestAnimationFrame(() => shareTriggerRef.current?.focus());
  }, []);

  function shareHighlight(item: ResolvedHighlight, trigger: HTMLButtonElement) {
    if (item.startSeconds == null || !item.sentence) return;
    shareTriggerRef.current = trigger;
    setSharedHighlight(item);
  }

  return <div className="episode-highlights">
    {resolvedHighlights.length ? <div className="episode-highlight-list">
      {resolvedHighlights.map((item, index) => {
        const resolved = item.startSeconds != null && item.sentence != null;
        const timestamp = resolved ? timeLabel(item.startSeconds).padStart(5, "0") : "—";
        const anchor = `episode-highlight-${index}`;
        return <article className="episode-highlight-card" data-workspace-scroll-anchor={anchor} key={`${item.text}-${index}`}>
          {translationMode !== "translation_only" || !translatedHighlights?.[index]?.text ? <blockquote><span className="episode-translation-source-copy">{item.text}</span></blockquote> : null}
          {translationMode !== "hidden" && translatedHighlights?.[index]?.text ? <blockquote className={translationMode === "translation_only" ? "episode-highlight-translation is-only" : "episode-highlight-translation"}>{translatedHighlights[index].text}</blockquote> : null}
          <div className="episode-highlight-actions" aria-label={text("高亮操作", "Highlight actions")}>
            <div className="episode-highlight-source-actions">
              <button
                className="episode-highlight-play"
                type="button"
                disabled={!resolved}
                onClick={() => seek(item.startSeconds)}
                aria-label={resolved ? text(`从 ${timestamp} 播放`, `Play from ${timestamp}`) : text("未找到可播放的逐字稿位置", "No transcript position available to play")}
              ><AppIcon name="circle-play" size={16} /><span>{timestamp}</span></button>
              <button
                className="episode-highlight-locate"
                type="button"
                disabled={!resolved}
                onClick={(event) => locate(item.startSeconds, event.currentTarget.closest<HTMLElement>("[data-workspace-scroll-anchor]"))}
                aria-label={resolved ? text(`在逐字稿中定位 ${timestamp}`, `Locate ${timestamp} in transcript`) : text("未找到对应逐字稿", "No matching transcript evidence")}
              ><AppIcon name="crosshair" size={16} /></button>
            </div>
            <button
              className="episode-highlight-share"
              type="button"
              disabled={!resolved}
              onClick={(event) => shareHighlight(item, event.currentTarget)}
              aria-label={resolved ? text(`分享 ${timestamp} 的高亮`, `Share highlight at ${timestamp}`) : text("没有可分享的逐字稿位置", "No transcript position available to share")}
            ><AppIcon name="share-up" size={16} /></button>
          </div>
        </article>;
      })}
    </div> : <p className="episode-highlight-empty">{text("这期节目还没有可显示的高亮。", "This episode does not have any highlights yet.")}</p>}

    {savedHighlights.length ? <section className="episode-saved-highlights" aria-labelledby="episode-saved-highlights-title">
      <h2 id="episode-saved-highlights-title">{text("本机保存", "Saved locally")}</h2>
      <div>{savedHighlights.map((item) => <article key={item.id}>
        <button type="button" onClick={() => seek(item.start_seconds)} disabled={finiteTime(item.start_seconds) == null}>
          <strong>{item.selected_text}</strong><span>{finiteTime(item.start_seconds) == null ? "—" : timeLabel(item.start_seconds)}</span>
        </button>
        <button type="button" onClick={() => void onDelete(item.id)} aria-label={text("删除本机高亮", "Delete saved highlight")}><AppIcon name="trash" size={15} /></button>
      </article>)}</div>
    </section> : null}

    {sharedHighlight?.sentence && sharedHighlight.startSeconds != null ? <TranscriptHighlightDialog
      sentence={{ ...sharedHighlight.sentence, text: sharedHighlight.text, start_seconds: sharedHighlight.startSeconds }}
      episodeTitle={episodeTitle}
      podcastTitle={podcastTitle}
      podcastImageUrl={podcastImageUrl}
      onClose={closeShare}
      onNotice={onNotice}
      actions={highlightActions}
    /> : null}
  </div>;
}
