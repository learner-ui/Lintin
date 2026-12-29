"use client";
import { episodeCoverUrl } from "../../../../lib/episode-presentation";
import { useEffect } from "react";
import { WorkspaceTranscriptPanelSurface, WorkspacePlayerPanelSurface } from "./episode-workspace-panel-surfaces";
import { useEpisodeLivePlayback, usePlayerControl, type PlayerEpisode } from "../../../../components/PlayerProvider";
import type { EpisodeDetail } from "./episode-types";
import { TranscriptReader, type TranscriptReaderProps } from "./transcript-reader";

export type LiveTranscriptReaderProps = Omit<TranscriptReaderProps, "activeTime"> & {
  episodeId: number;
  idleTime?: number;
};

export function LiveTranscriptReader({
  episodeId,
  idleTime = 0,
  ...readerProps
}: LiveTranscriptReaderProps) {
  const livePlayback = useEpisodeLivePlayback(episodeId);
  return <TranscriptReader {...readerProps} activeTime={livePlayback ? livePlayback.position : idleTime} />;
}

export function asPlayerEpisode(detail: EpisodeDetail): PlayerEpisode {
  return {
    id: detail.episode.id, title: detail.title, podcastTitle: detail.episode.podcast_title,
    imageUrl: episodeCoverUrl(detail.episode), durationSeconds: detail.episode.duration_seconds,
    media: { kind: detail.media.kind, sourceUrl: detail.media.source_url, youtubeVideoId: detail.media.youtube_video_id },
  };
}

export function WorkspaceTranscriptPanel({
  close,
  swap,
  ...readerProps
}: Omit<LiveTranscriptReaderProps, "variant"> & { close: () => void; swap: () => void }) {
  return <WorkspaceTranscriptPanelSurface close={close} swap={swap}>
    <LiveTranscriptReader {...readerProps} variant="panel" />
  </WorkspaceTranscriptPanelSurface>;
}

export function WorkspacePlayerPanel({
  openTranscript,
  swap,
}: {
  detail: EpisodeDetail;
  activeTime?: number;
  openTranscript: (episode: PlayerEpisode, seconds: number) => boolean | void;
  swap: () => void;
}) {
  const player = usePlayerControl();
  const registerWorkspaceTranscriptHandler = player.registerWorkspaceTranscriptHandler;

  useEffect(
    () => registerWorkspaceTranscriptHandler(openTranscript),
    [openTranscript, registerWorkspaceTranscriptHandler],
  );

  // The global player occupies this column only after an item is selected.
  // Choosing a layout must not create a second player from the viewed episode.
  return <WorkspacePlayerPanelSurface swap={swap} />;
}
