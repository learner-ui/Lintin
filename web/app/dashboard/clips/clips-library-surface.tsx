"use client";

import { FormEvent, useMemo, useRef, useState } from "react";
import { LibraryActivityIcon } from "../../../components/LibraryActivityIcon";
import { AppIcon } from "../../../components/AppIcon";
import { ClipCard } from "../../../components/ClipCard";
import { getDashboardScrollTarget, useDashboardScrollChrome } from "../../../components/DashboardScrollChrome";
import { LibraryNav } from "../../../components/LibraryNav";
import { useLanguage } from "../../../components/LanguageProvider";
import type { ClipReviewItem } from "../../../features/player/player-types";
import { EpisodeClipActionsDialog } from "../episodes/[id]/episode-clip-actions-dialog";
import type { CreateClipList } from "../episodes/[id]/use-clip-action-lists";
import type { NamedList } from "../episodes/[id]/episode-types";
import type { LibraryClip } from "./library-clip-types";
import styles from "./clips-library.module.css";

export type ClipsLibraryData = {
  clips: LibraryClip[]; lists: NamedList[]; loading: boolean; refreshing: boolean; error: string;
  refresh: () => Promise<unknown>; loadLists: () => Promise<void>;
  mutate: (clip: LibraryClip, list: NamedList | null | undefined, signal?: AbortSignal) => Promise<void>;
};

/** Library / Clips shared by Web and iOS; platforms supply data, review playback and route params. */
export function ClipsLibrarySurface({ useClips, startClipReview, requestedClipID, onRequestedClipHandled, createList }: {
  useClips: () => ClipsLibraryData;
  startClipReview: (items: ClipReviewItem[], index?: number) => void;
  requestedClipID: string | null;
  onRequestedClipHandled: () => void;
  createList: CreateClipList;
}) {
  const { text } = useLanguage();
  const { clips, lists, loading, refreshing, refresh, error, loadLists, mutate } = useClips();
  const [queryDraft, setQueryDraft] = useState("");
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const navigationRef = useRef<HTMLElement>(null);
  const chromeLabel = text("资料库 / 片段", "Library / Clips");
  const chromeContext = useMemo(() => ({ kind: "text" as const, label: chromeLabel }), [chromeLabel]);
  useDashboardScrollChrome({ context: chromeContext, contextRevealAtChrome: true, getScrollTarget: getDashboardScrollTarget, titleAnchorRef: navigationRef });
  const visible = clips.filter((clip) => clip.episode_title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const active = clips.find((clip) => clip.id === (activeId || requestedClipID));
  function close() {
    setActiveId(null);
    if (requestedClipID) onRequestedClipHandled();
    requestAnimationFrame(() => triggerRef.current?.focus());
  }
  function submitSearch(event: FormEvent) { event.preventDefault(); setQuery(queryDraft); void refresh(); }

  return <div className="library-page podwise-library-page clips-library-page">
    <LibraryNav ref={navigationRef} />
    <form className="library-single-search clips-library-search" onSubmit={submitSearch}>
      <label><AppIcon name="search" size={18} /><span className="sr-only">{text("单集标题", "Episode title")}</span><input value={queryDraft} onChange={(event) => setQueryDraft(event.target.value)} placeholder={text("单集标题", "Episode title")} /></label>
      <button type="submit" disabled={refreshing} aria-busy={refreshing} aria-label={text("提交搜索", "Submit search")}><LibraryActivityIcon kind="search" busy={refreshing} /></button>
    </form>
    {error ? <div className="library-inline-state is-error" role="alert">{error}</div> : null}
    {loading ? <div className="library-inline-state" role="status">{text("正在读取片段…", "Loading clips…")}</div> : null}
    {!loading && !error ? <div className={styles.grid}>
      {visible.map((clip) => <ClipCard key={clip.id} clip={clip} episode={{ title: clip.episode_title, podcastTitle: clip.podcast_title, imageUrl: clip.episode_image_url || clip.podcast_image_url }} excerpt={clip.excerpt || ""} onMore={(trigger) => { triggerRef.current = trigger; setActiveId(clip.id); }} />)}
      {!visible.length ? <div className={`library-reference-empty clips-reference-empty ${styles.empty}`}><AppIcon name={query ? "search" : "scissors"} size={32} /><p>{query ? text("没有匹配的片段。", "No matching clips.") : text("还没有片段。可以从播放器创建。", "No clips yet. Create one from the player.")}</p></div> : null}
    </div> : null}
    {active ? <EpisodeClipActionsDialog createList={createList} clip={active} episode={{ id: active.episode_id, title: active.episode_title, podcastTitle: active.podcast_title, imageUrl: active.episode_image_url || active.podcast_image_url }} lists={lists} text={text} onClose={close}
      onOpenLists={loadLists} onSetList={(list) => mutate(active, list)}
      onDelete={async signal => { await mutate(active, undefined, signal); if (!signal.aborted) close(); }}
      onPlay={() => { startClipReview([{ id: active.id, episodeId: active.episode_id, title: active.title, episodeTitle: active.episode_title, podcastTitle: active.podcast_title, imageUrl: active.episode_image_url || active.podcast_image_url, durationSeconds: active.end_seconds - active.start_seconds }]); close(); }}
    /> : null}
  </div>;
}
