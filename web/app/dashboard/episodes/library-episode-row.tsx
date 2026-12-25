"use client";

import type { ListDraft } from "../lists/list-editor";
import { episodeCoverUrl } from "../../../lib/episode-presentation";

import Link from "../../../features/accounts/episode-link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLanguage } from "../../../components/LanguageProvider";
import { useEpisodeLivePlayback, usePlayerControl } from "../../../components/PlayerProvider";
import { api } from "../../../lib/api";
import { LibraryDeleteDialog } from "../../../components/LibraryDeleteDialog";
import { hostedMode } from "../../../features/accounts/hosted-mode";
import { createOptimisticSequencer } from "../../../features/optimistic/optimistic-mutation";
import type { EpisodeListItem } from "../../../components/EpisodeCard";
import { EpisodeAddToListDialog } from "./[id]/episode-add-to-list-dialog";
import type { NamedList } from "./[id]/episode-types";
import { LibraryEpisodeControlDialog } from "./library-episode-control-dialog";
import { LibraryEpisodeRowSurface } from "./library-episode-row-surface";
import { isEpisodeInPlayerQueue } from "../../../features/player/player-queue-api";

export function LibraryEpisodeRow({ episode, view = "updates", onStateChange, listContext }: { episode: EpisodeListItem; view?: string; onStateChange?: () => void; listContext?: { id: number; name: string } }) {
  const { text } = useLanguage();
  const player = usePlayerControl();
  const livePlayback = useEpisodeLivePlayback(episode.id);
  const ready = Boolean(episode.workspace_ready);
  const [menuOpen, setMenuOpen] = useState(false);
  // Hosted uploads occupy the user's private space; deleting one is permanent (ADR 0002).
  const deletableUpload = hostedMode && !listContext && episode.import_source_type === "local_upload";
  const [deleteUploadOpen, setDeleteUploadOpen] = useState(false);
  const initialFlags = { starred: Boolean(episode.starred), completed: Boolean(episode.completed), is_read: Boolean(episode.is_read) };
  const [localState, setState] = useState({ source: episode, ...initialFlags });
  // Revalidation can update Read/Star without remounting this keyed row.
  const state = localState.source === episode ? localState : initialFlags;
  const [optimisticQueued, setOptimisticQueued] = useState<{ source: EpisodeListItem; value: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState("");
  const [lists, setLists] = useState<NamedList[]>([]);
  const [listOpen, setListOpen] = useState(false);
  const [listBusy, setListBusy] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const membershipRequest = useRef<AbortController | null>(null);
  const stateSequencer = useRef(createOptimisticSequencer());
  const queueSequencer = useRef(createOptimisticSequencer());
  const committedFlagsRef = useRef({ source: episode, ...initialFlags });
  useEffect(() => {
    if (committedFlagsRef.current.source !== episode) {
      committedFlagsRef.current = {
        source: episode,
        starred: Boolean(episode.starred),
        completed: Boolean(episode.completed),
        is_read: Boolean(episode.is_read),
      };
    }
  }, [episode]);
  useEffect(() => {
    const stateTx = stateSequencer.current;
    const queueTx = queueSequencer.current;
    return () => {
      membershipRequest.current?.abort();
      stateTx.abortAll();
      queueTx.abortAll();
    };
  }, [episode.id]);
  const queued = isEpisodeInPlayerQueue(episode.id, player.current, player.queue)
    || (optimisticQueued?.source === episode && optimisticQueued.value);

  const closeMenu = useCallback((restoreFocus = true) => {
    setMenuOpen(false);
    setActionError("");
    if (restoreFocus) window.requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
  }, []);

  async function updateState(key: "starred" | "completed" | "is_read") {
    const next = !state[key];
    const tx = stateSequencer.current.begin();
    setState({ source: episode, ...state, [key]: next });
    closeMenu();
    try {
      await api(`/api/episodes/${episode.id}/state`, { method: "PUT", signal: tx.signal, body: JSON.stringify({ [key]: next }) });
      if (tx.signal.aborted) return;
      if (tx.shouldAdvanceCommitted()) {
        committedFlagsRef.current = { ...committedFlagsRef.current, source: episode, [key]: next };
        tx.markCommitted();
      }
      onStateChange?.();
    } catch (error) {
      if (tx.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
      if (tx.isLatest()) {
        const rollback = committedFlagsRef.current;
        setState({ source: episode, starred: rollback.starred, completed: rollback.completed, is_read: rollback.is_read });
      }
      setActionError(error instanceof Error ? error.message : text("操作失败", "Action failed"));
    } finally {
      tx.finish();
    }
  }

  async function queueEpisode(position: "next" | "end") {
    const tx = queueSequencer.current.begin();
    setActionError("");
    setOptimisticQueued({ source: episode, value: true });
    closeMenu();
    try {
      await player.addToQueue(episode.id, position);
      if (tx.signal.aborted) return;
      tx.markCommitted();
      player.showQueueAddition({ imageUrl: episodeCoverUrl(episode), label: episode.podcast_title || episode.title });
    } catch (error) {
      if (tx.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
      if (tx.isLatest()) setOptimisticQueued(null);
      setActionError(error instanceof Error ? error.message : text("无法更新播放队列", "Could not update the play queue"));
    } finally {
      tx.finish();
    }
  }

  async function removeFromLibrary() {
    if (membershipRequest.current) return;
    const request = new AbortController(); membershipRequest.current = request;
    setSaving(true);
    setActionError("");
    try {
      await api(listContext ? `/api/lists/${listContext.id}/episodes/${episode.id}` : `/api/episodes/${episode.id}/library`, { method: "DELETE", signal: request.signal });
      if (request.signal.aborted) return;
      closeMenu(false);
      onStateChange?.();
    } catch (error) {
      if (!request.signal.aborted) setActionError(error instanceof Error ? error.message : text("移除失败", "Could not remove item"));
    } finally {
      membershipRequest.current = null;
      if (!request.signal.aborted) setSaving(false);
    }
  }

  async function openListPicker() {
    setSaving(true);
    setActionError("");
    try {
      setLists(await api<NamedList[]>("/api/lists"));
      closeMenu(false);
      setListOpen(true);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : text("列表读取失败", "Failed to load lists"));
    } finally {
      setSaving(false);
    }
  }

  async function assignList(list: NamedList | null) {
    if (membershipRequest.current) throw new Error(text("操作进行中", "Action in progress"));
    const request = new AbortController(); membershipRequest.current = request;
    setListBusy(true);
    try {
      if (list) await api(`/api/lists/${list.id}/episodes/${episode.id}`, { method: "PUT", signal: request.signal });
      else if (listContext) await api(`/api/lists/${listContext.id}/episodes/${episode.id}`, { method: "DELETE", signal: request.signal });
      if (request.signal.aborted) return;
      setListOpen(false);
      onStateChange?.();
      window.requestAnimationFrame(() => triggerRef.current?.focus());
    } finally {
      membershipRequest.current = null;
      if (!request.signal.aborted) setListBusy(false);
    }
  }

  async function createList(draft: ListDraft, signal: AbortSignal) {
    const created = await api<NamedList>("/api/lists", { method: "POST", signal, body: JSON.stringify(draft) });
    if (!signal.aborted) setLists(items => [...items.filter(item => item.id !== created.id), created]);
    return created;
  }

  async function shareEpisode() {
    const url = `${window.location.origin}/dashboard/episodes/${episode.id}`;
    try {
      if (navigator.share) await navigator.share({ title: episode.title, url });
      else await navigator.clipboard.writeText(url);
      closeMenu();
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setActionError(error instanceof Error ? error.message : text("分享失败", "Could not share"));
    }
  }

  return <>
    <LibraryEpisodeRowSurface episode={episode} read={ready && state.is_read} queued={queued}
      menuOpen={menuOpen} triggerRef={triggerRef} Link={Link}
      livePlayback={livePlayback}
      onToggleMenu={() => { if (menuOpen) closeMenu(false); else setMenuOpen(true); }} />
    <LibraryEpisodeControlDialog
      variant={listContext ? "list" : "library"}
      open={menuOpen}
      episode={episode}
      starred={state.starred}
      completed={state.completed}
      read={state.is_read}
      queued={queued}
      onMarkUnread={() => void updateState("is_read")}
      busy={saving}
      error={actionError}
      text={text}
      onClose={closeMenu}
      onPlayNow={() => { player.playEpisode({ id: episode.id, title: episode.title, podcastTitle: episode.podcast_title, imageUrl: episodeCoverUrl(episode), durationSeconds: episode.duration_seconds }); closeMenu(); }}
      onQueueNext={() => void queueEpisode("next")}
      onQueueEnd={() => void queueEpisode("end")}
      onToggleStar={() => void updateState("starred")}
      onToggleComplete={() => void updateState("completed")}
      onAddToList={() => void openListPicker()}
      onShare={() => void shareEpisode()}
      showRemove={view !== "inbox"}
      removeLabel={listContext ? text("移出列表", "Remove from List") : deletableUpload ? text("删除上传", "Delete Upload") : undefined}
      onRemove={() => { if (deletableUpload) { closeMenu(false); setDeleteUploadOpen(true); } else void removeFromLibrary(); }}
    />
    {deleteUploadOpen ? <LibraryDeleteDialog
      title={text("删除这个上传？", "Delete this upload?")}
      description={text("音频、逐字稿和 AI 结果会从服务器删除，并释放你的上传空间。此操作无法撤销。", "The audio, transcript, and AI results are deleted from the server and your upload space is freed. This cannot be undone.")}
      onClose={() => setDeleteUploadOpen(false)}
      onDelete={async (signal) => { await api(`/api/uploads/${episode.id}`, { method: "DELETE", signal }); setDeleteUploadOpen(false); onStateChange?.(); }}
    /> : null}
    <EpisodeAddToListDialog
      open={listOpen}
      episode={{ title: episode.title, imageUrl: episodeCoverUrl(episode) }}
      lists={lists}
      currentListName={listContext?.name}
      busy={listBusy}
      text={text}
      onClose={() => { setListOpen(false); window.requestAnimationFrame(() => triggerRef.current?.focus()); }}
      onRefresh={async () => setLists(await api<NamedList[]>("/api/lists"))}
      onAssign={assignList}
      onCreate={createList}
    />
  </>;
}
