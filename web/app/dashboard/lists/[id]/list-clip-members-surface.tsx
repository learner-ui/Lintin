"use client";

import { useEffect, useRef, useState } from "react";
import { ClipCard } from "../../../../components/ClipCard";
import { useLanguage } from "../../../../components/LanguageProvider";
import { EpisodeClipActionsDialog } from "../../episodes/[id]/episode-clip-actions-dialog";
import type { CreateClipList } from "../../episodes/[id]/use-clip-action-lists";
import type { ClipReviewItem } from "../../../../features/player/player-types";
import type { NamedList } from "../../episodes/[id]/episode-types";
import type { LibraryClip } from "../../clips/library-clip-types";
import styles from "../../clips/clips-library.module.css";

export type ListClipPort = {
  lists: (signal?: AbortSignal) => Promise<NamedList[]>;
  change: (clip: LibraryClip, list: NamedList | null | undefined, signal?: AbortSignal) => Promise<void>;
  createList: CreateClipList;
  startClipReview: (items: ClipReviewItem[], index?: number) => void;
};

/** Personal-list Clip members shared by Web and iOS; membership, lists and review are platform ports. */
export function ListClipMembersSurface({ clips, onRemove, port }: { clips: LibraryClip[]; onRemove: (id: string) => void; port: ListClipPort }) {
  const { text } = useLanguage();
  const { startClipReview } = port;
  const [activeId, setActiveId] = useState<string | null>(null);
  const [lists, setLists] = useState<NamedList[]>([]);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const lifetime = useRef<AbortController | null>(null);
  const pending = useRef(false);
  useEffect(() => {
    const request = new AbortController(); lifetime.current = request;
    return () => request.abort();
  }, []);
  const active = clips.find(clip => clip.id === activeId);
  function close() {
    setActiveId(null);
    requestAnimationFrame(() => { if (trigger.current?.isConnected) trigger.current.focus(); });
  }
  async function changeList(list: NamedList | null | undefined, operationSignal?: AbortSignal) {
    if (!active) throw new Error(text("片段已不可用", "Clip is no longer available"));
    if (pending.current) throw new Error(text("操作进行中", "Action in progress"));
    pending.current = true;
    const signal = operationSignal && lifetime.current ? AbortSignal.any([operationSignal, lifetime.current.signal]) : operationSignal || lifetime.current?.signal;
    try {
      await port.change(active, list, signal);
      if (!signal?.aborted) {
        if (!list || list.id !== active.list_id) onRemove(active.id);
        close();
      }
    } finally { pending.current = false; }
  }
  return <>
    <section className={styles.grid} aria-label={text("列表中的片段", "Clips in list")}>
      {clips.map(clip => <ClipCard key={clip.id} clip={clip} episode={{ title: clip.episode_title, podcastTitle: clip.podcast_title, imageUrl: clip.episode_image_url || clip.podcast_image_url }} excerpt={clip.excerpt || ""} onMore={button => { trigger.current = button; setActiveId(clip.id); }} />)}
    </section>
    {active ? <EpisodeClipActionsDialog createList={port.createList} clip={active} episode={{ id: active.episode_id, title: active.episode_title, podcastTitle: active.podcast_title, imageUrl: active.episode_image_url || active.podcast_image_url }} lists={lists} text={text} onClose={close} onDelete={signal => changeList(undefined, signal)} onSetList={changeList} onOpenLists={async () => {
      const signal = lifetime.current?.signal;
      const next = await port.lists(signal);
      if (!signal?.aborted) setLists(next);
    }} onPlay={() => {
      startClipReview([{ id: active.id, episodeId: active.episode_id, title: active.title, episodeTitle: active.episode_title, podcastTitle: active.podcast_title, imageUrl: active.episode_image_url || active.podcast_image_url, durationSeconds: active.end_seconds - active.start_seconds }]);
      close();
    }} /> : null}
  </>;
}
