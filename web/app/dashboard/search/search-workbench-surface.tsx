"use client";

import { FormEvent, Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppIcon } from "../../../components/AppIcon";
import { useLanguage } from "../../../components/LanguageProvider";
import { ShellLink as Link } from "../../../components/ShellPlatform";
import { dateLabel } from "../../../../packages/podcast-domain/src/date-label";
import { catalogOpenHref, type ContentSearchPrepare, type SearchPreviewLoader } from "../../../../packages/podcast-domain/src/content-search-core";
import {
  mergeEpisodeSearchResults,
  mergePodcastSearchResults,
  type DirectoryPodcast,
  type EpisodeSearchResult as RankedEpisodeSearchResult,
  type PodcastSearchResult,
} from "../../../../packages/podcast-domain/src/content-search-ranking";

import { useDashboardScrollChrome } from "../../../components/DashboardScrollChrome";
import { LibrarySelect } from "../../../components/LibrarySelect";
import "./search-scroll.css";
import { SearchResultPreview, type SearchPreviewTarget } from "./search-result-preview";
import { useContentSearch } from "./use-content-search";
import highlightStyles from "./search-highlight.module.css";

export type SearchNavigation = { push: (path: string) => void; replace: (path: string) => void };
type OpenPreview = (target: SearchPreviewTarget, trigger: HTMLElement) => void;

type SearchTab = "episodes" | "podcasts";
// Local alias keeps the page's result vocabulary explicit while the shape is owned by the ranking module.
type EpisodeSearchResult = RankedEpisodeSearchResult;

const EPISODES_PER_PAGE = 10;

