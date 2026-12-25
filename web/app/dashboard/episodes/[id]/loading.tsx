"use client";

import { useLanguage } from "../../../../components/LanguageProvider";
import { EpisodeWorkspaceFrame } from "./episode-workspace-frame";
import { EpisodeWorkspaceLoading } from "./episode-workspace-loading";
import { episodeWorkspaceTabs } from "./episode-workspace-tabs";

const pending = () => {};

// Next prefetches this route fallback, so the full public SSR read cannot hold
// a card click on the previous page. Reuse the workspace's real skeleton.
// https://nextjs.org/docs/app/api-reference/file-conventions/loading#navigation
export default function EpisodeRouteLoading() {
  const { text } = useLanguage();
  return <EpisodeWorkspaceFrame mode="content" reversed={false}>
    <EpisodeWorkspaceLoading tabs={episodeWorkspaceTabs(text)} selectMode={pending} swap={pending} modeControlsDisabled />
  </EpisodeWorkspaceFrame>;
}
