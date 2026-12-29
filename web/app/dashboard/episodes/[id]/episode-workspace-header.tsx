"use client";
import Link from "../../../../features/accounts/episode-link";
import { useEpisodeLivePlayback } from "../../../../components/PlayerProvider";
import { EpisodePlaybackProgress, EpisodeWorkspaceHeaderSurface, type EpisodeWorkspaceHeaderProps } from "./episode-workspace-header-surface";

function LiveEpisodeProgress({ episodeId, duration }: { episodeId: number; duration: number }) {
  const live = useEpisodeLivePlayback(episodeId);
  const playbackDuration = Math.max(1, live?.duration || duration || 1);
  const playbackPosition = Math.min(playbackDuration, Math.max(0, live?.position ?? 0));
  return <EpisodePlaybackProgress playbackDuration={playbackDuration} playbackPosition={playbackPosition} />;
}

export function EpisodeWorkspaceHeader(props: EpisodeWorkspaceHeaderProps) {
  return (
    <EpisodeWorkspaceHeaderSurface
      {...props}
      Link={Link}
      playbackProgress={<LiveEpisodeProgress episodeId={props.detail.episode.id} duration={props.playbackDuration} />}
    />
  );
}
