"use client";
import { episodeCoverUrl } from "../../../../lib/episode-presentation";
import { EpisodePreviewBanner } from "../../../../features/accounts/episode-preview-banner";

import { Suspense, lazy, type RefObject } from "react";
import { type AppIconName } from "../../../../components/AppIcon";
import { EpisodeWorkspaceNavigation } from "./episode-workspace-navigation";
export { EpisodeWorkspaceNavigation } from "./episode-workspace-navigation";
import { useLanguage } from "../../../../components/LanguageProvider";
import { AIKnowledgeSummary, AIReviewPanel, SummaryView } from "./episode-summary";

const PodcastMindmap = lazy(() =>
  import("../../../../components/PodcastMindmap").then((module) => ({ default: module.PodcastMindmap })),
);
import { EpisodeClips } from "./episode-clips";
import { createListOverHttp } from "../../lists/list-create-api";
import { EpisodeHighlights } from "./episode-highlights";
import { EpisodeKeywords } from "./episode-keywords";
import { EpisodeShownotes } from "./episode-shownotes";
import { LiveTranscriptReader, type LiveTranscriptReaderProps } from "./episode-workspace-side-panels";
import { TranscriptGeneration } from "./episode-unprocessed-state";
import type {
  AIKnowledge,
  EpisodeDetail,
  EpisodeTranslationDisplayMode,
  EpisodeTranslationOutput,
  NamedList,
  OutlineItem,
  ProcessingJob,
  WorkspaceMode,
  WorkspaceTab,
} from "./episode-types";

type EpisodeWorkspaceContentProps = {
  previewSignInHref?: string;
  detail: EpisodeDetail;
  activeWorkspaceMode: WorkspaceMode;
  effectiveWorkspaceTab: WorkspaceTab;
  visibleTabs: Array<[WorkspaceTab, string, AppIconName]>;
  stickyNavRef: RefObject<HTMLDivElement | null>;
  selectWorkspaceTab: (value: WorkspaceTab) => void;
  selectWorkspaceMode: (value: WorkspaceMode) => void;
  displayedMindmap: NonNullable<AIKnowledge["mindmap"]>;
  displayedMindmapOutline: OutlineItem[];
  activeTranslation: EpisodeTranslationOutput | null;
  effectiveTranslationMode: EpisodeTranslationDisplayMode;
  transcriptReaderProps: Omit<LiveTranscriptReaderProps, "variant">;
  processingJob: ProcessingJob | null;
  lists: NamedList[];
  onDeleteClip: (clip: EpisodeDetail["clips"][number], signal?: AbortSignal) => Promise<void>;
  onExportClips: (format: "readwise" | "notion" | "markdown") => Promise<void>;
  onOpenClipLists: () => Promise<void>;
  onPlayClip: (clip: EpisodeDetail["clips"][number]) => void;
  onReviewAllClips: () => void;
  onSetClipList: (clip: EpisodeDetail["clips"][number], list: NamedList | null) => Promise<void>;
  clipExcerpt: (clip: EpisodeDetail["clips"][number]) => string;
  onDeleteHighlight: (id: number) => Promise<void>;
  onHighlightNotice: (message: string, kind?: "success" | "error") => void;
  seek: (seconds?: number | null) => void;
  locateTranscript: (seconds?: number | null, anchor?: HTMLElement | null) => void;
  onMindmapDownload?: (blob: Blob, filename: string) => void;
  requestProcessConfirmation: (trigger: HTMLButtonElement, mode: "draft" | "faithful", includeAI: boolean) => void;
};

