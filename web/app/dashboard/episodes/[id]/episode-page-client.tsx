"use client";

import type { EpisodeDetail } from "./episode-types";
import EpisodeWorkspace from "./workspace";

/** Session identity changes are already isolated by HostedSessionProvider.
 * Resolving loading to guest must not remount the same workspace again. */
export function EpisodePageClient({ episodeId, initialPublic }: { episodeId: number; initialPublic?: EpisodeDetail }) {
  return <EpisodeWorkspace key={episodeId} episodeId={episodeId} initialPublic={initialPublic} />;
}
