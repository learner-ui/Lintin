"use client";
import { episodeCoverUrl } from "../lib/episode-presentation";

import Link from "../features/accounts/episode-link";
import { dateLabel, durationLabel } from "../lib/api";
import { useLanguage } from "./LanguageProvider";

import type { EpisodeListItem } from "../../packages/podcast-domain/src/library-episode";
export type { EpisodeListItem } from "../../packages/podcast-domain/src/library-episode";

export function EpisodeCard({ episode, compact = false }: { episode: EpisodeListItem; compact?: boolean }) {
  const { locale, text } = useLanguage();
  return (
    <Link className={compact ? "episode-card compact" : "episode-card"} href={`/dashboard/episodes/${episode.id}`}>
      {episodeCoverUrl(episode) ? (
        <img className="episode-cover" src={episodeCoverUrl(episode)} alt="" />
      ) : (
        <div className="episode-cover placeholder" aria-hidden="true" />
      )}
      <div className="episode-copy">
        <div className="episode-meta">
          <span>{dateLabel(episode.published_at, locale)}</span>
          <span>{durationLabel(episode.duration_seconds)}</span>
          <span className={episode.transcript_status === "succeeded" ? "ready-badge" : "pending-badge"}>
            {episode.transcript_status === "succeeded" ? text("已审校", "Reviewed") : text("待处理", "Pending")}
          </span>
        </div>
        <h3>{episode.title}</h3>
        <p className="podcast-name">{episode.podcast_title}</p>
        {!compact && episode.description ? <p className="episode-description">{episode.description}</p> : null}
      </div>
      <div className="episode-flags" aria-label={text("节目状态", "Episode status")}>
        {episode.starred ? <span title={text("已收藏", "Starred")}>★</span> : null}
        {episode.completed ? <span title={text("已完成", "Completed")}>✓</span> : null}
        {episode.queued ? <span title={text("播放队列", "Play queue")}>≡</span> : null}
      </div>
    </Link>
  );
}
