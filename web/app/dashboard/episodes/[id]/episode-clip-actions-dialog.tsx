"use client";

import { useEffect, useRef, useState } from "react";
import { ShellLink as Link } from "../../../../components/ShellPlatform";
import { LibraryControlSurface } from "../../../../components/LibraryControlSurface";
import styles from "./episode-clip-control.module.css";
import { AppIcon } from "../../../../components/AppIcon";
import type { EpisodeClip, NamedList } from "./episode-types";
import { EpisodeAddToListDialog } from "./episode-add-to-list-dialog";
import { LibraryDeleteDialog } from "../../../../components/LibraryDeleteDialog";
import { useClipActionLists, type CreateClipList } from "./use-clip-action-lists";

type EpisodeIdentity = {
  id: number;
  title: string;
  podcastTitle: string;
  imageUrl?: string | null;
};

type Props = {
  clip: EpisodeClip;
  episode: EpisodeIdentity;
  lists: NamedList[];
  text: (zh: string, en: string) => string;
  onClose: () => void;
  onDelete: (signal: AbortSignal) => Promise<void>;
  onOpenLists: () => Promise<void>;
  onPlay: () => void;
  onSetList: (list: NamedList | null) => Promise<void>;
  createList: CreateClipList;
};

export function EpisodeClipActionsDialog(props: Props) {
  const [view, setView] = useState<"control" | "list" | "delete">("control");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const alive = useRef(true);
  const data = useClipActionLists(props.lists, props.createList);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  async function openLists() {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError("");
    try { await props.onOpenLists(); if (alive.current) setView("list"); }
    catch (reason) { if (alive.current) setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { pending.current = false; if (alive.current) setBusy(false); }
  }
  if (view === "list") return <EpisodeAddToListDialog open contentType="clip" episode={{ title: props.clip.title, imageUrl: props.episode.imageUrl }} lists={data.lists} currentListName={props.clip.list_name} busy={busy} text={props.text} onClose={props.onClose} onRefresh={props.onOpenLists} onCreate={data.create} onAssign={async list => {
    setBusy(true);
    try { await props.onSetList(list); if (alive.current) props.onClose(); }
    finally { if (alive.current) setBusy(false); }
  }} />;
  if (view === "delete") return <LibraryDeleteDialog title={props.text("删除片段", "Delete Clip")} description={props.text("确定删除这个片段吗？此操作无法撤销。", "Are you sure you want to delete this clip? This action cannot be undone.")} onClose={props.onClose} onDelete={props.onDelete} />;
  return <ClipControl {...props} busy={busy} error={error} onAdd={() => void openLists()} onConfirmDelete={() => setView("delete")} />;
}

function ClipControl({ clip, episode, text, onClose, onPlay, busy, error, onAdd, onConfirmDelete }: Props & { busy: boolean; error: string; onAdd: () => void; onConfirmDelete: () => void }) {
  return <LibraryControlSurface title={text("片段操作", "Clip actions")} description={text("查看和管理这个片段。", "Review and manage this Clip.")} drawerBelow={1024} desktopClassName={`episode-clip-dialog ${styles.surface}`} drawerClassName={`episode-clip-dialog ${styles.surface} ${styles.sheet}`} onClose={onClose}>
    {close => <>
      <Link className={styles.preview} href={`/dashboard/clips/${encodeURIComponent(clip.id)}`}>
        <span className={styles.cover}>{episode.imageUrl ? <img src={episode.imageUrl} alt="" /> : <AppIcon name="podcast" size={24} />}<span className={styles.badge}><AppIcon name="scissors" size={14} /></span></span>
        <span className={styles.identity}><strong>{clip.title}</strong><small>{episode.title}</small></span>
        <AppIcon className={styles.chevron} name="chevron-right" size={20} />
      </Link>
      <div className={styles.actions}>
        {error ? <p role="alert">{error}</p> : null}
        <div className={styles.source}>
          <button type="button" onClick={onPlay}><AppIcon name="circle-play" size={16} />{text("播放", "Play")}</button>
          <Link href={`/dashboard/episodes/${episode.id}?tab=transcript&locate=${clip.start_seconds}`}><AppIcon name="podcast" size={16} />{text("前往单集", "Go to Episode")}</Link>
        </div>
        <button type="button" disabled={busy} onClick={onAdd}><AppIcon name="list-plus" size={16} />{clip.list_name || text("加入列表", "Add to List")}</button>
        <div className={styles.separator} role="separator" /><button type="button" className={styles.danger} onClick={onConfirmDelete}><AppIcon name="trash" size={16} />{text("删除片段", "Delete Clip")}</button>
      </div>
      <div className={styles.footer}><button type="button" onClick={close}>{text("关闭", "Close")}</button></div>
    </>}
  </LibraryControlSurface>;
}
