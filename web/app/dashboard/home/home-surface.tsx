"use client";

import { CollectionCover } from "../../../features/discovery/collection-cover";
import { episodeCoverUrl } from "../../../../packages/podcast-domain/src/episode-presentation";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AppIcon } from "../../../components/AppIcon";
import { ContentCoverImage } from "../../../components/ContentCoverImage";
import { ContentSourceMark } from "../../../components/ContentSourceMark";
import { useLanguage } from "../../../components/LanguageProvider";
import { ShellLink as Link } from "../../../components/ShellPlatform";
import type { DiscoveryEpisode, HomeDiscoveryResponse } from "../../../lib/discovery";
import type { PublicSampleCard } from "../../../lib/public-view";
import type { EpisodeListItem } from "../../../../packages/podcast-domain/src/library-episode";
import { routeLocation } from "../../../features/discovery/discovery-scroll-restoration";
import { HomeSectionLoading } from "./home-section-loading";
import { HomeEmptyState } from "./home-empty-state";
import { homePopularEpisodes } from "./home-popular";
import transition from "../../../features/discovery/discovery-transition.module.css";
import previewStyles from "./home-free-preview.module.css";
import { HOME_RETURN_POSITION_KEY, restoreHomePosition } from "./home-scroll-restoration";
import {
  HomeCustomizeDrawer,
  type HomeSectionId,
  type HomeSectionLabel,
  type HomeSectionPreference,
} from "./home-customize-drawer";

const HOME_SECTION_STORAGE_KEY = "shengzhi-home-sections";
const subscribeToHydration = () => () => {};
const clientReady = () => true;
const serverReady = () => false;
const DEFAULT_HOME_SECTIONS: HomeSectionPreference[] = [
  { id: "collections", visible: true },
  { id: "podcasts", visible: true },
  { id: "updates", visible: true },
  { id: "for-you", visible: true },
  { id: "popular-episodes", visible: true },
  { id: "popular-podcasts", visible: true },
  { id: "latest", visible: true },
];
// Guests have a fixed public entry, independent of saved member customizations.
const GUEST_HOME_SECTIONS: HomeSectionPreference[] = [
  { id: "collections", visible: true },
  { id: "popular-episodes", visible: true },
  { id: "popular-podcasts", visible: true },
  { id: "latest", visible: true },
];

function readHomeSectionPreferences() {
  try {
    const stored = JSON.parse(localStorage.getItem(HOME_SECTION_STORAGE_KEY) ?? "null") as HomeSectionPreference[] | null;
    if (!Array.isArray(stored)) return DEFAULT_HOME_SECTIONS;
    const valid = stored.filter((item) => DEFAULT_HOME_SECTIONS.some((section) => section.id === item.id));
    const missing = DEFAULT_HOME_SECTIONS.filter((section) => !valid.some((item) => item.id === section.id));
    return [...valid, ...missing];
  } catch {
    return DEFAULT_HOME_SECTIONS;
  }
}

type HomeEpisodeCardData = Pick<DiscoveryEpisode, "id" | "title" | "podcast_title" | "episode_image_url" | "podcast_image_url" | "source_provider"> & { sample?: boolean };

function PopularEpisodeCard({ episode }: { episode: HomeEpisodeCardData }) {
  const cover = episode.episode_image_url || episode.podcast_image_url;
  return <Link className="podwise-home-popular-card podwise-home-interactive-card ui-reveal-card is-episode" href={`/dashboard/episodes/${episode.id}`} data-public-sample={episode.sample || undefined}>
    <span className="podwise-home-popular-cover">
      <ContentCoverImage src={cover} fallbackSrc={episode.podcast_image_url} fallback={<span aria-hidden="true" />} />
      {episode.episode_image_url && episode.podcast_image_url ? (
        <ContentCoverImage src={episode.podcast_image_url} className="podwise-home-popular-badge" fallback={null} />
      ) : null}
    </span>
    <span className="podwise-home-popular-copy">
      <h3>{episode.title}</h3>
      <small><ContentSourceMark provider={episode.source_provider} />{episode.podcast_title}</small>
    </span>
    <AppIcon className="podwise-home-card-chevron ui-reveal-card-chevron" name="chevron-right" size={16} />
  </Link>;
}

