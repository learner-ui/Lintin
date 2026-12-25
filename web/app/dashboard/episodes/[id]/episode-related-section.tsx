"use client";
import { episodeCoverUrl } from "../../../../../packages/podcast-domain/src/episode-presentation";

import { ShellLink as Link } from "../../../../components/ShellPlatform";
import { AppIcon } from "../../../../components/AppIcon";
import { useLanguage } from "../../../../components/LanguageProvider";
import type { RelatedEpisode } from "./episode-types";

export function EpisodeRelatedSection({ items }: { items: RelatedEpisode[] }) {
  const { text } = useLanguage();
  if (!items.length) return null;

  return (
    <section className="related-episodes">
      <h2 className="related-heading">
        <span>{text("相关节目", "Related Episodes")}</span>
      </h2>
      <div className="related-episodes-track">
        {items.map((item) => (
          <Link key={item.id} href={`/dashboard/episodes/${item.id}`}>
            {episodeCoverUrl(item) ? (
              <img src={episodeCoverUrl(item)} alt="" />
            ) : (
              <span className="related-cover" aria-hidden="true" />
            )}
            <span className="related-episode-copy">
              <strong>{item.title}</strong>
              <small>
                <AppIcon name="podcast" size={15} />
                {item.podcast_title}
              </small>
            </span>
            <AppIcon
              className="related-sparkles"
              name="sparkles"
              size={18}
            />
          </Link>
        ))}
      </div>
    </section>
  );
}
