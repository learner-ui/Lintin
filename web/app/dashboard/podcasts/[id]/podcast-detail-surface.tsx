"use client";

import { useMemo, useRef, useState, type ComponentType, type Dispatch, type SetStateAction } from "react";
import type { PodcastDetailData, PodcastActionData } from "./podcast-detail-types";
import type { EpisodeListItem } from "../../../../../packages/podcast-domain/src/library-episode";
import { AppIcon } from "../../../../components/AppIcon";
import { useDashboardScrollChrome } from "../../../../components/DashboardScrollChrome";
import { useLanguage } from "../../../../components/LanguageProvider";
import { plainText } from "../../../../../packages/podcast-domain/src/plain-text";
import { PodcastDetailSelect } from "./podcast-detail-select";
import { PodcastActionNotice } from "./podcast-action-notice";
import { PodcastDetailLoading, PodcastEpisodesLoading } from "./podcast-detail-loading";

import { PodcastCatalogFooter, PodcastCatalogSpinner } from "./podcast-catalog-footer";
import { normalizeCatalogQuery } from "./podcast-catalog-page";

type EpisodeFilter = "all" | "ready";
type EpisodeSort = "newest" | "oldest";
type OpenSelect = "filter" | "sort" | null;

function podcastDescriptionText(value?: string | null) {
  const blocks = (value || "")
    .split(/<br\s*\/?>|<\/p\s*>/gi)
    .map((block) => plainText(block))
    .filter(Boolean);
  return {
    collapsed: blocks.join(" "),
    expanded: blocks.join("\n"),
  };
}