/** Home's three independent sources; platforms supply them (Web HTTP, iOS native repositories). */
export type HomeSurfaceData = {
  podcasts: Array<{ id?: number; title: string; image_url?: string | null; following?: boolean | number }> | null;
  episodes: EpisodeListItem[] | null;
  discovery: (HomeDiscoveryResponse & { samples?: PublicSampleCard[] }) | null;
  failures: unknown[];
};
export type HomeSurfaceResource = { data: HomeSurfaceData | undefined; loading: boolean; error: string; retry: () => unknown };

/** Home shared by Web and iOS: platforms supply data and the add-content workbench. */
export function HomeSurface({ useHomeData, addContent, unavailableMessage, guest = false }: {
  useHomeData: () => HomeSurfaceResource; addContent: ReactNode;
  /** Wording when every source fails; Web's default names its local backend. */
  unavailableMessage?: string;
  guest?: boolean;
}) {
  const { text } = useLanguage();
  const { data, loading, error, retry: retryHome } = useHomeData();
  const samples = guest ? (data?.discovery?.samples ?? []).slice(0, 2) : [];
  // Guest Home never inherits member rails, their order, or hidden preferences.
  const collections = data?.discovery?.collections ?? [];
  const podcasts = data?.podcasts?.filter((podcast) => podcast.following === true || podcast.following === 1) ?? [];
  const updates = data?.episodes?.slice(0, 12) ?? [];
  const recommendations = data?.discovery?.for_you ?? [];
  const popularEpisodes = data?.discovery?.popular_episodes ?? [];
  const popularRails = homePopularEpisodes(popularEpisodes);
  const popularPodcasts = data?.discovery?.popular_podcasts.slice(0, 15) ?? [];
  const latest = data?.discovery?.latest ?? [];
  const discoveryPending = data?.discovery?.refreshing === true;
  const skeleton = (kind: "collections" | "podcasts" | "episodes") => <HomeSectionLoading kind={kind} label={text("加载中…", "Loading...")} />;
  const publicEmpty = (title: string, kind: "collections" | "podcasts" | "episodes" = "episodes") =>
    loading || discoveryPending ? skeleton(kind) : <HomeEmptyState title={title} />;
  const message = error || (data?.discovery?.refresh_failed
    ? text("暂时无法加载推荐内容，请检查网络后重试。", "Recommendations could not load. Check your connection and retry.") : "") || (data?.failures.length === 3
    ? unavailableMessage ?? text("暂时无法连接本地服务，请确认后端已启动。", "The local service is unavailable. Make sure the backend is running.")
    : data?.failures.length ? text("部分首页内容暂时不可用，已保留可用内容。", "Some Home content is temporarily unavailable; available content is still shown.") : "");
  const [homeSections, setHomeSections] = useState<HomeSectionPreference[]>(() => typeof window === "undefined" ? DEFAULT_HOME_SECTIONS : readHomeSectionPreferences());
  const [draftSections, setDraftSections] = useState<HomeSectionPreference[]>(DEFAULT_HOME_SECTIONS);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const preferencesLoaded = useSyncExternalStore(subscribeToHydration, clientReady, serverReady);
  const homeLoaded = !loading;
  const homePageRef = useRef<HTMLDivElement>(null);

  function openCustomize() {
    setDraftSections(homeSections.map((section) => ({ ...section })));
    setCustomizeOpen(true);
  }

  function saveCustomize() {
    setHomeSections(draftSections);
    localStorage.setItem(HOME_SECTION_STORAGE_KEY, JSON.stringify(draftSections));
    setCustomizeOpen(false);
  }

  function closeCustomize() {
    setCustomizeOpen(false);
  }

  const saveHomeReturnPosition = useCallback((event: MouseEvent) => {
    // Pointer-origin clicks were already captured before Next.js starts navigation.
    // Keep the click listener for keyboard activation, whose click detail is zero.
    if (event.type === "click" && event.detail !== 0) return;
    if ((typeof event.button === "number" && event.button !== 0)
      || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = event.target as { closest?: (selector: string) => Element | null } | null;
    const link = target?.closest?.("a[href]");
    if (!link || link.tagName !== "A") return;
    const anchor = link as HTMLAnchorElement;
    const url = new URL(anchor.href, window.location.href);
    const destination = routeLocation(url);
    if (url.origin !== window.location.origin || destination.pathname === "/dashboard/home") return;
    const rails = Object.fromEntries(
      Array.from(homePageRef.current?.querySelectorAll<HTMLElement>("[data-home-rail-key]") || [])
        .map((rail) => [rail.dataset.homeRailKey || "", rail.scrollLeft])
        .filter(([key]) => Boolean(key)),
    );
    sessionStorage.setItem(HOME_RETURN_POSITION_KEY, JSON.stringify({
      scrollY: window.scrollY,
      rails,
      destination: `${destination.pathname}${destination.search}`,
      capturedAt: performance.now(),
    }));
  }, []);

  useEffect(() => {
    const page = homePageRef.current;
    if (!page) return;
    page.addEventListener("pointerdown", saveHomeReturnPosition, true);
    page.addEventListener("click", saveHomeReturnPosition, true);
    return () => {
      page.removeEventListener("pointerdown", saveHomeReturnPosition, true);
      page.removeEventListener("click", saveHomeReturnPosition, true);
    };
  }, [saveHomeReturnPosition]);

  useEffect(() => {
    return restoreHomePosition(homePageRef.current, homeLoaded && preferencesLoaded);
  }, [homeLoaded, preferencesLoaded]);

  const sectionLabels: Record<HomeSectionId, HomeSectionLabel> = {
    collections: { title: text("合集", "Collections"), description: text("编辑精选", "Curated picks"), icon: "component" },
    podcasts: { title: text("我的播客", "My Podcasts"), description: text("正在关注的播客", "Following podcasts"), icon: "list-check" },
    updates: { title: text("更新", "Updates"), description: text("关注播客的最新内容", "Latest from following"), icon: "newspaper" },
    "for-you": guest
      ? { title: text("推荐收听", "Recommended"), description: text("公共热门推荐", "Public picks"), icon: "hand-platter" }
      : { title: text("为你推荐", "For you"), description: text("自动推荐", "Auto recommendations"), icon: "hand-platter" },
    "popular-episodes": { title: text("热门节目", "Popular Episodes"), description: text("热门单集", "Trending episodes"), icon: "disc" },
    "popular-podcasts": { title: text("热门播客", "Popular Podcasts"), description: text("热门播客", "Trending podcasts"), icon: "podcast" },
    latest: { title: text("最新内容", "Latest"), description: text("最新处理", "Newly processed"), icon: "history" },
  };

  const sectionContent: Record<HomeSectionId, ReactNode> = {
    collections: <section className="podwise-home-section podwise-home-collections">
      <header><Link href="/dashboard/collections"><AppIcon name="component" size={20} /><h1>{text("合集", "Collections")}</h1><AppIcon name="chevron-right" size={18} /></Link></header>
      {collections.length ? <div className="podwise-home-collection-rail" data-home-rail-key="collections">
        {collections.map((collection, index) => <article key={collection.id}>
          <Link className="podwise-home-collection-card podwise-home-interactive-card ui-reveal-card is-collection" href={`/dashboard/collections/${encodeURIComponent(collection.id)}`}>
            <CollectionCover name={collection.name} description={collection.description} index={index} />
            <span className="podwise-home-collection-footer">
              <span className="podwise-home-collection-covers">{collection.episodes.slice(0, 3).map((episode) => (
                <ContentCoverImage key={episode.id} src={episode.podcast_image_url} fallbackSrc={episode.episode_image_url} fallback={<i aria-hidden="true" />} />
              ))}<AppIcon name="ellipsis" size={24} /></span>
              <small className="podwise-home-collection-count"><span>{collection.episode_count} {text("集节目", "episodes")}</span><AppIcon name="chevron-right" size={16} /></small>
            </span>
          </Link>
        </article>)}
      </div> : publicEmpty(text("暂无合集", "No collections yet."), "collections")}
    </section>,
    podcasts: <section className="podwise-home-section podwise-home-podcasts">
      <header><Link href="/dashboard/podcasts"><AppIcon name="list-check" size={20} /><h2>{text("我的播客", "My Podcasts")}</h2><AppIcon name="chevron-right" size={18} /></Link></header>
      {podcasts.length ? <div className="podwise-home-podcast-rail" data-home-rail-key="podcasts">
        {podcasts.map((podcast) => <Link className="podwise-home-interactive-card ui-reveal-card is-podcast" key={podcast.id} href={`/dashboard/podcasts/${podcast.id}`}>
          <ContentCoverImage src={podcast.image_url} fallback={<span aria-hidden="true" />} />
          <strong>{podcast.title}</strong>
          <AppIcon className="podwise-home-card-chevron ui-reveal-card-chevron" name="chevron-right" size={16} />
        </Link>)}
      </div> : loading ? skeleton("podcasts") : <HomeEmptyState title={text("尚未关注任何播客。", "No following podcasts yet.")}
        description={text("关注一些播客，开始收听吧。", "Follow some podcasts to get started.")} />}
    </section>,
    updates: <section className="podwise-home-section podwise-home-updates">
      <header><Link href="/dashboard/episodes"><AppIcon name="newspaper" size={20} /><h2>{text("更新", "Updates")}</h2><AppIcon name="chevron-right" size={18} /></Link></header>
      {updates.length ? <div className="podwise-home-update-rail" data-home-rail-key="updates">
        {updates.map((episode) => <Link className="podwise-home-interactive-card ui-reveal-card is-episode" key={episode.id} href={`/dashboard/episodes/${episode.id}`}>
          <ContentCoverImage src={episodeCoverUrl(episode)} fallbackSrc={episode.podcast_image_url} fallback={<span className="podwise-home-update-placeholder" aria-hidden="true" />} />
          <div><h3>{episode.title}</h3><small><AppIcon name="podcast" size={12} />{episode.podcast_title}</small></div>
          <AppIcon className="podwise-home-card-chevron ui-reveal-card-chevron" name="chevron-right" size={16} />
        </Link>)}
      </div> : loading ? skeleton("episodes") : <HomeEmptyState title={podcasts.length ? text("暂无更新。", "No new episodes yet.") : text("尚未关注任何播客。", "No following podcasts yet.")}
        description={podcasts.length ? text("播客发布新节目后会显示在这里。", "New episodes from your podcasts will appear here.")
          : text("关注播客，在这里查看最新节目。", "Follow podcasts to see latest episodes here.")} />}
    </section>,
    "for-you": <section className="podwise-home-section podwise-home-for-you">
      <header><span className="podwise-home-static-heading"><AppIcon name="hand-platter" size={19} /><h2>{guest ? text("推荐收听", "Recommended") : text("为你推荐", "For you")}</h2></span></header>
      {recommendations.length ? <div className="podwise-home-recommendation-rail" data-home-rail-key="for-you">
        {recommendations.map((episode) => <Link className="podwise-home-interactive-card ui-reveal-card is-episode" key={episode.id} href={`/dashboard/episodes/${episode.id}`}>
          <ContentCoverImage src={episodeCoverUrl(episode)} fallbackSrc={episode.podcast_image_url} fallback={<span className="podwise-home-recommendation-placeholder" aria-hidden="true" />} />
          <div><h3>{episode.title}</h3><small><AppIcon name="podcast" size={12} />{episode.podcast_title}</small></div>
          <AppIcon className="podwise-home-card-chevron ui-reveal-card-chevron" name="chevron-right" size={16} />
        </Link>)}
      </div> : publicEmpty(text("暂无推荐节目。", "No recommendations yet."))}
    </section>,
    "popular-episodes": <section className="podwise-home-section podwise-home-popular-episodes">
      <header><Link href="/dashboard/trending/episodes"><AppIcon name="disc" size={20} /><h2>{text("热门节目", "Popular Episodes")}</h2><AppIcon name="chevron-right" size={18} /></Link></header>
      {popularEpisodes.length ? <div className="podwise-home-popular-body">
        {popularRails.audio.length > 0 && <div className="podwise-home-popular-rail podwise-home-popular-podcast-rail" data-home-rail-key="popular-episodes">
          {Array.from({ length: Math.ceil(popularRails.audio.length / 2) }, (_, index) => <div className="podwise-home-popular-column" key={popularRails.audio[index * 2].id}>
            {popularRails.audio.slice(index * 2, index * 2 + 2).map((episode) => <PopularEpisodeCard key={episode.id} episode={episode} />)}
          </div>)}
        </div>}
        {popularRails.video.length > 0 && <>
          {popularRails.audio.length > 0 && <div className="podwise-home-popular-divider" aria-hidden="true"><AppIcon name="video" size={20} /><span /></div>}
          <div className="podwise-home-popular-rail podwise-home-popular-video-rail" data-home-rail-key="popular-videos">
            {popularRails.video.map((episode) => <PopularEpisodeCard key={episode.id} episode={episode} />)}
          </div>
        </>}
      </div> : publicEmpty(text("暂时没有热门节目。", "No popular episodes available."))}
    </section>,
    "popular-podcasts": <section className="podwise-home-section podwise-home-popular-podcasts">
      <header><Link href="/dashboard/trending/podcasts"><AppIcon name="podcast" size={20} /><h2>{text("热门播客", "Popular Podcasts")}</h2><AppIcon name="chevron-right" size={18} /></Link></header>
      {popularPodcasts.length ? <div className="podwise-home-popular-podcast-list" data-home-rail-key="popular-podcasts">
        {popularPodcasts.map((podcast) => <Link className="podwise-home-interactive-card ui-reveal-card is-podcast" key={podcast.id} href={`/dashboard/podcasts/${podcast.id}`}>
          <ContentCoverImage src={podcast.image_url} fallback={<span aria-hidden="true" />} />
          <h3>{podcast.title}</h3>
          <AppIcon className="podwise-home-card-chevron ui-reveal-card-chevron" name="chevron-right" size={16} />
        </Link>)}
      </div> : publicEmpty(text("暂时没有热门播客。", "No popular podcasts available."), "podcasts")}
    </section>,
    latest: <section className="podwise-home-section podwise-home-latest">
      <header><Link href="/dashboard/trending/latest"><AppIcon name="history" size={20} /><h2>{text("最新内容", "Latest")}</h2><AppIcon name="chevron-right" size={18} /></Link></header>
      {latest.length ? <div className="podwise-home-latest-rail" data-home-rail-key="latest">
        {Array.from({ length: Math.ceil(latest.slice(0, 8).length / 2) }, (_, index) => <div className="podwise-home-latest-column" key={latest[index * 2].id}>
          {latest.slice(index * 2, index * 2 + 2).map((episode) => <PopularEpisodeCard key={episode.id} episode={episode} />)}
        </div>)}
      </div> : loading ? skeleton("episodes") : <HomeEmptyState title={text("暂无最新内容。", "No latest episodes yet.")} />}
    </section>,
  };

  return (
    <div className={`podwise-home-page ${transition.frame}`} ref={homePageRef}>
      {addContent}
      {message ? <p className="podwise-home-message" role="alert">{message}<button className="podwise-home-retry" type="button" onClick={retryHome}>{text("重试", "Retry")}</button></p> : null}

      {guest && (samples.length > 0 || loading) && <section className={`podwise-home-section ${previewStyles.section}`} data-home-section="free-preview" aria-labelledby="home-free-preview-title">
        <header>
          <span className="podwise-home-static-heading"><AppIcon name="book-open" size={20} /><h2 id="home-free-preview-title">{text("免费预览", "Free Preview")}</h2></span>
          <p className={previewStyles.description}>{text("免费阅读精选节目的完整摘要和逐字稿。", "Read the full summary and transcript of these episodes for free.")}</p>
        </header>
        {samples.length === 0 ? <div className={previewStyles.loading}><HomeSectionLoading kind="episodes" rows={1} count={2} label={text("加载免费预览…", "Loading free previews...")} /></div> : <div className={`podwise-home-popular-rail ${previewStyles.rail}`} data-home-rail-key="free-preview">
          {samples.map(sample => <PopularEpisodeCard key={sample.id} episode={{
            id: sample.id,
            sample: true,
            title: sample.title,
            podcast_title: sample.podcast.title,
            podcast_image_url: sample.podcast.image_url,
            episode_image_url: sample.image_url !== sample.podcast.image_url ? sample.image_url : null,
            source_provider: sample.media.kind === "youtube" ? "youtube" : "rss",
          }} />)}
        </div>}
      </section>}

      {(guest ? GUEST_HOME_SECTIONS : homeSections)
        .map((section) => section.visible ? <div key={section.id} data-home-section={section.id}>{sectionContent[section.id]}</div> : null)}

      {homeLoaded && preferencesLoaded && !guest ? <button className="podwise-home-customize-trigger" type="button" aria-expanded={customizeOpen} onClick={openCustomize}>
        <AppIcon name="cog" size={16} />{text("自定义首页", "Customize")}
      </button> : null}

      {customizeOpen ? <HomeCustomizeDrawer
        sections={draftSections}
        setSections={setDraftSections}
        labels={sectionLabels}
        title={text("自定义", "Customize")}
        description={text("选择首页要显示的内容并调整顺序", "Customize what you want to see on your Home page")}
        saveLabel={text("保存", "Save")}
        cancelLabel={text("取消", "Cancel")}
        closeLabel={text("关闭", "Close")}
        hideLabel={(title) => text(`隐藏${title}`, `Hide ${title}`)}
        showLabel={(title) => text(`显示${title}`, `Show ${title}`)}
        moveLabel={(title) => text(`拖动${title}`, `Move ${title}`)}
        onSave={saveCustomize}
        onCancel={closeCustomize}
      /> : null}
    </div>
  );
}
