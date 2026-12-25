"use client";

import { MemberOnlyPage } from "../../../features/accounts/member-only-page";
import { Suspense, useCallback, useMemo, useState } from "react";
import { LibraryEpisodesToolbar } from "./library-episodes-toolbar";
import { PAGE_SIZE, EPISODE_VIEWS, SEARCH_VIEWS, EPISODE_API_STATE, normalizeEpisodeTitle, type EpisodeView, type FilterValue } from "./library-episode-selection";
import { useSearchParams, useRouter } from "next/navigation";
import { DownloadLibrary } from "../../../features/offline/download-library";
import { browserOffline } from "../../../features/offline/browser-offline-store";
import { useLanguage } from "../../../components/LanguageProvider";
import { api } from "../../../lib/api";
import { LibraryEpisodeRow } from "./library-episode-row";
import { useLibraryEpisodes } from "./use-library-episodes";
import { useFollowedFeedRefresh } from "./use-followed-feed-refresh";
import { useLibraryReturnPosition, type LibrarySelection } from "./use-library-return-position";


function LibraryPageContent() {
  const router = useRouter();
  const { text } = useLanguage();
  const searchParams = useSearchParams();
  const [view, setView] = useState<EpisodeView>(() => {
    const requested = searchParams.get("view");
    return EPISODE_VIEWS.includes(requested as EpisodeView) ? requested as EpisodeView : "inbox";
  });
  const [filter, setFilter] = useState<FilterValue>("all");
  const [queryDraft, setQueryDraft] = useState("");
  const [query, setQuery] = useState("");
  const [dismissing, setDismissing] = useState(false);
  const [error, setError] = useState("");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const { items: episodes, loading, refreshing, error: loadError, refresh: loadEpisodes } = useLibraryEpisodes(EPISODE_API_STATE[view]);
  const feeds = useFollowedFeedRefresh(loadEpisodes, text);
  const restoreSelection = useCallback((saved: LibrarySelection) => {
    if (EPISODE_VIEWS.includes(saved.view as EpisodeView)) setView(saved.view as EpisodeView);
    setFilter(saved.filter === "ready" ? "ready" : "all");
    setQuery(saved.query);
    setQueryDraft(saved.queryDraft);
    setVisibleCount(Math.max(PAGE_SIZE, Math.min(300, saved.visibleCount)));
  }, []);
  const captureReturn = useLibraryReturnPosition({ view, filter, query, queryDraft, visibleCount }, restoreSelection, loading);

  const visible = useMemo(() => episodes.filter((episode) => {
    if (filter === "ready" && !episode.workspace_ready) return false;
    if (SEARCH_VIEWS.has(view) && !normalizeEpisodeTitle(episode.title).includes(normalizeEpisodeTitle(query))) return false;
    return true;
  }), [episodes, filter, query, view]);

  function selectView(value: EpisodeView) {
    if (value === view) return;
    setError("");
    setVisibleCount(PAGE_SIZE);
    setFilter("all");
    setQueryDraft("");
    setQuery("");
    setView(value);
    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.set("view", value);
    window.history.replaceState(window.history.state, "", nextUrl);
  }

  async function dismissInbox() {
    if (dismissing) return;
    setDismissing(true);
    setError("");
    try {
      await api<{ dismissed: number }>("/api/episodes/inbox/dismiss", { method: "POST" });
      await loadEpisodes();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : text("无法清空收件箱", "Could not dismiss inbox"));
    } finally {
      setDismissing(false);
    }
  }

  function submitSearch(event: React.FormEvent) {
    event.preventDefault();
    setVisibleCount(PAGE_SIZE);
    setQuery(queryDraft);
    void loadEpisodes();
  }

  return (
    <div className="library-page podwise-library-page episodes-library-page" onClickCapture={captureReturn}>
      <LibraryEpisodesToolbar view={view} filter={filter} queryDraft={queryDraft} refreshing={refreshing || feeds.syncing}
        onDownloads={() => router.push("/dashboard/episodes?view=downloads")}
        dismissing={dismissing} selectView={selectView} onRefresh={() => { setError(""); void feeds.refresh(); }}
        onFilter={value => { setVisibleCount(PAGE_SIZE); setFilter(value); }} onDismiss={() => void dismissInbox()}
        onSearch={submitSearch} onQueryDraft={setQueryDraft} />
      {error || feeds.message || loadError ? <div role="alert" className="library-inline-state is-error">{error || feeds.message || loadError}</div> : null}
      {loading ? <div className="library-inline-state">{text("正在读取资料库…", "Loading library…")}</div> : (
        <div className="podwise-library-list">
          {visible.slice(0, visibleCount).map((episode) => <LibraryEpisodeRow key={episode.id} episode={episode} view={view} onStateChange={() => void loadEpisodes()} />)}
          {!visible.length ? <div className="library-inline-state"><strong>{text("这里还没有节目", "No episodes here yet")}</strong></div> : null}
          {visibleCount < visible.length ? <button type="button" className="library-load-more" onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}>{text("加载更多", "Load more")}</button> : null}
        </div>
      )}

    </div>
  );
}

const noop = () => undefined;

function LibraryEpisodesFallback() {
  const { text } = useLanguage();
  return <div className="library-page podwise-library-page episodes-library-page">
    <LibraryEpisodesToolbar view="inbox" filter="all" queryDraft="" refreshing={false}
      onDownloads={noop} dismissing={false} selectView={noop} onRefresh={noop}
      onFilter={noop} onDismiss={noop} onSearch={(event) => event.preventDefault()} onQueryDraft={noop} />
    <div className="library-inline-state">{text("正在读取资料库…", "Loading library…")}</div>
  </div>;
}

function LibraryPageBody() {
  return <Suspense fallback={<LibraryEpisodesFallback />}>
    <LibraryRouteContent />
  </Suspense>;
}

function LibraryRouteContent() {
  const params = useSearchParams(), router = useRouter();
  return params.get("view") === "downloads"
    ? <DownloadLibrary port={browserOffline} selectView={view => router.push(`/dashboard/episodes?view=${view}`)} />
    : <LibraryPageContent />;
}

export default function LibraryPage() {
  return <MemberOnlyPage><LibraryPageBody /></MemberOnlyPage>;
}
