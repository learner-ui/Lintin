"use client";

import type { ListDraft } from "../lists/list-editor";

import { ShellLink as Link } from "../../../components/ShellPlatform";
import styles from "./library-podcast-row.module.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppIcon } from "../../../components/AppIcon";
import { useLanguage } from "../../../components/LanguageProvider";
import { useTimedPresence } from "../../../components/use-timed-presence";
import { createOptimisticSequencer } from "../../../features/optimistic/optimistic-mutation";
import { dateLabel } from "../../../../packages/podcast-domain/src/date-label";
import { plainText } from "../../../../packages/podcast-domain/src/plain-text";
import { EpisodeAddToListDialog } from "../episodes/[id]/episode-add-to-list-dialog";
import type { NamedList } from "../episodes/[id]/episode-types";
import { LibraryPodcastControlDialog } from "./library-podcast-control-dialog";

import type { LibraryPodcast } from "./library-podcast-types";
export type { LibraryPodcast } from "./library-podcast-types";

export type PodcastRowPort = {
  update(podcast: LibraryPodcast, update: { starred?: boolean; following?: boolean }, signal: AbortSignal): Promise<LibraryPodcast>;
  lists(signal?: AbortSignal): Promise<NamedList[]>;
  assign(podcast: LibraryPodcast, list: NamedList | null, signal: AbortSignal): Promise<void>;
  create(draft: ListDraft, signal: AbortSignal): Promise<NamedList>;
  share(podcast: LibraryPodcast): Promise<void>;
};
type Props = {
  port: PodcastRowPort;
  podcast: LibraryPodcast;
  onPodcastChange?: (podcast: LibraryPodcast) => void;
};

