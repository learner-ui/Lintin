"use client";

import { AppIcon } from "./AppIcon";
import { useLanguage } from "./LanguageProvider";
import { ShellLink as Link } from "./ShellPlatform";
import { timeLabel } from "../../packages/podcast-domain/src/time-label";
import styles from "./clip-card.module.css";

type Props = {
  clip: { id: string; title: string; start_seconds: number; end_seconds: number; created_at: string };
  episode: { title: string; podcastTitle: string; imageUrl?: string | null };
  excerpt: string;
  onMore: (trigger: HTMLButtonElement) => void;
};

export function ClipCard({ clip, episode, excerpt, onMore }: Props) {
  const { locale, text } = useLanguage();
  const date = new Date(clip.created_at);
  return <article className={`episode-clip-card ${styles.card}`}>
    <Link className={`episode-clip-card-link ${styles.link}`} href={`/dashboard/clips/${encodeURIComponent(clip.id)}`} aria-label={clip.title} />
    <div className={styles.body}>
      <div className={styles.source}>
        {episode.imageUrl ? <img src={episode.imageUrl} alt="" /> : <span className={styles.cover}><AppIcon name="podcast" size={20} /></span>}
        <div className={styles.identity}><strong>{episode.title}</strong><small>{episode.podcastTitle}</small></div>
      </div>
      <div className={`episode-clip-excerpt ${styles.excerpt}`}><h3>{clip.title}</h3><p>{excerpt}</p></div>
      <div className={styles.footer}>
        <div><span><AppIcon name="scissors" size={12} />{timeLabel(clip.start_seconds).padStart(5, "0")} - {timeLabel(clip.end_seconds).padStart(5, "0")}</span><span><AppIcon name="calendar" size={12} />{Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(locale === "zh" ? "zh-CN" : "en-US")}</span></div>
        <button className="episode-clip-more" type="button" aria-label={text(`打开“${clip.title}”的更多操作`, `More actions for ${clip.title}`)} onClick={(event) => onMore(event.currentTarget)}><AppIcon name="ellipsis-vertical" size={16} /></button>
      </div>
    </div>
  </article>;
}
