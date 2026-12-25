"use client";
import { episodeCoverUrl, durationLabel } from "../../../../../packages/podcast-domain/src/episode-presentation";
import { dateLabel } from "../../../../../packages/podcast-domain/src/date-label";

import { useCallback, useMemo, useRef, useState } from "react";
import { AppIcon } from "../../../../components/AppIcon";
import { ContentCoverImage } from "../../../../components/ContentCoverImage";
import { ContentSourceMark } from "../../../../components/ContentSourceMark";
import { useDashboardScrollChrome } from "../../../../components/DashboardScrollChrome";
import { useLanguage } from "../../../../components/LanguageProvider";
import { ShellLink as Link } from "../../../../components/ShellPlatform";
import type { DiscoveryCollection, DiscoveryEpisode } from "../../../../lib/discovery";
import { DiscoveryLoading } from "../../../../features/discovery/discovery-loading";
import transition from "../../../../features/discovery/discovery-transition.module.css";

export function collectionPlayerEpisode(episode: DiscoveryEpisode) {
  return {
    id: episode.id,
    title: episode.title,
    podcastTitle: episode.podcast_title,
    imageUrl: episodeCoverUrl(episode),
    durationSeconds: episode.duration_seconds,
  };
}

export type EditorialCollectionResource = { data: DiscoveryCollection | undefined; loading: boolean; error: string; retry: () => unknown };
/** Platform actions: playback, queueing every episode, and sharing (a dismissed share rejects with AbortError). */
export type EditorialCollectionPort = {
  play: (episode: DiscoveryEpisode) => void;
  enqueueAll: (episodes: DiscoveryEpisode[]) => Promise<void>;
  share: (collection: DiscoveryCollection) => Promise<"shared" | "copied">;
};

