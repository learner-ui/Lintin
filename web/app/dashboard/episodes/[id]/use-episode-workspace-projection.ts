"use client";

import { useMemo } from "react";
import type { AppIconName } from "../../../../components/AppIcon";
import type { TranscriptDisplayLanguage } from "../../../../lib/transcript-blocks";
import type {
  AIKnowledge,
  EpisodeDetail,
  EpisodeTranslationDisplayMode,
  EpisodeTranslationOutput,
  OutlineItem,
  WorkspaceMode,
  WorkspaceTab,
} from "./episode-types";
import {
  projectedMindmap,
  projectedTranslationText,
} from "./episode-translation";
import type { TranscriptReaderProps } from "./transcript-reader";

export type WorkspaceTabEntry = [WorkspaceTab, string, AppIconName];

type UseEpisodeWorkspaceProjectionOptions = {
  detail: EpisodeDetail | null;
  episodeId: number;
  activeWorkspaceMode: WorkspaceMode;
  tabs: WorkspaceTabEntry[];
  activeTime: number;
  playerCurrentId?: number;
  playerDurationSeconds?: number | null;
  playerCurrentTime: number;
  playerPlaying: boolean;
  playerQueueLength: number;
  activeTranslation: EpisodeTranslationOutput | null;
  activeTranslationLanguage: string | null;
  effectiveTranslationMode: EpisodeTranslationDisplayMode;
  sourceLanguage: TranscriptDisplayLanguage;
  sentenceTranslations: Map<string, string>;
  speakerNames: TranscriptReaderProps["speakerNames"];
  transcriptLocateTarget: TranscriptReaderProps["locateTarget"];
  onTranscriptLocateConsumed: TranscriptReaderProps["onLocateConsumed"];
  transcriptFollowPlayback: TranscriptReaderProps["followPlayback"];
  onTranscriptFollowPlaybackChange: TranscriptReaderProps["onFollowPlaybackChange"];
  seek: TranscriptReaderProps["seek"];
  createClip: TranscriptReaderProps["createClip"];
  onMessage: TranscriptReaderProps["onMessage"];
};

export type EpisodeWorkspaceProjection = {
  workspaceReady: boolean;
  episodeChatReady: boolean;
  isYouTubeEpisode: boolean;
  isCurrentEpisode: boolean;
  isInPlaybackQueue: boolean;
  playbackDuration: number;
  playbackPosition: number;
  displayedMindmap: NonNullable<AIKnowledge["mindmap"]>;
  displayedMindmapOutline: OutlineItem[];
  splitLayout: boolean;
  visibleTabs: WorkspaceTabEntry[];
  transcriptReaderProps: Omit<TranscriptReaderProps, "variant">;
};

export function useEpisodeWorkspaceProjection({
  detail,
  episodeId,
  activeWorkspaceMode,
  tabs,
  activeTime,
  playerCurrentId,
  playerDurationSeconds,
  playerCurrentTime,
  playerPlaying,
  playerQueueLength,
  activeTranslation,
  activeTranslationLanguage,
  effectiveTranslationMode,
  sourceLanguage,
  sentenceTranslations,
  speakerNames,
  transcriptLocateTarget,
  onTranscriptLocateConsumed,
  transcriptFollowPlayback,
  onTranscriptFollowPlaybackChange,
  seek,
  createClip,
  onMessage,
}: UseEpisodeWorkspaceProjectionOptions): EpisodeWorkspaceProjection | null {
  return useMemo(() => {
    if (!detail) return null;
    const { episode, insights, state, quality } = detail;
    const isCurrentEpisode = playerCurrentId === episodeId;
    const playbackDuration = Math.max(
      1,
      Number(playerDurationSeconds || episode.duration_seconds || 1),
    );
    const sourceKnowledge = detail.ai.knowledge?.display_output ?? detail.ai.knowledge?.output;
    const displayedMindmap = sourceKnowledge?.mindmap
      ? projectedMindmap(
          sourceKnowledge.mindmap,
          activeTranslation?.mindmap,
          effectiveTranslationMode,
        )
      : insights.mindmap;
    const displayedMindmapOutline = (
      sourceKnowledge?.outline || insights.outline
    ).map((item, index) => ({
      ...item,
      title: projectedTranslationText(
        item.title,
        activeTranslation?.outline[index]?.title || "",
        effectiveTranslationMode,
      ),
      preview: projectedTranslationText(
        item.preview || "",
        activeTranslation?.outline[index]?.preview || "",
        effectiveTranslationMode,
      ),
    }));
    const displayLanguage =
      effectiveTranslationMode === "translation_only" &&
      activeTranslationLanguage
        ? (activeTranslationLanguage as TranscriptDisplayLanguage)
        : sourceLanguage;
    return {
      workspaceReady: Boolean(quality.workspace_ready),
      episodeChatReady: Boolean(
        quality.has_corrected && detail.sentences.length > 0,
      ),
      isYouTubeEpisode: detail.media.kind === "youtube",
      isCurrentEpisode,
      isInPlaybackQueue: Boolean(
        state.queued || (isCurrentEpisode && playerQueueLength > 0),
      ),
      playbackDuration,
      playbackPosition: Math.min(
        playbackDuration,
        Math.max(0, playerCurrentTime),
      ),
      displayedMindmap,
      displayedMindmapOutline,
      splitLayout: activeWorkspaceMode !== "content",
      visibleTabs:
        activeWorkspaceMode === "transcript"
          ? tabs.filter(([value]) => value !== "transcript")
          : tabs,
      transcriptReaderProps: {
        sentences: detail.sentences,
        speakerNames,
        activeTime,
        playing: isCurrentEpisode && playerPlaying,
        episodeTitle: detail.title,
        seek,
        createClip,
        onMessage,
        podcastTitle: episode.podcast_title,
        podcastImageUrl: episode.podcast_image_url,
        locateTarget: transcriptLocateTarget,
        onLocateConsumed: onTranscriptLocateConsumed,
        followPlayback: transcriptFollowPlayback,
        onFollowPlaybackChange: onTranscriptFollowPlaybackChange,
        translations: sentenceTranslations,
        translationMode: effectiveTranslationMode,
        displayLanguage,
      },
    };
  }, [
    activeTime,
    activeTranslation,
    activeTranslationLanguage,
    activeWorkspaceMode,
    createClip,
    detail,
    effectiveTranslationMode,
    episodeId,
    onMessage,
    onTranscriptFollowPlaybackChange,
    onTranscriptLocateConsumed,
    playerCurrentId,
    playerCurrentTime,
    playerDurationSeconds,
    playerPlaying,
    playerQueueLength,
    seek,
    sentenceTranslations,
    speakerNames,
    sourceLanguage,
    tabs,
    transcriptFollowPlayback,
    transcriptLocateTarget,
  ]);
}