export function EpisodeWorkspaceContent({
  previewSignInHref,
  detail,
  activeWorkspaceMode,
  effectiveWorkspaceTab,
  visibleTabs,
  stickyNavRef,
  selectWorkspaceTab,
  selectWorkspaceMode,
  displayedMindmap,
  displayedMindmapOutline,
  activeTranslation,
  effectiveTranslationMode,
  transcriptReaderProps,
  processingJob,
  lists,
  onDeleteClip,
  onExportClips,
  onOpenClipLists,
  onPlayClip,
  onReviewAllClips,
  onSetClipList,
  clipExcerpt,
  onDeleteHighlight,
  onHighlightNotice,
  seek,
  locateTranscript,
  onMindmapDownload,
  requestProcessConfirmation,
}: EpisodeWorkspaceContentProps) {
  const { text } = useLanguage();
  const { episode, insights } = detail;
  return <>
    <EpisodeWorkspaceNavigation stickyNavRef={stickyNavRef} visibleTabs={visibleTabs} effectiveWorkspaceTab={effectiveWorkspaceTab} activeWorkspaceMode={activeWorkspaceMode} selectWorkspaceTab={selectWorkspaceTab} selectWorkspaceMode={selectWorkspaceMode} />

    <section className={`workspace-content workspace-content-${effectiveWorkspaceTab}`}>
      {previewSignInHref && <EpisodePreviewBanner href={previewSignInHref} />}
      {effectiveWorkspaceTab === "summary" ? detail.ai.knowledge ? <AIKnowledgeSummary
        artifact={detail.ai.knowledge}
        sentences={detail.sentences}
        seek={seek}
        locate={locateTranscript}
        translation={activeTranslation}
        translationMode={effectiveTranslationMode}
      /> : <SummaryView insights={insights} seek={seek} locate={locateTranscript} /> : null}
      {effectiveWorkspaceTab === "mindmap" ? <Suspense fallback={null}><PodcastMindmap onDownload={onMindmapDownload} mindmap={displayedMindmap} outline={displayedMindmapOutline} transcriptSentences={detail.sentences} translationMode={effectiveTranslationMode} episodeTitle={effectiveTranslationMode === "hidden" ? detail.episode.title : displayedMindmap.name} locate={locateTranscript} /></Suspense> : null}
      {effectiveWorkspaceTab === "transcript" ? (
        <div className="transcript-view">
          {detail.ai.review ? <AIReviewPanel artifact={detail.ai.review} seek={seek} /> : null}
          {detail.sentences.length ? <LiveTranscriptReader {...transcriptReaderProps} /> : !processingJob || !["PENDING", "RUNNING"].includes(processingJob.status) ? <TranscriptGeneration start={(trigger) => requestProcessConfirmation(trigger, "draft", false)} /> : null}
        </div>
      ) : null}
      {effectiveWorkspaceTab === "clips" ? <EpisodeClips
        clips={detail.clips}
        episode={{ id: episode.id, title: detail.title, podcastTitle: episode.podcast_title, imageUrl: episodeCoverUrl(episode), publishedAt: episode.published_at }}
        lists={lists}
        excerptFor={clipExcerpt}
        onDelete={onDeleteClip}
        onExportAll={onExportClips}
        onOpenLists={onOpenClipLists}
        onPlay={onPlayClip}
        onReviewAll={onReviewAllClips}
        onSetList={onSetClipList}
        createList={createListOverHttp}
      /> : null}
      {effectiveWorkspaceTab === "keywords" ? <EpisodeKeywords
        aiKeywords={detail.ai.knowledge?.output.keywords}
        fallbackKeywords={insights.keywords}
        segments={detail.segments}
        translatedKeywords={activeTranslation?.keywords}
        translationMode={effectiveTranslationMode}
      /> : null}
      {effectiveWorkspaceTab === "highlights" ? <EpisodeHighlights
        episodeTitle={detail.title}
        podcastTitle={episode.podcast_title}
        podcastImageUrl={episode.podcast_image_url}
        aiHighlights={detail.ai.knowledge?.output.highlights}
        savedHighlights={detail.highlights}
        sentences={detail.sentences}
        seek={seek}
        locate={locateTranscript}
        onDelete={onDeleteHighlight}
        onNotice={onHighlightNotice}
        translatedHighlights={activeTranslation?.highlights}
        translationMode={effectiveTranslationMode}
      /> : null}
      {effectiveWorkspaceTab === "shownotes" ? <EpisodeShownotes title={detail.title} description={episode.description} descriptionHtml={episode.description_html} plainText={detail.media.kind === "youtube"} duration={episode.duration_seconds} seek={seek} text={text} /> : null}
    </section>
  </>;
}
