"use client";

import { useMemo, useRef, useState, type ComponentType } from "react";
import { LibraryActivityIcon } from "../../../components/LibraryActivityIcon";
import { AppIcon } from "../../../components/AppIcon";
import { getDashboardScrollTarget, useDashboardScrollChrome } from "../../../components/DashboardScrollChrome";
import { LibraryNav } from "../../../components/LibraryNav";
import { LibrarySelect } from "../../../components/LibrarySelect";
import { useLanguage } from "../../../components/LanguageProvider";
import { useLibraryTabRailScroll } from "../../../components/use-library-tab-rail";
import { LibraryPodcastLoading } from "./library-podcast-loading";
import transition from "../../../features/discovery/discovery-transition.module.css";
import type { LibraryPodcast } from "./library-podcast-types";

export type PodcastsLibraryData = {
  data?: LibraryPodcast[]; loading: boolean; refreshing: boolean; error: string;
  retry: () => Promise<void>; update: (updater: (items: LibraryPodcast[]) => LibraryPodcast[]) => void;
};
export type PodcastsLibraryRowProps = { podcast: LibraryPodcast; onPodcastChange?: (podcast: LibraryPodcast) => void };

type PodcastView = "following" | "stars" | "private";

function normalizePodcastTitle(value: string) {
  return value.normalize("NFKC").trim().toLocaleLowerCase();
}

/** Library / Podcasts shared by Web and iOS; each platform supplies its data hook and row actions. */
export function PodcastsLibrarySurface({ usePodcasts, Row }: { usePodcasts: () => PodcastsLibraryData; Row: ComponentType<PodcastsLibraryRowProps> }) {
  const { text } = useLanguage();
  const { data: podcasts = [], loading, refreshing, error, retry: loadPodcasts, update: setPodcasts } = usePodcasts();
  const [queryDraft, setQueryDraft] = useState("");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"follow" | "update">("update");
  const [view, setView] = useState<PodcastView>("following");
  const navigationRef = useRef<HTMLElement>(null);
  const statusToolbarRef = useRef<HTMLDivElement>(null);
  const statusTabsRef = useRef<HTMLDivElement>(null);
  const chromeLabel = text("资料库 / 播客", "Library / Podcasts");
  const chromeContext = useMemo(() => ({ kind: "text" as const, label: chromeLabel }), [chromeLabel]);
  useDashboardScrollChrome({
    context: chromeContext,
    contextRevealAtChrome: true,
    getScrollTarget: getDashboardScrollTarget,
    stickyAnchorRef: statusToolbarRef,
    titleAnchorRef: navigationRef,
  });
  useLibraryTabRailScroll(statusTabsRef, view);

  const visible = useMemo(() => {
    if (view === "private") return [];
    const keyword = normalizePodcastTitle(query);
    const result = podcasts.filter((item) => (view !== "following" || (item.following !== false && item.following !== 0))
      && (view !== "stars" || Boolean(item.starred))
      && normalizePodcastTitle(item.title).includes(keyword));
    return result.toSorted((a, b) => sort === "follow"
      ? String(b.resolved_at || "").localeCompare(String(a.resolved_at || ""))
      : String(b.latest_published_at || "").localeCompare(String(a.latest_published_at || "")));
  }, [podcasts, query, sort, view]);

  function submitSearch(event: React.FormEvent) {
    event.preventDefault();
    setQuery(queryDraft);
    void loadPodcasts();
  }

  return (
    <div className={`library-page podwise-library-page podcasts-library-page ${transition.frame}`}>
      <LibraryNav ref={navigationRef} />
      <div ref={statusToolbarRef} className="library-scroll-toolbar podcasts-scroll-toolbar">
        <button type="button" className="library-refresh" disabled={refreshing} aria-busy={refreshing} onClick={() => void loadPodcasts()} aria-label={text("刷新当前播客列表", "Refresh current podcast list")}><LibraryActivityIcon kind="refresh" busy={refreshing} /></button>
        <div ref={statusTabsRef} className="library-status-tabs podcast-status-tabs" role="tablist" aria-label={text("播客视图", "Podcast views")}>
          {(["following", "stars", "private"] as PodcastView[]).map((value) => <button type="button" role="tab" aria-selected={view === value} key={value} className={view === value ? "active" : ""} onClick={() => { if (view !== value) { setView(value); void loadPodcasts(); } }}>{value === "following" ? text("关注", "Following") : value === "stars" ? text("收藏", "Stars") : text("私密", "Private")}</button>)}
        </div>
      </div>
      <form className="podcast-search-row" onSubmit={submitSearch}>
        <label><AppIcon name="search" size={18} /><span className="sr-only">{text("播客名称", "Name")}</span><input value={queryDraft} onChange={(event) => setQueryDraft(event.target.value)} placeholder={text("名称", "Name")} /></label>
        <LibrarySelect
          className="podcast-sort"
          label={text("排序", "Sort")}
          leadingIcon="sort"
          value={sort}
          options={[
            { value: "follow", label: text("关注", "Follow") },
            { value: "update", label: text("更新", "Update") },
          ]}
          onChange={(next) => { setSort(next); void loadPodcasts(); }}
        />
        <button type="submit" disabled={refreshing} aria-busy={refreshing} aria-label={text("提交搜索", "Submit search")}><LibraryActivityIcon kind="search" busy={refreshing} /></button>
      </form>
      {error ? <div className="library-inline-state is-error">{error}</div> : null}
      {loading ? <LibraryPodcastLoading label={text("正在读取播客…", "Loading podcasts…")} /> : (
        <div className="podwise-library-list podcast-library-list">
          {visible.map((podcast) => <Row key={podcast.id} podcast={podcast} onPodcastChange={(next) => setPodcasts((items) => items.map((item) => item.id === next.id ? next : item))} />)}
          {!visible.length ? <div className="library-inline-state"><strong>{view === "following" ? text("没有匹配的播客", "No matching podcasts") : view === "stars" ? text("还没有收藏播客", "No starred podcasts yet") : text("这里还没有播客", "No podcasts here yet")}</strong></div> : null}
        </div>
      )}
    </div>
  );
}
