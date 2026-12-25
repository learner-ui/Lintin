"use client";

import { useLanguage } from "../../../../components/LanguageProvider";
import { EpisodeWorkspaceLoading } from "../../episodes/[id]/episode-workspace-loading";
import { episodeWorkspaceTabs } from "../../episodes/[id]/episode-workspace-tabs";
import { PodcastDetailLoading } from "../../podcasts/[id]/podcast-detail-loading";
import { EpisodeWorkspaceFrame } from "../../episodes/[id]/episode-workspace-frame";

export function CatalogOpenLoading({ kind }: { kind: string }) {
  const { text } = useLanguage();
  return kind === "podcast" ? <PodcastDetailLoading /> : <EpisodeWorkspaceFrame mode="content" reversed={false}>
    <EpisodeWorkspaceLoading tabs={episodeWorkspaceTabs(text)} selectMode={() => {}} swap={() => {}} modeControlsDisabled />
  </EpisodeWorkspaceFrame>;
}
