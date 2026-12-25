"use client";

import { useHostedSession } from "../../../../features/accounts/session-context";
import PodcastDetail from "./podcast-detail";

export function PodcastPageClient({ podcastId }: { podcastId: number }) {
  const session = useHostedSession();
  return <PodcastDetail key={`${session.mode}:${session.user?.id ?? "guest"}:${podcastId}`} podcastId={podcastId} />;
}
