"use client";

import { useBackdropDismiss } from "../../../../components/use-backdrop-dismiss";
import { LibrarySelect } from "../../../../components/LibrarySelect";
import type { EpisodeListItem } from "../../../../../packages/podcast-domain/src/library-episode";
import styles from "./list-detail.module.css";
import { ClipActionMenu } from "../../../../components/ClipActionMenu";
import { resolveListKind } from "../../../../lib/list-kind";
import { ListDeleteDialog } from "../list-delete-dialog";
import { ListEditor, type ListKind } from "../list-editor";
import { ListIcon } from "../list-icon";
import type { LibraryClip } from "../../clips/library-clip-types";
import { episodeCoverUrl } from "../../../../../packages/podcast-domain/src/episode-presentation";

import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LibraryActivityIcon } from "../../../../components/LibraryActivityIcon";
import { AppIcon } from "../../../../components/AppIcon";
import { useLanguage } from "../../../../components/LanguageProvider";
import { durationLabel } from "../../../../../packages/podcast-domain/src/episode-presentation";
import type { LibraryPodcast } from "../../podcasts/library-podcast-types";

type CollectionEpisode = EpisodeListItem;

export type Collection = {
  icon?: string;
  kind?: ListKind | null;
  id: number;
  name: string;
  description?: string | null;
  episode_count: number;
  podcast_count: number;
  podcasts: LibraryPodcast[];
  clips?: LibraryClip[];
  clip_count?: number;
  episodes: CollectionEpisode[];
};

type Overlay = "picker" | "edit" | null;

function ListMark({ icon }: { icon?: string }) {
  return <span className="collection-detail-mark" aria-hidden="true"><ListIcon name={icon} size={21} /></span>;
}

