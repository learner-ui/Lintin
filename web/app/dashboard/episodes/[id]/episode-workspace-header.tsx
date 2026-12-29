"use client";
import Link from "../../../../features/accounts/episode-link";
import { useEpisodeLivePlayback } from "../../../../components/PlayerProvider";
import { EpisodeWorkspaceHeaderSurface, type EpisodeWorkspaceHeaderProps } from "./episode-workspace-header-surface";

export function EpisodeWorkspaceHeader({
  playbackDuration,
  ...props
}: Omit<EpisodeWorkspaceHeaderProps, "playbackPosition">) {
  const livePlayback = useEpisodeLivePlayback(props.detail.episode.id);
  const resolvedDuration = Math.max(1, Number(livePlayback?.duration || playbackDuration || 1));
  const playbackPosition = Math.min(
    resolvedDuration,
    Math.max(0, livePlayback?.position ?? 0),
  );
  return (
    <EpisodeWorkspaceHeaderSurface
      {...props}
      Link={Link}
      playbackDuration={resolvedDuration}
      playbackPosition={playbackPosition}
    />
  );
}
