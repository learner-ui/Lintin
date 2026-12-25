"use client";

import { Timer } from "lucide-react";
import type { ComponentType, RefObject } from "react";
import { AppIcon } from "../../../../components/AppIcon";
import { useLanguage } from "../../../../components/LanguageProvider";
import type { ShellLinkProps } from "../../../../components/ShellPlatform";
import type { EpisodeListItem } from "../../../../../packages/podcast-domain/src/library-episode";
import { durationLabel, episodeCoverUrl } from "../../../../../packages/podcast-domain/src/episode-presentation";
import { dateLabel } from "../../../../../packages/podcast-domain/src/date-label";
import { libraryPlaybackStatus } from "../../../../../packages/podcast-domain/src/library-playback-status";
import { LibraryListeningBadge, LibraryReadingBadges } from "../../episodes/library-episode-badges";
import statusStyles from "../../episodes/library-episode-status.module.css";
import rowStyles from "./podcast-episode-row.module.css";

/** Podcast Detail row shared by Web and iOS; each platform wrapper owns its actions and dialogs. */
export function PodcastEpisodeRowSurface({ episode, read, queued, menuOpen, triggerRef, onToggleMenu, Link, livePlayback }: {
  episode: EpisodeListItem; read: boolean; queued: boolean; menuOpen: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>; onToggleMenu: () => void;
  Link: ComponentType<ShellLinkProps>; livePlayback?: { position: number; duration: number };
}) {
  const { locale, text } = useLanguage();
  const ready = Boolean(episode.workspace_ready);
  const listening = libraryPlaybackStatus(episode, livePlayback);
  return (
    <article className={`podcast-detail-episode ${statusStyles.row}`} data-ui-interactive="surface">
      <Link className="podcast-row-main" href={`/dashboard/episodes/${episode.id}`}>
        <div className={`${statusStyles.cover} ${rowStyles.cover}`}>
          {episodeCoverUrl(episode) ? <img src={episodeCoverUrl(episode)} alt="" /> : <span className="podcast-row-placeholder" aria-hidden="true" />}
          <LibraryListeningBadge {...listening} text={text} />
        </div>
        <div className="podcast-row-copy">
          <div className={`podcast-row-meta ${statusStyles.metadata}`}>
            <div className={statusStyles.facts}>
            <span>{dateLabel(episode.published_at, locale)}</span>
            <span className={statusStyles.duration}><Timer aria-hidden="true" />{durationLabel(episode.duration_seconds)}</span>
            <LibraryReadingBadges read={read} queued={queued} text={text} />
            </div>
            <span className={ready ? "podcast-row-status ready" : "podcast-row-status"}><AppIcon name={ready ? "sparkles" : "clock"} size={14} />{ready ? text("就绪", "Ready") : text("待处理", "Pending")}</span>
          </div>
          <h2>{episode.title}</h2>
          {episode.description ? <p>{episode.description}</p> : null}
        </div>
      </Link>
      <button ref={triggerRef} className="podcast-row-more" type="button" aria-expanded={menuOpen} aria-haspopup="dialog" onClick={onToggleMenu} aria-label={text(`更多操作：${episode.title}`, `More actions for ${episode.title}`)}><AppIcon name="ellipsis-vertical" size={16} /></button>
    </article>
  );
}
