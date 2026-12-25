"use client";
import { useRequireMember } from "../../../../features/accounts/member-action";
import { usePublicBrowsing } from "../../../../features/accounts/session-context";

import type { ListDraft } from "../../lists/list-editor";
import { episodeCoverUrl } from "../../../../lib/episode-presentation";

import Link from "../../../../features/accounts/episode-link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { EpisodeListItem } from "../../../../components/EpisodeCard";
import { useLanguage } from "../../../../components/LanguageProvider";
import { useEpisodeLivePlayback, usePlayerControl } from "../../../../components/PlayerProvider";
import { createOptimisticSequencer } from "../../../../features/optimistic/optimistic-mutation";
import { api } from "../../../../lib/api";
import { isEpisodeInPlayerQueue } from "../../../../features/player/player-queue-api";
import { EpisodeAddToListDialog } from "../../episodes/[id]/episode-add-to-list-dialog";
import type { NamedList } from "../../episodes/[id]/episode-types";
import { LibraryEpisodeControlDialog } from "../../episodes/library-episode-control-dialog";
import { PodcastEpisodeRowSurface } from "./podcast-episode-row-surface";

export function PodcastEpisodeRow({ episode }: { episode: EpisodeListItem }) {
  const { text } = useLanguage();
  const requireMember = useRequireMember();
  const guest = usePublicBrowsing();
  const player = usePlayerControl();
  const livePlayback = useEpisodeLivePlayback(episode.id);
  const [menuOpen, setMenuOpen] = useState(false);
  const initialFlags = { starred: Boolean(episode.starred), completed: Boolean(episode.completed), is_read: Boolean(episode.is_read) };
  const [localState, setState] = useState({ source: episode, ...initialFlags });
  const state = localState.source === episode ? localState : initialFlags;
  const [optimisticQueued, setOptimisticQueued] = useState<{ source: EpisodeListItem; value: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [lists, setLists] = useState<NamedList[]>([]);
  const [listOpen, setListOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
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
      stateTx.abortAll();
      queueTx.abortAll();
    };
  }, [episode.id]);
  const queued = isEpisodeInPlayerQueue(episode.id, player.current, player.queue)
    || (optimisticQueued?.source === episode && optimisticQueued.value);

  const closeMenu = useCallback((restoreFocus = true) => {
    setMenuOpen(false);
    setError("");
    if (restoreFocus) window.requestAnimationFrame(() => triggerRef.current?.focus());
  }, []);

  async function updateState(key: "starred" | "completed" | "is_read") {
    if (!requireMember()) return;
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
    } catch (reason) {
      if (tx.signal.aborted || (reason instanceof DOMException && reason.name === "AbortError")) return;
      if (tx.isLatest()) {
        const rollback = committedFlagsRef.current;
        setState({ source: episode, starred: rollback.starred, completed: rollback.completed, is_read: rollback.is_read });
      }
      setError(reason instanceof Error ? reason.message : text("操作失败", "Action failed"));
    } finally {
      tx.finish();
    }
  }

  async function queueEpisode(position: "next" | "end") {
    if (!requireMember()) return;
    const tx = queueSequencer.current.begin();
    setError("");
    setOptimisticQueued({ source: episode, value: true });
    closeMenu();
    try {
      await player.addToQueue(episode.id, position);
      if (tx.signal.aborted) return;
      tx.markCommitted();
      player.showQueueAddition({ imageUrl: episodeCoverUrl(episode), label: episode.podcast_title || episode.title });
    } catch (reason) {
      if (tx.signal.aborted || (reason instanceof DOMException && reason.name === "AbortError")) return;
      if (tx.isLatest()) setOptimisticQueued(null);
      setError(reason instanceof Error ? reason.message : text("无法更新播放队列", "Could not update the play queue"));
    } finally {
      tx.finish();
    }
  }

  async function openListPicker() {
    if (!requireMember()) return;
    setBusy(true);
    try {
      setLists(await api<NamedList[]>("/api/lists"));
      closeMenu(false);
      setListOpen(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : text("列表读取失败", "Failed to load lists"));
    } finally {
      setBusy(false);
    }
  }

  async function assignList(list: NamedList | null) {
    setBusy(true);
    try {
      if (list) await api(`/api/lists/${list.id}/episodes/${episode.id}`, { method: "PUT" });
      setListOpen(false);
      window.requestAnimationFrame(() => triggerRef.current?.focus());
    } finally {
      setBusy(false);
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
    } catch (reason) {
      if (reason instanceof DOMException && reason.name === "AbortError") return;
      setError(reason instanceof Error ? reason.message : text("分享失败", "Could not share"));
    }
  }

  return <>
    <PodcastEpisodeRowSurface episode={episode} read={state.is_read} queued={queued}
      menuOpen={menuOpen} triggerRef={triggerRef} Link={Link}
      livePlayback={livePlayback}
      onToggleMenu={() => { if (menuOpen) closeMenu(false); else setMenuOpen(true); }} />
    <LibraryEpisodeControlDialog
      guest={guest}
      open={menuOpen}
      episode={episode}
      starred={state.starred}
      completed={state.completed}
      read={state.is_read}
      queued={queued}
      onMarkUnread={() => void updateState("is_read")}
      busy={busy}
      error={error}
      text={text}
      onClose={closeMenu}
      onPlayNow={() => { player.playEpisode({ id: episode.id, title: episode.title, podcastTitle: episode.podcast_title, imageUrl: episodeCoverUrl(episode), durationSeconds: episode.duration_seconds }); closeMenu(); }}
      onQueueNext={() => void queueEpisode("next")}
      onQueueEnd={() => void queueEpisode("end")}
      onToggleStar={() => void updateState("starred")}
      onToggleComplete={() => void updateState("completed")}
      onAddToList={() => void openListPicker()}
      onShare={() => void shareEpisode()}
    />
    <EpisodeAddToListDialog
      open={listOpen}
      episode={{ title: episode.title, imageUrl: episodeCoverUrl(episode) }}
      lists={lists}
      busy={busy}
      text={text}
      onClose={() => { setListOpen(false); window.requestAnimationFrame(() => triggerRef.current?.focus()); }}
      onRefresh={async () => setLists(await api<NamedList[]>("/api/lists"))}
      onAssign={assignList}
      onCreate={createList}
    />
  </>;
}