function plainDescription(value: string) {
  return value
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function sourceLabel(provider: string | null | undefined) {
  if (!provider) return "RSS";
  if (provider.includes("youtube")) return "YouTube";
  if (provider.includes("apple")) return "Apple Podcasts";
  if (provider.includes("podcast_index")) return "Podcast Index";
  return provider.replaceAll("_", " ");
}

/** Editorial Collection detail shared by Web and iOS: platforms supply data, playback, queue and share. */
export function EditorialCollectionDetailSurface({ collectionId, useCollection, port }: {
  collectionId: string; useCollection: (collectionId: string) => EditorialCollectionResource; port: EditorialCollectionPort;
}) {
  const { locale, text } = useLanguage();
  const { data: collection, loading, error, retry } = useCollection(collectionId);
  const [message, setMessage] = useState("");
  const [queueing, setQueueing] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);

  const chromeContext = useMemo(() => collection ? {
    kind: "text" as const,
    label: `Collection: ${collection.name}`,
  } : undefined, [collection]);
  useDashboardScrollChrome({
    context: chromeContext,
    enabled: Boolean(collection),
    titleAnchorRef: titleRef,
  });

  const covers = useMemo(() => {
    const seen = new Set<string>();
    return (collection?.episodes || []).flatMap((episode) => {
      const image = episode.podcast_image_url;
      if (!image || seen.has(image)) return [];
      seen.add(image);
      return [image];
    }).slice(0, 4);
  }, [collection?.episodes]);

  const addAllToQueue = useCallback(async () => {
    if (!collection || queueing) return;
    setQueueing(true);
    setMessage("");
    try {
      await port.enqueueAll(collection.episodes);
      setMessage(text(`已将 ${collection.episode_count} 集加入队列。`, `Added ${collection.episode_count} episodes to the queue.`));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : text("加入队列失败", "Could not add to queue"));
    } finally {
      setQueueing(false);
    }
  }, [collection, port, queueing, text]);

  const share = useCallback(async () => {
    if (!collection) return;
    try {
      if (await port.share(collection) === "copied") setMessage(text("合集链接已复制。", "Collection link copied."));
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) setMessage(text("暂时无法分享。", "Could not share this collection."));
    }
  }, [collection, port, text]);

  const frameClass = `editorial-collection-detail ${transition.frame}`;
  if (loading) return <main className={`${frameClass} ${transition.pendingDetail}`}><DiscoveryLoading detail label={text("加载中…", "Loading...")} /></main>;
  if (!collection) return <main className={frameClass}><p className="editorial-collection-state is-error" role="alert">{error || text("没有找到这个合集", "Collection not found")} <button type="button" onClick={() => void retry()}>{text("重试", "Retry")}</button></p></main>;

  const tone = Array.from(collection.id).reduce((sum, character) => sum + character.charCodeAt(0), 0) % 3;
  return (
    <main className={frameClass}>
      <header className={`editorial-collection-hero tone-${tone}`}>
        <span className="editorial-collection-pattern" aria-hidden="true" />
        <div className="editorial-collection-hero-copy">
          <h1 ref={titleRef}>{collection.name}</h1>
          {collection.description ? <p>{collection.description}</p> : null}
          <div className="editorial-collection-actions">
            <button type="button" disabled={queueing || !collection.episode_count} onClick={() => void addAllToQueue()}>
              <AppIcon name="list-plus" size={17} />
              {queueing ? text("正在加入…", "Adding…") : text("全部加入队列", "Add all to queue")}
            </button>
            <button type="button" onClick={() => void share()} aria-label={text("分享合集", "Share collection")} title={text("分享合集", "Share collection")}>
              <AppIcon name="share-up" size={18} />
            </button>
          </div>
        </div>
        <div className="editorial-collection-collage" aria-hidden="true">
          {Array.from({ length: 4 }, (_, index) => (
            <ContentCoverImage key={covers[index] || `placeholder-${index}`} src={covers[index]} fallback={<span aria-hidden="true" />} />
          ))}
        </div>
      </header>

      {error ? <p className="editorial-collection-state is-error" role="alert">{error} <button type="button" onClick={() => void retry()}>{text("重试", "Retry")}</button></p> : null}
      {message ? <p className="editorial-collection-message" role="status">{message}</p> : null}
      <section className={`editorial-collection-episode-list ${transition.content}`} aria-label={text("合集中的节目", "Episodes in collection")}>
        {collection.episodes.map((episode) => (
          <article className="editorial-collection-episode" key={episode.id} data-ui-interactive="surface">
            <button type="button" className="editorial-episode-play" onClick={() => port.play(episode)} aria-label={text(`播放${episode.title}`, `Play ${episode.title}`)}>
              <ContentCoverImage src={episode.episode_image_url || episode.podcast_image_url} fallback={<span aria-hidden="true" />} />
              <i><AppIcon name="play" size={17} fill="currentColor" /></i>
            </button>
            <div className="editorial-episode-copy">
              <div className="editorial-episode-meta">
                <span className="editorial-episode-provider"><ContentSourceMark provider={episode.source_provider} />{sourceLabel(episode.source_provider)}</span>
                <span>{dateLabel(episode.published_at, locale)}</span>
                <span><AppIcon name="clock" size={13} />{durationLabel(episode.duration_seconds)}</span>
                <span className={episode.processing_status === "SEARCHABLE" ? "editorial-episode-status is-ready" : "editorial-episode-status"}>
                  {episode.processing_status === "SEARCHABLE" ? <><AppIcon name="sparkles" size={16} />{text("就绪", "Ready")}</> : text("待处理", "Pending")}
                </span>
              </div>
              <Link href={`/dashboard/episodes/${episode.id}`}><h2>{episode.title}</h2></Link>
              {episode.description ? <p>{plainDescription(episode.description)}</p> : null}
              <Link className="editorial-episode-podcast" href={`/dashboard/podcasts/${episode.podcast_id}`}>
                <ContentCoverImage src={episode.podcast_image_url} fallback={<span aria-hidden="true" />} />
                {episode.podcast_title}
              </Link>
            </div>
          </article>
        ))}
        {!collection.episodes.length ? <p className="editorial-collection-state">{text("这个合集还没有节目", "This collection has no episodes")}</p> : null}
      </section>
    </main>
  );
}
