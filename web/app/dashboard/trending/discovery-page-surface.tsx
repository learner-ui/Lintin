"use client";

import { useCallback, useEffect, useRef } from "react";
import { AppIcon } from "../../../components/AppIcon";
import { ContentCoverImage } from "../../../components/ContentCoverImage";
import { ContentSourceMark } from "../../../components/ContentSourceMark";
import { useLanguage } from "../../../components/LanguageProvider";
import { ShellLink as Link } from "../../../components/ShellPlatform";
import { useContentLanguage, type ContentLanguage } from "../../../features/discovery/content-language";
import { DiscoveryLoading } from "../../../features/discovery/discovery-loading";
import { restoreDiscoveryPosition, routeLocation } from "../../../features/discovery/discovery-scroll-restoration";
import transition from "../../../features/discovery/discovery-transition.module.css";
import type { DiscoveryEpisode, DiscoveryPodcast } from "../../../lib/discovery";

export type DiscoveryKind = "episodes" | "podcasts" | "latest";
export type DiscoveryListRequest = { kind: DiscoveryKind; category: string | null; language: ContentLanguage };
export type DiscoveryListResource = {
  data: DiscoveryEpisode[] | DiscoveryPodcast[] | undefined; loading: boolean; error: string; retry: () => unknown;
};

const DISCOVERY_RETURN_POSITION_KEY_PREFIX = "shengzhi-discovery-return-position-v1";

function discoveryReturnPositionKey(kind: DiscoveryKind) {
  return `${DISCOVERY_RETURN_POSITION_KEY_PREFIX}:${kind}`;
}

function DiscoveryEpisodeCard({ episode }: { episode: DiscoveryEpisode }) {
  const cover = episode.episode_image_url || episode.podcast_image_url;
  return (
    <Link className="discovery-episode-card ui-reveal-card is-episode" href={`/dashboard/episodes/${episode.id}`}>
      <span className="discovery-episode-cover">
        <ContentCoverImage src={cover} fallbackSrc={episode.podcast_image_url} fallback={<span aria-hidden="true" />} />
        {episode.episode_image_url && episode.podcast_image_url ? (
          <ContentCoverImage src={episode.podcast_image_url} className="discovery-podcast-badge" fallback={null} />
        ) : null}
      </span>
      <span className="discovery-card-copy">
        <h2>{episode.title}</h2>
        <small><ContentSourceMark provider={episode.source_provider} />{episode.podcast_title}</small>
      </span>
      <AppIcon className="discovery-card-chevron ui-reveal-card-chevron" name="chevron-right" size={16} />
    </Link>
  );
}

function DiscoveryPodcastCard({ podcast }: { podcast: DiscoveryPodcast }) {
  return (
    <Link className="discovery-podcast-card" href={`/dashboard/podcasts/${podcast.id}`}>
      {podcast.image_url ? <img src={podcast.image_url} alt="" /> : <span className="discovery-podcast-placeholder" aria-hidden="true" />}
      <span className="discovery-card-copy">
        <h2>{podcast.title}</h2>
        <small>{podcast.author || "Podcast"}</small>
      </span>
    </Link>
  );
}

/** Trending Episodes / Podcasts / Latest shared by Web and iOS: platforms supply the list and route query. */
export function DiscoveryPageSurface({ kind, category, useList }: {
  kind: DiscoveryKind; category: string | null; useList: (request: DiscoveryListRequest) => DiscoveryListResource;
}) {
  const { text } = useLanguage();
  const contentLanguage = useContentLanguage();
  const { data, loading, error, retry } = useList({ kind, category, language: contentLanguage });
  const episodes = kind === "podcasts" ? [] : (data ?? []) as DiscoveryEpisode[];
  const podcasts = kind === "podcasts" ? (data ?? []) as DiscoveryPodcast[] : [];
  const pageRef = useRef<HTMLElement>(null);
  const returnPositionKey = discoveryReturnPositionKey(kind);
  const returnItemCount = kind === "podcasts" ? podcasts.length : episodes.length;

  const saveReturnPosition = useCallback((event: MouseEvent) => {
    if (event.type === "click" && event.detail !== 0) return;
    if ((typeof event.button === "number" && event.button !== 0)
      || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = event.target as { closest?: (selector: string) => Element | null } | null;
    const link = target?.closest?.(".discovery-grid a[href]");
    if (!link || link.tagName !== "A") return;
    const url = new URL((link as HTMLAnchorElement).href, window.location.href);
    const destination = routeLocation(url), source = routeLocation(window.location);
    const detailPrefix = kind === "podcasts" ? "/dashboard/podcasts/" : "/dashboard/episodes/";
    if (url.origin !== window.location.origin || !destination.pathname.startsWith(detailPrefix)) return;
    sessionStorage.setItem(returnPositionKey, JSON.stringify({
      source: `${source.pathname}${source.search}`,
      destination: `${destination.pathname}${destination.search}`,
      scrollY: window.scrollY,
      capturedAt: performance.now(),
    }));
  }, [kind, returnPositionKey]);

  useEffect(() => {
    const page = pageRef.current;
    if (!page) return;
    page.addEventListener("pointerdown", saveReturnPosition, true);
    page.addEventListener("click", saveReturnPosition, true);
    return () => {
      page.removeEventListener("pointerdown", saveReturnPosition, true);
      page.removeEventListener("click", saveReturnPosition, true);
    };
  }, [saveReturnPosition]);

  useEffect(() => {
    return restoreDiscoveryPosition(returnPositionKey, !loading && returnItemCount > 0);
  }, [category, loading, returnItemCount, returnPositionKey]);

  const title = kind === "episodes"
    ? text("热门节目", "Trending Episodes")
    : kind === "podcasts"
      ? text("热门播客", "Trending Podcasts")
      : text("最新处理", "Latest Processed");
  const emptyLabel = contentLanguage !== "all" ? text("当前热门快照没有匹配语言的内容；未标注语言的来源不参与筛选。", "No declared-language matches in this trending snapshot. Sources without language metadata are excluded.") : kind === "podcasts"
    ? text("公共榜单中还没有播客", "No public podcasts yet")
    : text("公共目录中还没有节目", "No public episodes yet");
  const titleIcon = kind === "episodes" ? "library" : kind === "podcasts" ? "podcast" : "newspaper";

  return (
    <main className={`discovery-page ${transition.frame}`} data-discovery-kind={kind} ref={pageRef}>
      <h1><AppIcon name={titleIcon} size={20} /><span>{title}</span></h1>
      {loading ? <DiscoveryLoading label={text("加载中…", "Loading...")} /> : null}
      {error ? <p className="discovery-status discovery-error" role="alert">{error} <button type="button" onClick={() => void retry()}>{text("重试", "Retry")}</button></p> : null}
      {!loading && data && kind === "podcasts" ? (
        podcasts.length ? <div className="discovery-grid discovery-podcast-grid">
          {podcasts.map((podcast) => <DiscoveryPodcastCard key={podcast.id} podcast={podcast} />)}
        </div> : <p className="discovery-status">{emptyLabel}</p>
      ) : null}
      {!loading && data && kind !== "podcasts" ? (
        episodes.length ? <div className="discovery-grid discovery-episode-grid">
          {episodes.map((episode) => <DiscoveryEpisodeCard key={episode.id} episode={episode} />)}
        </div> : <p className="discovery-status">{emptyLabel}</p>
      ) : null}
    </main>
  );
}