function Highlight({ value, query }: { value: string; query: string }) {
  const needle = query.trim();
  if (!needle) return value;
  const parts = value.split(new RegExp(`(${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "ig"));
  return <>{parts.map((part, index) => part.toLocaleLowerCase() === needle.toLocaleLowerCase()
    ? <mark className={highlightStyles.match} key={`${part}-${index}`}>{part}</mark>
    : <Fragment key={`${part}-${index}`}>{part}</Fragment>)}</>;
}

/**
 * Global search shared by Web and iOS: platforms supply the search transport, route query and
 * navigation, and optionally the full show notes for a result's enlarged view.
 */
export function SearchWorkbenchSurface({ prepare, routeQuery, requestedTab: routeTab, navigation: router, loadPreview }: {
  prepare: ContentSearchPrepare; routeQuery: string; requestedTab: string | null; navigation: SearchNavigation;
  loadPreview?: SearchPreviewLoader;
}) {
  const { locale, text } = useLanguage();
  const initialQuery = routeQuery;
  const requestedTab = routeTab as SearchTab | null;
  const [draft, setDraft] = useState({ value: initialQuery, forQuery: initialQuery });
  const query = draft.forQuery === initialQuery ? draft.value : initialQuery;
  const setQuery = (value: string) => setDraft({ value, forQuery: initialQuery });
  const submitted = initialQuery;
  const activeTab: SearchTab = requestedTab === "podcasts" ? "podcasts" : "episodes";
  const [attempt, setAttempt] = useState(0);
  const { bundle, loading, pending, error } = useContentSearch(prepare, submitted, attempt);
  const [page, setPage] = useState(1);
  const [preview, setPreview] = useState<{ target: SearchPreviewTarget; trigger: HTMLElement } | null>(null);
  const openPreview = useCallback<OpenPreview>((target, trigger) => setPreview({ target, trigger }), []);
  const closePreview = useCallback(() => setPreview(null), []);
  const highlightPreview = useCallback((value: string) => <Highlight value={value} query={submitted} />, [submitted]);
  const inputRef = useRef<HTMLInputElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  useDashboardScrollChrome({ stickyAnchorRef: tabsRef, goTopThreshold: 60 });

  useEffect(() => {
    if (!initialQuery) inputRef.current?.focus();
  }, [initialQuery]);

  function search(event: FormEvent) {
    event.preventDefault();
    const cleaned = query.trim();
    if (!cleaned) return;
    if (cleaned === submitted) setAttempt(value => value + 1);
    setPage(1);
    router.push(`/dashboard/search?q=${encodeURIComponent(cleaned)}&tab=${activeTab}`);
  }

  function selectTab(tab: SearchTab) {
    setPage(1);
    if (submitted) router.replace(`/dashboard/search?q=${encodeURIComponent(submitted)}&tab=${tab}`);
  }

  const payload = bundle?.payload;
  const episodeResults = useMemo<EpisodeSearchResult[]>(() => {
    return bundle ? mergeEpisodeSearchResults(bundle, submitted) : [];
  }, [bundle, submitted]);
  const podcastResults = useMemo<PodcastSearchResult[]>(() => {
    return bundle ? mergePodcastSearchResults(bundle, submitted) : [];
  }, [bundle, submitted]);
  // iTunes is a separate provider section, including already-known podcasts.
  const directoryPodcastResults = useMemo(() => [...new Map((bundle?.directoryPodcasts || []).map(p => [p.collection_id, p])).values()], [bundle]);
  const pageCount = Math.max(1, Math.ceil((activeTab === "episodes" ? episodeResults.length : podcastResults.length) / EPISODES_PER_PAGE));
  const pageEpisodes = useMemo(() => {
    const start = (page - 1) * EPISODES_PER_PAGE;
    return episodeResults.slice(start, start + EPISODES_PER_PAGE);
  }, [episodeResults, page]);

  const showingLoading = loading || (pending && (activeTab === "episodes" ? episodeResults.length === 0 : podcastResults.length === 0));

  return (
    <main className="global-search-page">
      <form className="global-search-header" onSubmit={search} role="search">
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={text("名称", "Name")}
          placeholder={text("名称", "Name")}
        />
        <button className="global-search-submit" aria-label={text("搜索", "Search")} aria-busy={pending} disabled={!query.trim()}>
          <AppIcon name="search" size={16} />
          <span>{text("搜索", "Search")}</span>
        </button>
      </form>

      <div ref={tabsRef} className="global-search-tabs" role="tablist" aria-label={text("搜索结果分类", "Search result categories")}>
        <button type="button" role="tab" aria-selected={activeTab === "episodes"} className={activeTab === "episodes" ? "active" : ""} onClick={() => selectTab("episodes")}>{text("节目", "Episodes")}</button>
        <button type="button" role="tab" aria-selected={activeTab === "podcasts"} className={activeTab === "podcasts" ? "active" : ""} onClick={() => selectTab("podcasts")}>{text("播客", "Podcasts")}</button>
      </div>

      {error ? <p className="global-search-error" role="alert">{error} <button onClick={() => setAttempt(value => value + 1)}>{text("重试", "Retry")}</button></p> : null}
      {showingLoading ? <SearchSkeleton tab={activeTab} text={text} /> : null}
      {!showingLoading && !submitted ? <section className="global-search-empty"><AppIcon name="search" size={24} /><h1>{text("搜索节目与播客", "Search episodes and podcasts")}</h1></section> : null}

      {!showingLoading && payload && activeTab === "episodes" ? <section className="global-search-results" aria-labelledby="episode-result-count">
        <div className="global-search-count"><AppIcon name="library" size={19} /><h1 id="episode-result-count">{episodeResults.length} {text("条节目结果", "episodes found")}</h1></div>
        {pageEpisodes.length ? <div className="global-episode-results" role="tabpanel">
          {pageEpisodes.map((result) => <EpisodeResultCard key={result.kind === "local" ? `local-${result.episode.id}` : `apple-${result.episode.track_id}`} result={result} query={submitted} locale={locale} text={text} onPreview={openPreview} />)}
        </div> : <ResultKindEmpty text={text("节目标题和节目说明中没有匹配项。", "No matches in episode titles or show notes.")} />}
        {pageCount > 1 ? <SearchPagination page={page} pageCount={pageCount} setPage={setPage} text={text} /> : null}
      </section> : null}

      {!showingLoading && payload && activeTab === "podcasts" ? <section className="global-search-results" aria-label={text("播客搜索结果", "Podcast search results")}>
        {podcastResults.length ? <>
          <div className="global-search-count"><AppIcon name="podcast" size={19} /><h1 id="podcast-result-count">{podcastResults.length} {text("个播客结果", "podcasts found")}</h1></div>
          <div className="global-podcast-results" role="tabpanel">
            {podcastResults.slice((page - 1) * EPISODES_PER_PAGE, page * EPISODES_PER_PAGE).map(result => <PodcastResultCard key={result.kind === "local" ? `local-${result.podcast.id}` : `apple-${result.podcast.collection_id}`} result={result} query={submitted} locale={locale} text={text} onPreview={openPreview} />)}
          </div>
        </> : null}
        {podcastResults.length > EPISODES_PER_PAGE ? <SearchPagination page={page} pageCount={pageCount} setPage={setPage} text={text} /> : null}
        {directoryPodcastResults.length ? <DirectoryResults podcasts={directoryPodcastResults} text={text} hasLocalResults={podcastResults.length > 0} /> : null}
        {!podcastResults.length ? <ResultKindEmpty text={text("本地与公共目录中没有匹配播客。", "No matching podcasts in the local or public catalog.")} /> : null}
      </section> : null}
      {preview ? <SearchResultPreview target={preview.target} returnFocus={preview.trigger} highlight={highlightPreview} loadPreview={loadPreview} onClose={closePreview} text={text} /> : null}
      {!showingLoading && bundle?.directoryError ? <p className="global-search-provider-note" role="status">{text("Apple Podcasts 的部分目录结果暂时不可用，本地结果仍可使用。", "Some Apple Podcasts directory results are temporarily unavailable; local results remain available.")}</p> : null}
    </main>
  );
}

function PreviewButton({ title, text, onOpen }: { title: string; text: (zh: string, en: string) => string; onOpen: (trigger: HTMLElement) => void }) {
  return <button type="button" className="global-result-open" aria-haspopup="dialog" aria-label={text(`放大查看${title}`, `Preview ${title}`)} onClick={event => onOpen(event.currentTarget)}>
    <AppIcon name="zoom-in" size={16} />
  </button>;
}

function PodcastResultCard({ result, query, locale, text, onPreview }: { result: PodcastSearchResult; query: string; locale: "zh" | "en"; text: (zh: string, en: string) => string; onPreview: OpenPreview }) {
  const podcast = result.podcast;
  const href = result.kind === "local"
    ? `/dashboard/podcasts/${result.podcast.id}`
    : result.podcast.podcast_id != null
      ? `/dashboard/podcasts/${result.podcast.podcast_id}`
      : catalogOpenHref("podcast", result.podcast.collection_id, undefined, result.podcast.country || "cn");
  return <article>
    <div className="global-podcast-identity">
      <span className="global-podcast-cover">{podcast.image_url ? <img src={podcast.image_url} alt="" /> : <span aria-hidden="true" />}</span>
      <div><Link className="global-result-title" href={href}><h2><Highlight value={podcast.title} query={query} /></h2></Link>{podcast.latest_published_at ? <small>{dateLabel(podcast.latest_published_at, locale)}</small> : podcast.author ? <small>{podcast.author}</small> : null}</div>
    </div>
    <p><Highlight value={podcast.description || ""} query={query} /></p>
    <PreviewButton title={podcast.title} text={text} onOpen={trigger => onPreview({
      kind: "podcast", title: podcast.title, imageUrl: podcast.image_url, href, description: podcast.description || "",
      localId: result.kind === "local" ? result.podcast.id : result.podcast.podcast_id,
    }, trigger)} />
  </article>;
}

function excerptAround(text: string, query: string, limit: number) {
  const plain = text.replace(/\s+/g, " ").trim();
  if (plain.length <= limit) return plain;
  const index = query ? plain.toLocaleLowerCase().indexOf(query.trim().toLocaleLowerCase()) : -1;
  const start = index < 0 ? 0 : Math.max(0, Math.min(index - 20, plain.length - limit));
  return `${start ? "…" : ""}${plain.slice(start, start + limit)}${start + limit < plain.length ? "…" : ""}`;
}

function EpisodeResultCard({ result, query, locale, text, onPreview }: { result: EpisodeSearchResult; query: string; locale: "zh" | "en"; text: (zh: string, en: string) => string; onPreview: OpenPreview }) {
  const episode = result.episode;
  const local = result.kind === "local" ? result.episode : null;
  let href: string;
  let directoryImageUrl: string | null | undefined;
  if (result.kind === "local") {
    href = `/dashboard/episodes/${result.episode.id}`;
    directoryImageUrl = null;
  } else {
    href = catalogOpenHref("episode", result.episode.collection_id, result.episode.track_id, result.episode.country || "cn");
    directoryImageUrl = result.episode.image_url;
  }
  const imageUrl = local?.podcast_image_url || directoryImageUrl;
  // Show notes around the first match (the local API already returns that window).
  const excerpt = local ? episode.description || "" : excerptAround(episode.description || "", query, 160);
  return <article>
    <div className="global-result-topline">
      <span className="global-result-cover">{imageUrl ? <img src={imageUrl} alt="" /> : <span aria-hidden="true" />}</span>
      <div className="global-result-copy"><span>{dateLabel(episode.published_at, locale)}</span><Link className="global-result-title" href={href}><h2><Highlight value={episode.title} query={query} /></h2></Link><span className="global-result-podcast"><AppIcon name="podcast" size={14} />{episode.podcast_title}</span></div>
    </div>
    {excerpt ? <p><Highlight value={excerpt} query={query} /></p> : null}
    <PreviewButton title={episode.title} text={text} onOpen={trigger => onPreview({
      kind: "episode", title: episode.title, subtitle: episode.podcast_title, imageUrl, href, description: episode.description || "",
      localId: local ? local.id : result.kind === "directory" ? result.episode.episode_id : null,
    }, trigger)} />
  </article>;
}

function DirectoryResults({ podcasts, text, hasLocalResults }: { podcasts: DirectoryPodcast[]; text: (zh: string, en: string) => string; hasLocalResults: boolean }) {
  return <section className={`global-directory-results${hasLocalResults ? "" : " is-first"}`} aria-labelledby="directory-result-count">
    <div className="global-search-count"><AppIcon name="podcast" size={19} /><h2 id="directory-result-count">{podcasts.length} {text("个来自 iTunes 的结果", "podcasts found from iTunes")}</h2></div>
    <div>{podcasts.map((podcast) => {
      const href = podcast.podcast_id
        ? `/dashboard/podcasts/${podcast.podcast_id}`
        : catalogOpenHref("podcast", podcast.collection_id, undefined, podcast.country || "cn");
      return <Link className="ui-reveal-card is-podcast global-directory-card" title={podcast.source_storefronts?.length ? `Apple · ${podcast.source_storefronts.join(" / ").toUpperCase()}` : undefined} href={href} key={podcast.collection_id}><span>{podcast.image_url ? <img src={podcast.image_url} alt="" /> : null}</span><h3>{podcast.title}</h3><p>{podcast.author || text("未知创作者", "Unknown creator")}</p><AppIcon className="ui-reveal-card-chevron" name="chevron-right" size={16} /></Link>;
    })}</div>
  </section>;
}

function SearchSkeleton({ tab, text }: { tab: SearchTab; text: (zh: string, en: string) => string }) {
  return <section className={`global-search-results global-search-skeleton is-${tab}`} aria-busy="true" aria-label={text("正在搜索", "Searching")}>
    <div className="global-search-count"><AppIcon name={tab === "episodes" ? "library" : "podcast"} size={19} /><h1>{tab === "episodes" ? text("节目", "Episodes") : text("播客", "Podcasts")}</h1></div>
    <div className="global-search-skeleton-grid"><div /><div /></div>
  </section>;
}

function SearchPagination({ page, pageCount, setPage, text }: { page: number; pageCount: number; setPage: (page: number) => void; text: (zh: string, en: string) => string }) {
  return <nav className="global-search-pagination" aria-label={text("搜索结果分页", "Search result pagination")}>
    <button type="button" disabled={page === 1} onClick={() => setPage(page - 1)} aria-label={text("上一页", "Previous page")}><AppIcon name="chevron-left" size={16} /></button>
    <LibrarySelect variant="page" label={text("选择页码", "Select page")} leadingIcon="check" value={String(page)} onChange={value => setPage(Number(value))} options={Array.from({ length: pageCount }, (_, index) => ({ value: String(index + 1), label: String(index + 1) }))} />
    <span>{text("共", "of")} {pageCount}</span>
    <button type="button" disabled={page === pageCount} onClick={() => setPage(page + 1)} aria-label={text("下一页", "Next page")}><AppIcon name="chevron-right" size={16} /></button>
  </nav>;
}

function ResultKindEmpty({ text }: { text: string }) {
  return <div className="global-result-kind-empty"><AppIcon name="info" size={18} /><p>{text}</p></div>;
}
