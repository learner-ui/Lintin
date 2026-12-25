"use client";

import Link from "next/link";
import { useLanguage } from "./LanguageProvider";

export type Podcast = {
  id?: number;
  title: string;
  author?: string | null;
  image_url?: string | null;
  episode_count?: number | null;
  description?: string | null;
};

export function PodcastCard({ podcast }: { podcast: Podcast }) {
  const { text } = useLanguage();
  const content = (
    <>
      {podcast.image_url ? (
        <img className="podcast-cover" src={podcast.image_url} alt="" />
      ) : (
        <div className="podcast-cover placeholder" aria-hidden="true" />
      )}
      <div className="card-copy">
        <h3>{podcast.title}</h3>
        <p>{podcast.author || text("未知创作者", "Unknown creator")}</p>
        <span>{podcast.episode_count ?? 0} {text("集", "episodes")}</span>
      </div>
    </>
  );
  if (!podcast.id) return <article className="podcast-card">{content}</article>;
  return <Link className="podcast-card" href={`/dashboard/podcasts/${podcast.id}`}>{content}</Link>;
}
