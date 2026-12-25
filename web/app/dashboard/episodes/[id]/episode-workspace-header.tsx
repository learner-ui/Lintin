"use client";
import Link from "../../../../features/accounts/episode-link";
import { EpisodeWorkspaceHeaderSurface, type EpisodeWorkspaceHeaderProps } from "./episode-workspace-header-surface";

export function EpisodeWorkspaceHeader(props: EpisodeWorkspaceHeaderProps) {
  return <EpisodeWorkspaceHeaderSurface {...props} Link={Link} />;
}
