"use client";

import { Timer } from "lucide-react";
import type { ComponentType, RefObject, ReactNode, ReactElement } from "react";
import { AppIcon } from "../../../components/AppIcon";
import { useLanguage } from "../../../components/LanguageProvider";
import type { ShellLinkProps } from "../../../components/ShellPlatform";
import type { EpisodeListItem } from "../../../../packages/podcast-domain/src/library-episode";
import { episodeCoverUrl, durationLabel as libraryDurationLabel } from "../../../../packages/podcast-domain/src/episode-presentation";
import { dateLabel } from "../../../../packages/podcast-domain/src/date-label";
import { libraryPlaybackStatus } from "../../../../packages/podcast-domain/src/library-playback-status";
import { LibraryListeningBadge, LibraryReadingBadges, LibraryReadyStatus } from "./library-episode-badges";
import styles from "./library-episode-status.module.css";

/** The single row surface shared by Web and iOS; actions stay with the platform owner. */
export function LibraryEpisodeRowSurface({ episode, read, queued, menuOpen, triggerRef, onToggleMenu, Link, livePlayback, offlineBadges, href, renderMore }: {
  episode: EpisodeListItem; read: boolean; queued: boolean; menuOpen: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>; onToggleMenu: () => void;
  Link: ComponentType<ShellLinkProps>; livePlayback?: { position: number; duration: number };
  offlineBadges?: ReactNode; href?: string;
  renderMore?: (trigger: ReactElement) => ReactNode;
}) {
  const { locale, text } = useLanguage();
  const ready = Boolean(episode.workspace_ready);
  const listening = libraryPlaybackStatus(episode, livePlayback);
  const more = <button ref={triggerRef} type="button" className="library-row-more" aria-expanded={renderMore ? undefined : menuOpen} aria-haspopup={renderMore ? "menu" : "dialog"} onClick={renderMore ? undefined : onToggleMenu} aria-label={text(`更多操作：${episode.title}`, `More actions for ${episode.title}`)}><AppIcon name={renderMore ? "ellipsis" : "ellipsis-vertical"} size={16} /></button>;
  return (
    <article className={`library-episode-row ${styles.row}`} data-ui-interactive="surface">
      <div className={styles.content}>
        <div className={styles.cover}>
          {episodeCoverUrl(episode) ? <img src={episodeCoverUrl(episode)} alt="" /> : <span className="library-row-placeholder" aria-hidden="true" />}
          <LibraryListeningBadge {...listening} text={text} />
        </div>
        <div className="library-episode-copy">
          <div className={`library-row-meta ${styles.metadata}`}>
            <div className={styles.facts}>
              {!offlineBadges ? <span>{dateLabel(episode.published_at, locale)}</span> : null}
              <span className={styles.duration}><Timer aria-hidden="true" />{libraryDurationLabel(episode.duration_seconds)}</span>
              {offlineBadges || <LibraryReadingBadges read={read} queued={queued} text={text} />}
            </div>
            {!offlineBadges ? <LibraryReadyStatus ready={ready} text={text} /> : null}
          </div>
          <Link className="library-episode-main" href={href ?? `/dashboard/episodes/${episode.id}`}>
            <span className="library-episode-hit-area" aria-hidden="true" />
            <h3>{episode.title}</h3>
          </Link>
          {episode.description ? <p>{episode.description}</p> : null}
          <span className="library-episode-podcast">
            {episode.podcast_image_url ? <img src={episode.podcast_image_url} alt="" /> : null}
            {episode.podcast_title}
          </span>
        </div>
      </div>
      <div className={`library-row-menu ${renderMore ? styles.popoverAnchor : ""}`}>
        {renderMore ? renderMore(more) : more}
      </div>
    </article>
  );
}
