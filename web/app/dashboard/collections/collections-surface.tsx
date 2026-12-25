"use client";

/* eslint-disable @next/next/no-img-element -- Podcast cover URLs come from arbitrary RSS hosts. */

import { CollectionCover } from "../../../features/discovery/collection-cover";
import { AppIcon } from "../../../components/AppIcon";
import { useLanguage } from "../../../components/LanguageProvider";
import { ShellLink as Link } from "../../../components/ShellPlatform";
import { DiscoveryLoading } from "../../../features/discovery/discovery-loading";
import transition from "../../../features/discovery/discovery-transition.module.css";
import type { DiscoveryCollection } from "../../../lib/discovery";

export type EditorialCollectionsResource = { data: DiscoveryCollection[] | undefined; loading: boolean; error: string; retry: () => unknown };

/** Editorial Collections index shared by Web and iOS: platforms supply the published collections. */
export function EditorialCollectionsSurface({ useCollections }: { useCollections: () => EditorialCollectionsResource }) {
  const { text } = useLanguage();
  const { data: collections = [], loading, error, retry } = useCollections();

  return (
    <main className={`editorial-collections-page ${transition.frame}`}>
      <h1>{text("合集", "Collections")}</h1>
      {loading ? <DiscoveryLoading collections label={text("正在读取合集…", "Loading collections…")} /> : null}
      {error ? <p className="editorial-collection-state is-error" role="alert">{error} <button type="button" onClick={() => void retry()}>{text("重试", "Retry")}</button></p> : null}
      {!loading && !error && !collections.length ? <p className="editorial-collection-state">{text("还没有编辑策展合集", "No editorial collections yet")}</p> : null}
      {collections.length ? <section className="editorial-collection-grid" aria-label={text("合集", "Collections")}>
        {collections.map((collection, index) => (
          <Link className="editorial-collection-card" href={`/dashboard/collections/${encodeURIComponent(collection.id)}`} key={collection.id}>
            <CollectionCover name={collection.name} description={collection.description} index={index} />
            <span className="editorial-collection-footer">
              <span className="editorial-collection-covers" aria-hidden="true">
                {collection.episodes.slice(0, 3).map((episode) => episode.podcast_image_url
                  ? <img key={episode.id} src={episode.podcast_image_url} alt="" />
                  : <i key={episode.id} aria-hidden="true" />)}
                <AppIcon name="ellipsis" size={24} />
              </span>
              <small className="editorial-collection-count">
                <span>{collection.episode_count} {text("集节目", "episodes")}</span>
                <AppIcon name="chevron-right" size={16} />
              </small>
            </span>
          </Link>
        ))}
      </section> : null}
    </main>
  );
}