export type CollectionPort = {
  read(signal: AbortSignal): Promise<Collection>;
  episodes(signal: AbortSignal): Promise<CollectionEpisode[]>;
  add(episodeID: number, signal: AbortSignal): Promise<Collection>;
  queue(episodes: CollectionEpisode[], signal: AbortSignal): Promise<void>;
  remove(signal: AbortSignal): Promise<void>;
  save(draft: import("../list-editor").ListDraft, signal: AbortSignal): Promise<Collection>;
  review(clips: LibraryClip[]): void;
};
export type CollectionSurfaces = {
  episode: (episode: CollectionEpisode, collection: Collection, refresh: () => void) => ReactNode;
  podcast: (podcast: LibraryPodcast, collection: Collection, changed: (next: LibraryPodcast) => void) => ReactNode;
  clips: (clips: LibraryClip[], remove: (id: string) => void) => ReactNode;
  share: (close: () => void) => ReactNode;
};
export function CollectionDetailSurface({ requestedKind, port, surfaces }: {
  requestedKind?: ListKind; port: CollectionPort; surfaces: CollectionSurfaces;
}) {
  const { text } = useLanguage();
  const [sharing, setSharing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [collection, setCollection] = useState<Collection | null>(null);
  const kind = resolveListKind(collection?.kind, requestedKind);
  const [allEpisodes, setAllEpisodes] = useState<CollectionEpisode[]>([]);
  const [overlay, setOverlay] = useState<Overlay>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const [clipSort, setClipSort] = useState<"added" | "date" | "episode">("added");
  const [searchDraft, setSearchDraft] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [pickerQuery, setPickerQuery] = useState("");
  const [message, setMessage] = useState("");
  const overlayTriggerRef = useRef<HTMLElement | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);

  const [refreshing, setRefreshing] = useState(false);
  const requestRef = useRef<AbortController | null>(null);
  const refreshCollection = useCallback(() => {
    requestRef.current?.abort();
    const request = new AbortController(); requestRef.current = request;
    void Promise.resolve().then(() => {
      if (request.signal.aborted) return null;
      setRefreshing(true);
      return port.read(request.signal);
    }).then(next => {
      if (!request.signal.aborted && next) { setCollection(next); setMessage(""); }
    }).catch((error: Error) => { if (!request.signal.aborted) setMessage(error.message); }).finally(() => { if (!request.signal.aborted) setRefreshing(false); });
  }, [port]);
  useEffect(() => {
    refreshCollection();
    return () => requestRef.current?.abort();
  }, [refreshCollection]);

  const closeOverlay = useCallback(() => {
    setOverlay(null);
    setPickerQuery("");
    window.requestAnimationFrame(() => {
      if (overlayTriggerRef.current?.isConnected) overlayTriggerRef.current.focus();
    });
  }, []);

  const backdropDismiss = useBackdropDismiss(closeOverlay);
  const openOverlay = useCallback((next: Exclude<Overlay, null>, trigger?: HTMLElement | null) => {
    overlayTriggerRef.current = trigger || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setOverlay(next);
  }, []);

  useEffect(() => {
    if (!overlay || overlay === "edit") return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeOverlay();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [closeOverlay, overlay]);

  useEffect(() => {
    if (!overlay || overlay === "edit") return;
    window.requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLElement>("button, input, textarea, a")?.focus());
  }, [overlay]);

  const mutation = useRef<AbortController | null>(null);
  useEffect(() => () => mutation.current?.abort(), [port]);
  async function operate(action: (signal: AbortSignal) => Promise<void>) {
    if (mutation.current) return;
    const controller = new AbortController(); mutation.current = controller;
    requestRef.current?.abort(); setRefreshing(false);
    try { await action(controller.signal); }
    catch (error) { if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : String(error)); }
    finally { if (mutation.current === controller) mutation.current = null; }
  }

  async function openPicker(trigger?: HTMLElement | null) {
    await operate(async signal => {
      const episodes = await port.episodes(signal); signal.throwIfAborted();
      setAllEpisodes(episodes); setPickerQuery(""); openOverlay("picker", trigger);
    });
  }
  async function addEpisode(episode: CollectionEpisode) {
    await operate(async signal => {
      const next = await port.add(episode.id, signal); signal.throwIfAborted();
      setCollection(next);
      setMessage(text("已将“" + episode.title + "”移入此列表。", "Moved “" + episode.title + "” to this list."));
    });
  }
  async function addAllToQueue() {
    if (!collection) return;
    await operate(async signal => {
      await port.queue(collection.episodes, signal); signal.throwIfAborted();
      setMessage(text("已将 " + collection.episode_count + " 集加入播放队列。", "Added " + collection.episode_count + " episodes to the queue."));
    });
  }
  async function deleteCollection(signal: AbortSignal) { await port.remove(signal); }

  const visibleEpisodes = useMemo(() => {
    if (kind !== "episodes") return [];
    const needle = searchQuery.trim().toLocaleLowerCase();
    if (!needle) return collection?.episodes || [];
    return (collection?.episodes || []).filter((episode) => `${episode.title} ${episode.podcast_title} ${episode.description || ""}`.toLocaleLowerCase().includes(needle));
  }, [collection?.episodes, searchQuery, kind]);

  const visiblePodcasts = useMemo(() => {
    if (kind !== "podcasts") return [];
    const needle = searchQuery.trim().toLocaleLowerCase();
    const podcasts = collection?.podcasts || [];
    if (!needle) return podcasts;
    return podcasts.filter((podcast) => `${podcast.title} ${podcast.author || ""} ${podcast.description || ""}`.toLocaleLowerCase().includes(needle));
  }, [collection?.podcasts, searchQuery, kind]);

  const available = useMemo(() => {
    const currentIds = new Set(collection?.episodes.map((episode) => episode.id) || []);
    const needle = pickerQuery.trim().toLocaleLowerCase();
    return allEpisodes.filter((episode) => !currentIds.has(episode.id) && `${episode.title} ${episode.podcast_title}`.toLocaleLowerCase().includes(needle));
  }, [allEpisodes, collection?.episodes, pickerQuery]);

  const visibleClips = useMemo(() => {
    if (kind !== "clips") return [];
    const needle = searchQuery.trim().toLocaleLowerCase();
    const clips = (collection?.clips || []).filter(clip => [clip.title, clip.episode_title, clip.podcast_title, clip.excerpt || ""].join(" ").toLocaleLowerCase().includes(needle));
    // Membership time differs from clip creation time after moving a clip.
    if (clipSort === "added") clips.sort((a, b) => Date.parse(b.added_at || b.created_at) - Date.parse(a.added_at || a.created_at));
    if (clipSort === "date") clips.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    if (clipSort === "episode") clips.sort((a, b) => a.episode_title.localeCompare(b.episode_title) || a.start_seconds - b.start_seconds);
    return clips;
  }, [collection?.clips, searchQuery, kind, clipSort]);

  function reviewClips() {
    if (!visibleClips.length) return;
    port.review(visibleClips);
  }

  if (!collection) return <div className="loading-grid">{message || text("正在读取列表…", "Loading list…")}</div>;

  return (
    <main className={`collection-detail-page ${styles.page}`} data-list-kind={kind}>
      <header className="collection-detail-header">
        <div className="collection-detail-title"><ListMark icon={collection.icon} /><h1>{collection.name}</h1></div>
        {collection.description ? <p>{collection.description}</p> : null}
        <div className="collection-detail-actions">
          {kind !== "clips" ? <button className="collection-share" type="button" onClick={() => setSharing(true)}><AppIcon name="share-up" size={16} />{text("分享", "Share")}</button> : null}
          <ClipActionMenu label={text("更多列表操作", "More list actions")} trigger={<button ref={moreTriggerRef} className="collection-more" type="button" aria-label={text("更多列表操作", "More list actions")}><AppIcon name="ellipsis" size={18} /></button>} items={[
            ...(kind === "episodes" ? [
              { label: text("全部加入队列", "Add all to queue"), icon: "list-end" as const, disabled: !collection.episode_count, action: () => void addAllToQueue() },
              { label: text("添加节目", "Add episodes"), icon: "plus" as const, action: () => void openPicker(moreTriggerRef.current) },
            ] : []),
            { label: text("编辑", "Edit"), icon: "square-pen", separator: kind === "episodes", action: () => openOverlay("edit", moreTriggerRef.current) },
            { label: text("删除", "Delete"), icon: "trash", separator: true, danger: true, action: () => setDeleting(true) },
          ]} />
        </div>
      </header>

      <div className={kind === "clips" ? styles.clipToolbar : undefined}>
        <form className={"collection-detail-search " + (kind === "clips" ? styles.clipSearch : "")} role="search" onSubmit={(event) => { event.preventDefault(); setSearchQuery(searchDraft); refreshCollection(); }}>
          <label><AppIcon name="search" size={18} /><span className="sr-only">{kind === "clips" ? text("节目、播客或片段内容", "Episode, podcast, or Clip content") : text("名称", "Name")}</span><input value={searchDraft} onChange={(event) => setSearchDraft(event.target.value)} placeholder={kind === "clips" ? text("节目、播客或片段内容", "Episode, podcast, or Clip content") : text("名称", "Name")} /></label>
          {kind === "clips" ? <LibrarySelect label={text("排序", "Sort")} variant="sort" leadingIcon="sort" value={clipSort} onChange={(next) => { setClipSort(next); refreshCollection(); }} options={[{ value: "added", label: text("添加时间", "Added") }, { value: "date", label: text("片段日期", "Clip Date") }, { value: "episode", label: text("节目", "Episode") }]} /> : null}
          <button type="submit" disabled={refreshing} aria-busy={refreshing} aria-label={text("提交搜索", "Submit search")}><LibraryActivityIcon kind="search" busy={refreshing} /></button>
        </form>
        {kind === "clips" ? <button type="button" className={styles.reviewAll} disabled={!visibleClips.length} onClick={reviewClips}><AppIcon name="circle-play" size={16} />{text("全部回顾", "Review All")}</button> : null}
      </div>

      {message ? <p className="collection-message" role="status">{message}</p> : null}

      {visiblePodcasts.length ? <section className="collection-podcast-list" aria-label={text("列表中的播客", "Podcasts in list")}>
        {visiblePodcasts.map((podcast) => surfaces.podcast(podcast, collection, next => setCollection(current => {
          if (!current) return current;
          const podcasts = current.podcasts.flatMap(item => item.id !== next.id ? [item] : next.list_id === current.id ? [next] : []);
          return { ...current, podcasts, podcast_count: podcasts.length };
        })))}
      </section> : null}

      {visibleEpisodes.length ? <section className="collection-episode-list" aria-label={text("列表中的节目", "Episodes in list")}>
        {visibleEpisodes.map(episode => <EpisodeMember key={episode.id} episode={episode} collection={collection} onChanged={refreshCollection} render={surfaces.episode} />)}
      </section> : null}

      {visibleClips.length ? surfaces.clips(visibleClips, id => setCollection(current => current ? { ...current, clips: current.clips?.filter(clip => clip.id !== id), clip_count: Math.max(0, (current.clip_count || 0) - 1) } : current)) : null}

      {!visibleEpisodes.length && !visiblePodcasts.length && !visibleClips.length ? <section className="collection-detail-empty">
        <ListMark icon={collection.icon} />
        <p>{searchQuery ? text("没有匹配的内容。", "No matching items.") : text("空列表。", "Empty list.")}</p>
      </section> : null}

      {overlay === "picker" ? <div className="collection-modal-backdrop" role="presentation" {...backdropDismiss}><section ref={dialogRef} className="collection-dialog collection-picker" role="dialog" aria-modal="true" aria-labelledby="collection-picker-title"><button className="collection-dialog-close" type="button" onClick={closeOverlay} aria-label={text("关闭", "Close")}><AppIcon name="x" size={17} /></button><h2 id="collection-picker-title">{text("添加到列表", "Add to List")}</h2><p>{text("从本地资料库选择节目", "Choose episodes from your local library")}</p><label className="collection-picker-search"><AppIcon name="search" size={16} /><input value={pickerQuery} onChange={(event) => setPickerQuery(event.target.value)} placeholder={text("搜索节目或播客", "Search episodes or podcasts")} /></label><p className="collection-picker-note">{text("每集当前只能属于一个列表；添加已有归属的节目会将它移动到这里。", "Each episode can currently belong to one collection. Adding it here will move it from another collection.")}</p><div className="collection-picker-list">{available.map((episode) => <article key={episode.id}>{episodeCoverUrl(episode) ? <img src={episodeCoverUrl(episode)} alt="" /> : <span aria-hidden="true" />}<div><strong>{episode.title}</strong><small>{episode.podcast_title} · {durationLabel(episode.duration_seconds)}</small></div><button type="button" onClick={() => void addEpisode(episode)} aria-label={text(`添加${episode.title}`, `Add ${episode.title}`)}><AppIcon name="plus" size={16} /></button></article>)}{!available.length ? <p className="collection-picker-empty">{text("没有可添加的匹配节目。", "No matching episodes are available.")}</p> : null}</div></section></div> : null}

      {sharing ? surfaces.share(() => setSharing(false)) : null}
      {deleting ? <ListDeleteDialog onClose={() => setDeleting(false)} onDelete={deleteCollection} /> : null}

      {overlay === "edit" ? <ListEditor initial={collection} kind={kind} onClose={closeOverlay} onSave={async (draft, signal) => {
        requestRef.current?.abort();
        const next = await port.save(draft, signal);
        if (!signal.aborted) setCollection(next);
      }} /> : null}


    </main>
  );
}

function EpisodeMember({ episode, collection, onChanged, render }: {
  episode: CollectionEpisode; collection: Collection; onChanged: () => void; render: CollectionSurfaces["episode"];
}) {
  return render(episode, collection, onChanged);
}
