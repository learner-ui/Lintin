"use client";
import Link from "../../../../features/accounts/episode-link";
import { EpisodeActionNoticeSurface, type EpisodeActionNoticeState } from "./episode-action-notice-surface";
export type { EpisodeActionNoticeState } from "./episode-action-notice-surface";

export function EpisodeActionNotice(props: { notice: EpisodeActionNoticeState | null; onDismiss: () => void }) {
  return <EpisodeActionNoticeSurface {...props} Link={Link} />;
}