export type PodcastCatalogState = {
  podcast: PodcastDetailData | null; setPodcast: Dispatch<SetStateAction<PodcastDetailData | null>>;
  episodes: EpisodeListItem[]; loadingMore: boolean; hasMore: boolean; manualMore: boolean; historyLimited: boolean;
  moreError: string | null; loadMore: () => Promise<void>; loadingEpisodes: boolean; loadError: string | null;
  message: string; setMessage: Dispatch<SetStateAction<string>>; syncing: boolean;
  refresh: () => Promise<void>; reload: () => Promise<unknown>;
};
export type PodcastDetailActionProps = {
  podcast: PodcastActionData; syncing: boolean; filtersOpen: boolean; text: (zh: string, en: string) => string;
  onRefresh: () => Promise<void>; onToggleFilters: () => void; onPodcastChange: (podcast: PodcastActionData) => void; onMessage: (message: string) => void;
};
export function PodcastDetailSurface({ podcastId, useCatalog, Actions, EpisodeRow }: {
  podcastId: number;
  useCatalog: (id: number, sort: "newest" | "oldest", text: (zh: string, en: string) => string, query: string, readyOnly: boolean) => PodcastCatalogState;
  Actions: ComponentType<PodcastDetailActionProps>; EpisodeRow: ComponentType<{ episode: EpisodeListItem }>;
}) {
  const { text } = useLanguage();
  const [queryDraft, setQueryDraft] = useState("");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<EpisodeSort>("newest");
  const [filter, setFilter] = useState<EpisodeFilter>("all");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [openSelect, setOpenSelect] = useState<OpenSelect>(null);
  const [descriptionExpanded, setDescriptionExpanded] = useState(false);
  const { podcast, setPodcast, episodes, loadingMore, hasMore, manualMore, historyLimited, moreError, loadMore, loadingEpisodes, loadError, message, setMessage, syncing, refresh, reload } = useCatalog(podcastId, sort, text, query, filter === "ready");
  const titleRef = useRef<HTMLHeadingElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const chromeContext = useMemo(() => podcast ? {
    imageUrl: podcast.image_url || undefined,
    kind: "podcast" as const,
    label: podcast.title,
  } : undefined, [podcast]);
  useDashboardScrollChrome({
    context: chromeContext,
    enabled: Boolean(podcast),
    stickyAnchorRef: actionsRef,
    titleAnchorRef: titleRef,
  });

  function toggleFilters() {
    setOpenSelect(null);
    setFiltersOpen((value) => !value);
  }

  function submitEpisodeSearch() {
    if (loadingEpisodes || loadingMore) return;
    const next = normalizeCatalogQuery(queryDraft);
    // Revalidate an unchanged query too; load exposes failures in loadError.
    if (next === query) void reload().catch(() => {});
    else setQuery(next);
  }

  const visible = episodes;
  const searching = loadingEpisodes || loadingMore;

  if (!podcast) return <PodcastDetailLoading error={loadError} />;
  const descriptionText = podcastDescriptionText(podcast.description);
  const description = descriptionExpanded ? descriptionText.expanded : descriptionText.collapsed;
  const filterOptions = [
    { value: "all" as const, label: text("全部", "All") },
    { value: "ready" as const, label: text("已就绪", "Ready") },
  ];
  const sortOptions = [
    { value: "newest" as const, label: text("最新", "Newest") },
    { value: "oldest" as const, label: text("最早", "Oldest") },
  ];

  return (
    <div className="podcast-detail-page">
      <section className="podcast-detail-hero">
        <div className="podcast-detail-identity">
          {podcast.image_url ? <img src={podcast.image_url} alt={text(`${podcast.title}封面`, `${podcast.title} cover`)} /> : <div className="podcast-detail-cover-placeholder" aria-hidden="true" />}
          <div>
            <h1 ref={titleRef}>{podcast.title}</h1>
            <p className="podcast-detail-author"><AppIcon name="microphone" size={20} />{podcast.author || text("未知创作者", "Unknown creator")}</p>
          </div>
        </div>
        {description ? <>
          <p id="podcast-detail-description" className={`podcast-detail-description${descriptionExpanded ? " is-expanded" : ""}`}>{description}</p>
          <button
            className="podcast-detail-description-toggle"
            type="button"
            aria-controls="podcast-detail-description"
            aria-expanded={descriptionExpanded}
            aria-label={descriptionExpanded ? text("收起播客简介", "Collapse podcast description") : text("展开播客简介", "Expand podcast description")}
            onClick={() => setDescriptionExpanded((expanded) => !expanded)}
          ><AppIcon name="chevron-down" size={20} strokeWidth={3} /></button>
        </> : null}
      </section>

      <div ref={actionsRef} className="podcast-detail-actions">
        <Actions
          podcast={podcast}
          syncing={syncing}
          filtersOpen={filtersOpen}
          text={text}
          onRefresh={refresh}
          onToggleFilters={toggleFilters}
          onPodcastChange={(next) => setPodcast((current) => current ? { ...current, ...next } : current)}
          onMessage={setMessage}
        />
      </div>

      <PodcastActionNotice message={message} />

      <section className={`podcast-detail-toolbar${filtersOpen ? " is-open" : ""}`} aria-label={text("节目筛选", "Episode filters")}>
        <label className="podcast-detail-search"><AppIcon name="search" size={17} /><input disabled={loadingEpisodes} value={queryDraft} onChange={(event) => setQueryDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); submitEpisodeSearch(); } }} placeholder={text("名称", "Name")} /></label>
        <PodcastDetailSelect
          label={text("处理状态", "Processing status")}
          disabled={loadingEpisodes}
          leadingIcon="filter"
          value={filter}
          options={filterOptions}
          open={openSelect === "filter"}
          onOpenChange={(open) => setOpenSelect(open ? "filter" : null)}
          onChange={setFilter}
        />
        <PodcastDetailSelect
          label={text("节目排序", "Episode sort order")}
          disabled={loadingEpisodes}
          leadingIcon="sort"
          value={sort}
          options={sortOptions}
          open={openSelect === "sort"}
          onOpenChange={(open) => setOpenSelect(open ? "sort" : null)}
          onChange={setSort}
        />
        <button
          className="podcast-search-submit"
          type="button"
          disabled={searching || loadingEpisodes}
          title={searching ? text("正在搜索", "Searching") : text("提交搜索", "Submit search")}
          onClick={submitEpisodeSearch}
          aria-label={text("提交搜索", "Submit search")}
          aria-busy={searching || loadingEpisodes}
        >{searching ? <PodcastCatalogSpinner size={16} label={text("正在加载", "Loading")} /> : <AppIcon name="search" size={16} />}</button>
        <button className="podcast-pull-latest" type="button" disabled={syncing} aria-busy={syncing} onClick={() => void refresh()}><AppIcon className={syncing ? "podcast-search-spinner" : undefined} name={syncing ? "loader" : "arrow-down-to-line"} size={16} /><span>{text("拉取最新节目", "Pull Latest Episodes")}</span></button>
        <span className="sr-only" aria-live="polite">{visible.length} / {episodes.length}</span>
      </section>

      <div className="podcast-detail-list">
        {loadingEpisodes ? <PodcastEpisodesLoading /> : loadError ? <p role="alert">{loadError}</p> : visible.map((episode) => <EpisodeRow key={episode.id} episode={{ ...episode, description: plainText(episode.description) }} />)}
      </div>
      {!loadingEpisodes && !loadError ? <PodcastCatalogFooter manual={manualMore} limited={historyLimited} hasMore={hasMore} busy={loadingMore} error={moreError} onMore={loadMore} text={text} /> : null}
      {!loadingEpisodes && !loadError && !visible.length ? <div className="empty-state"><strong>{text("没有匹配的节目", "No matching episodes")}</strong><p>{text("尝试清除关键词或切换处理状态。", "Clear the query or change the processing filter.")}</p></div> : null}
    </div>
  );
}
