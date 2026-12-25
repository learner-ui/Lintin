"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ListEditor, type ListDraft } from "../../lists/list-editor";
import styles from "./episode-add-to-list-dialog.module.css";
import { LibrarySelect } from "../../../../components/LibrarySelect";
import { AppIcon } from "../../../../components/AppIcon";
import type { NamedList } from "./episode-types";
import { listsForResource } from "../../../../lib/list-membership";
import { useBackdropDismiss } from "../../../../components/use-backdrop-dismiss";

type EpisodeIdentity = {
  title: string;
  imageUrl?: string | null;
};

type Props = {
  open: boolean;
  episode: EpisodeIdentity;
  contentType?: "episode" | "podcast" | "clip";
  lists: NamedList[];
  currentListName?: string | null;
  busy: boolean;
  text: (zh: string, en: string) => string;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onAssign: (list: NamedList | null) => Promise<void>;
  onCreate: (draft: ListDraft, signal: AbortSignal) => Promise<NamedList>;
};

export function EpisodeAddToListDialog(props: Props) {
  return props.open ? <AddToListContents {...props} /> : null;
}

function AddToListContents({ open, episode, contentType = "episode", lists: allLists, currentListName, busy, text, onClose, onRefresh, onAssign, onCreate }: Props) {
  const lists = useMemo(() => listsForResource(allLists, contentType === "podcast" ? "podcasts" : contentType === "clip" ? "clips" : "episodes"), [allLists, contentType]);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [selectedId, setSelectedId] = useState<number | "none" | "">("");
  const [createOpen, setCreateOpen] = useState(false);
  const [error, setError] = useState("");
  const backdropDismiss = useBackdropDismiss(onClose, open && !createOpen);
  const pending = useRef(false);

  const currentList = useMemo(() => lists.find((list) => list.name === currentListName), [currentListName, lists]);
  const effectiveSelectedId = selectedId === "" ? currentList?.id ?? lists[0]?.id ?? "none" : selectedId;
  const selectedList = effectiveSelectedId === "none" ? null : lists.find((list) => list.id === effectiveSelectedId) || null;

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog?.showModal();
    dialog?.querySelector<HTMLHeadingElement>("h2")?.focus({ preventScroll: true });
    return () => { dialog?.close(); document.body.style.overflow = overflow; if (previous?.isConnected) previous.focus(); };
  }, [open]);

  async function perform(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true; setError("");
    try { await action(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { pending.current = false; }
  }

  if (!open) return null;

  return createPortal(<>
      <dialog ref={dialogRef} className={`episode-list-dialog ${styles.dialog}`} onCancel={event => { event.preventDefault(); onClose(); }} onKeyDown={event => {
        if (event.key !== "Tab" || createOpen) return;
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [tabindex="0"]')];
        if (!controls.length) return;
        const index = controls.indexOf(document.activeElement as HTMLElement);
        event.preventDefault();
        const next = index < 0 ? (event.shiftKey ? controls.length - 1 : 0) : (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
        controls[next]?.focus({ preventScroll: true });
      }} {...backdropDismiss} aria-labelledby="episode-list-dialog-title" aria-describedby="episode-list-dialog-description">
        <h2 id="episode-list-dialog-title" tabIndex={-1}>{text("加入列表", "Add to List")}</h2>
        <p id="episode-list-dialog-description" className="sr-only">{text("使用列表整理内容", "Organize content into lists")}</p>
        <div className="episode-list-identity">
          {episode.imageUrl ? <img src={episode.imageUrl} alt={text("播客封面", "Podcast cover")} /> : <span aria-hidden="true" />}
          <strong>{episode.title}</strong>
        </div>
        <span className="episode-list-connector" aria-hidden="true"><AppIcon name="download" size={20} /></span>
        <LibrarySelect variant="membership" leadingIcon="list-end" label={text("选择列表", "Choose a list")} value={String(effectiveSelectedId)} options={[...lists.map(list => ({ label: list.name, value: String(list.id) })), { label: text("不属于任何列表", "No list"), value: "none" }]} onChange={value => setSelectedId(value === "none" ? "none" : Number(value))} />
        <div className="episode-list-create-row">
          <button className="episode-list-create-trigger" type="button" onClick={() => setCreateOpen(true)}><AppIcon name="plus" size={16} />{text("新建列表", "Create List")}</button>
          <button type="button" onClick={() => void perform(onRefresh)} aria-label={text("刷新列表", "Refresh lists")}><AppIcon name="rotate-ccw" size={16} /></button>
        </div>
        <div className="episode-list-dialog-divider" />
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
        <button className="episode-list-confirm" type="button" disabled={busy || (effectiveSelectedId === "none" ? !currentListName : !selectedList)} onClick={() => { if (effectiveSelectedId === "none" || selectedList) void perform(() => onAssign(selectedList)); }}><AppIcon name="download" size={16} />{busy ? text("正在添加…", "Adding…") : text("添加", "Add")}</button>
        <button className="episode-list-cancel" type="button" onClick={onClose}>{text("取消", "Cancel")}</button>
      </dialog>
      {createOpen ? <ListEditor kind={contentType === "podcast" ? "podcasts" : contentType === "clip" ? "clips" : "episodes"} onClose={() => setCreateOpen(false)} onSave={async (draft, signal) => {
        const created = await onCreate(draft, signal);
        if (!signal.aborted && listsForResource([created], contentType === "podcast" ? "podcasts" : contentType === "clip" ? "clips" : "episodes").length) setSelectedId(created.id);
      }} /> : null}
  </>, document.body);
}
