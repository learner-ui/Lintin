"use client";
import { episodeCoverUrl, durationLabel } from "../../../../../packages/podcast-domain/src/episode-presentation";

import type { ComponentType, ReactNode } from "react";
import type { ShellLinkProps } from "../../../../components/ShellPlatform";
import type { RefObject } from "react";
import { AppIcon } from "../../../../components/AppIcon";
import { useLanguage } from "../../../../components/LanguageProvider";
import { YouTubeMark } from "../../../../components/YouTubeMark";
import { dateLabel } from "../../../../../packages/podcast-domain/src/date-label";
import type { EpisodeDetail } from "./episode-types";

export type EpisodeWorkspaceHeaderProps = {
  detail: Pick<EpisodeDetail, "episode" | "title" | "navigation">;
  heroRef: RefObject<HTMLElement | null>;
  heroTitleRef: RefObject<HTMLHeadingElement | null>;
  completed: boolean;
  isYouTubeEpisode: boolean;
  isCurrentEpisode: boolean;
  isInPlaybackQueue: boolean;
  playbackDuration: number;
  offline?: boolean;
};

export function EpisodePlaybackProgress({ playbackDuration, playbackPosition }: {
  playbackDuration: number;
  playbackPosition: number;
}) {
  const { text } = useLanguage();
  return <progress className="episode-playback-progress" max={playbackDuration} value={playbackPosition} aria-label={text("本期播放进度", "Episode playback progress")} />;
}

export function EpisodeWorkspaceHeaderSurface({
  Link,
  detail,
  heroRef,
  heroTitleRef,
  completed,
  isYouTubeEpisode,
  isCurrentEpisode,
  isInPlaybackQueue,
  playbackDuration,
  playbackPosition = 0,
  playbackProgress,
  offline = false,
}: EpisodeWorkspaceHeaderProps & {
  Link: ComponentType<ShellLinkProps>;
  playbackPosition?: number;
  playbackProgress?: ReactNode;
}) {
  const { locale, text } = useLanguage();
  const { episode } = detail;
  const byline = <>
    {episode.podcast_image_url ? <img src={episode.podcast_image_url} alt="" /> : <span className="podcast-byline-cover" aria-hidden="true" />}
    <span>{episode.podcast_title}</span>
    {!offline && <AppIcon name="chevron-right" size={16} />}
  </>;

  return (
    <section className="episode-hero" ref={heroRef}>
      <div className="episode-identity">
        <div className={`episode-cover-column${isYouTubeEpisode ? " is-youtube" : ""}`}>
          {episodeCoverUrl(episode) ? <img src={episodeCoverUrl(episode)} alt={text("节目封面", "Podcast Cover")} /> : <div className="episode-main-cover" aria-hidden="true" />}
          <div className="episode-navigation">
            {detail.navigation.previous ? <Link title={detail.navigation.previous.title} href={`/dashboard/episodes/${detail.navigation.previous.id}`}><AppIcon name="chevron-first" size={16} /><span className="episode-navigation-label">{text("上一集", "Prev")}</span></Link> : <span><AppIcon name="chevron-first" size={16} /><span className="episode-navigation-label">{text("上一集", "Prev")}</span></span>}
            {detail.navigation.next ? <Link title={detail.navigation.next.title} href={`/dashboard/episodes/${detail.navigation.next.id}`}><span className="episode-navigation-label">{text("下一集", "Next")}</span><AppIcon name="chevron-last" size={16} /></Link> : <span><span className="episode-navigation-label">{text("下一集", "Next")}</span><AppIcon name="chevron-last" size={16} /></span>}
          </div>
        </div>
        <div className="episode-identity-copy">
          <div className="episode-meta">
            {isYouTubeEpisode ? <span className="episode-youtube-source" aria-label="YouTube"><YouTubeMark size={16} /></span> : null}
            <span>{dateLabel(episode.published_at, locale)}</span>
            <span><AppIcon name="clock" size={15} />{durationLabel(episode.duration_seconds)}</span>
            {completed ? <span className="episode-completed-meta" aria-label={text("已完成", "Completed")}><AppIcon name="complete" size={14} /></span> : isCurrentEpisode ? <span className="episode-playback-meta" aria-label={text("当前选中本期", "Current episode selected")}>
              <AppIcon name="headphones" size={14} />
              {playbackProgress ?? <EpisodePlaybackProgress playbackDuration={playbackDuration} playbackPosition={playbackPosition} />}
            </span> : null}
            {isInPlaybackQueue ? <span className="episode-queue-meta" aria-label={text("已加入播放队列", "In Queue")}><AppIcon name="list-end" size={14} /><span className="episode-queue-label">{text("队列中", "In Queue")}</span></span> : null}
          </div>
          <div className="episode-title-slot"><h1 ref={heroTitleRef}>{detail.title}</h1></div>
          {offline ? <div className="podcast-byline">{byline}</div>
            : <Link className="podcast-byline" href={`/dashboard/podcasts/${episode.podcast_id}`}>{byline}</Link>}
        </div>
      </div>
    </section>
  );
}