export function LibraryPodcastRowSurface({ podcast, onPodcastChange, port }: Props) {
  const { locale, text } = useLanguage();
  const [localOverride, setLocalOverride] = useState<{ source: LibraryPodcast; value: LibraryPodcast } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [listOpen, setListOpen] = useState(false);
  const [lists, setLists] = useState<NamedList[]>([]);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const membershipRequest = useRef<AbortController | null>(null);
  const stateSequencer = useRef(createOptimisticSequencer());
  const committedPodcastRef = useRef<LibraryPodcast>(podcast);
  useEffect(() => {
    committedPodcastRef.current = podcast;
  }, [podcast]);
  useEffect(() => {
    const sequencer = stateSequencer.current;
    return () => {
      membershipRequest.current?.abort();
      sequencer.abortAll();
    };
  }, [podcast.id]);
  const { state, isMounted, isOpen, open, close } = useTimedPresence(200);

  const currentPodcast = localOverride?.source === podcast ? localOverride.value : podcast;

  const publishPodcast = useCallback((next: LibraryPodcast) => {
    setLocalOverride({ source: podcast, value: next });
    onPodcastChange?.(next);
  }, [onPodcastChange, podcast]);

  const closeDialog = useCallback((restoreFocus = true) => {
    close();
    if (restoreFocus) window.requestAnimationFrame(() => triggerRef.current?.focus());
  }, [close]);

  async function updateState(update: { starred?: boolean; following?: boolean }) {
    const tx = stateSequencer.current.begin();
    setError("");
    if (update.following === false) closeDialog();
    publishPodcast({ ...currentPodcast, ...update });
    try {
      const next = await port.update(currentPodcast, update, tx.signal);
      if (tx.signal.aborted) return;
      if (tx.shouldAdvanceCommitted()) {
        committedPodcastRef.current = next;
        tx.markCommitted();
      }
      if (tx.isLatest()) publishPodcast(next);
    } catch (reason) {
      if (tx.signal.aborted || (reason instanceof DOMException && reason.name === "AbortError")) return;
      if (tx.isLatest()) publishPodcast(committedPodcastRef.current);
      setError(reason instanceof Error ? reason.message : text("操作失败", "Action failed"));
    } finally {
      tx.finish();
    }
  }

  async function openListPicker() {
    if (membershipRequest.current) return;
    const request = new AbortController(); membershipRequest.current = request;
    setBusy(true);
    setError("");
    try {
      const next = await port.lists(request.signal);
      request.signal.throwIfAborted(); setLists(next);
      closeDialog(false);
      setListOpen(true);
    } catch (reason) {
      if (!request.signal.aborted) setError(reason instanceof Error ? reason.message : text("列表读取失败", "Failed to load lists"));
    } finally {
      membershipRequest.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  async function assignList(list: NamedList | null) {
    if (membershipRequest.current) throw new Error(text("操作进行中", "Action in progress"));
    const request = new AbortController(); membershipRequest.current = request;
    setBusy(true);
    setError("");
    try {
      await port.assign(currentPodcast, list, request.signal);
      if (request.signal.aborted) return;
      const assigned = { ...currentPodcast, list_id: list?.id ?? null, list_name: list?.name ?? null };
      committedPodcastRef.current = assigned;
      publishPodcast(assigned);
      setListOpen(false);
      window.requestAnimationFrame(() => triggerRef.current?.focus());
    } finally {
      membershipRequest.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  async function createList(draft: ListDraft, signal: AbortSignal) {
    const created = await port.create(draft, signal);
    if (!signal.aborted) setLists(items => [...items.filter(item => item.id !== created.id), created]);
    return created;
  }

  async function sharePodcast() {
    if (membershipRequest.current) return;
    const request = new AbortController(); membershipRequest.current = request;
    setBusy(true);
    try {
      await port.share(currentPodcast);
      request.signal.throwIfAborted();
      closeDialog();
    } catch (reason) {
      if (reason instanceof DOMException && reason.name === "AbortError") return;
      setError(reason instanceof Error ? reason.message : text("分享失败", "Could not share"));
    } finally {
      membershipRequest.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  async function refreshLists() {
    if (membershipRequest.current) return;
    const request = new AbortController(); membershipRequest.current = request;
    try {
      const next = await port.lists(request.signal);
      request.signal.throwIfAborted(); setLists(next);
    } finally { membershipRequest.current = null; }
  }

  const description = plainText(currentPodcast.description);
  const starred = Boolean(currentPodcast.starred);

  return <>
    <article className={"library-podcast-row " + styles.row} data-ui-interactive="surface" aria-busy={busy}>
      <Link
        className="library-podcast-main"
        href={`/dashboard/podcasts/${currentPodcast.id}`}
        aria-label={currentPodcast.title}
      >
        {currentPodcast.image_url ? <img src={currentPodcast.image_url} alt="" /> : <span className="library-row-placeholder" aria-hidden="true" />}
        <div className="library-podcast-copy">
          <h3>{currentPodcast.title}</h3>
          {description ? <p>{description}</p> : null}
          <div className="library-podcast-dates">
            {currentPodcast.resolved_at ? <span>{text("关注：", "Follow: ")}{dateLabel(currentPodcast.resolved_at, locale)}</span> : null}
            {currentPodcast.latest_published_at ? <span>{text("更新：", "Update: ")}{dateLabel(currentPodcast.latest_published_at, locale)}</span> : null}
          </div>
        </div>
      </Link>
      <button
        ref={triggerRef}
        type="button"
        className="library-row-more"
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        onClick={() => isOpen ? closeDialog(false) : open()}
        aria-label={text(`更多操作：${currentPodcast.title}`, `More actions for ${currentPodcast.title}`)}
      ><AppIcon name="ellipsis-vertical" size={16} /></button>
      {!isOpen && error ? <span className="sr-only" role="status">{error}</span> : null}
    </article>
    {isMounted ? <LibraryPodcastControlDialog
      state={state === "unmounted" ? "closed" : state}
      podcast={currentPodcast}
      starred={starred}
      busy={busy}
      error={error}
      text={text}
      onClose={closeDialog}
      onToggleStar={() => void updateState({ starred: !starred })}
      onAddToList={() => void openListPicker()}
      onShare={() => void sharePodcast()}
      onUnfollow={() => void updateState({ following: false })}
    /> : null}
    <EpisodeAddToListDialog
      open={listOpen}
      episode={{ title: currentPodcast.title, imageUrl: currentPodcast.image_url }}
      contentType="podcast"
      lists={lists}
      currentListName={currentPodcast.list_name}
      busy={busy}
      text={text}
      onClose={() => { membershipRequest.current?.abort(); setBusy(false); setListOpen(false); window.requestAnimationFrame(() => triggerRef.current?.focus()); }}
      onRefresh={refreshLists}
      onAssign={assignList}
      onCreate={createList}
    />
  </>;
}
