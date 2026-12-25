"use client";

import type { ListDraft } from "../../lists/list-editor";

import { useCallback, useEffect, useRef, useState } from "react";
import { AppIcon } from "../../../../components/AppIcon";
import { useTimedPresence } from "../../../../components/use-timed-presence";
import { createOptimisticSequencer } from "../../../../features/optimistic/optimistic-mutation";
import { EpisodeAddToListDialog } from "../../episodes/[id]/episode-add-to-list-dialog";
import type { NamedList } from "../../episodes/[id]/episode-types";
import { PodcastUnfollowDialog } from "./podcast-unfollow-dialog";

import type { PodcastActionData } from "./podcast-detail-types";
export type { PodcastActionData } from "./podcast-detail-types";

export type PodcastDetailActionPort = {
  update(podcast: PodcastActionData, update: { starred?: boolean; notifications_enabled?: boolean; following?: boolean }, signal: AbortSignal): Promise<PodcastActionData>;
  lists(signal: AbortSignal): Promise<NamedList[]>;
  assign(podcast: PodcastActionData, list: NamedList | null, signal: AbortSignal): Promise<PodcastActionData>;
  create(draft: ListDraft, signal: AbortSignal): Promise<NamedList>;
  copy(podcast: PodcastActionData): Promise<void>;
  share(podcast: PodcastActionData): Promise<void>;
};
export type PodcastDetailActionsProps = {
  guest?: boolean;
  podcast: PodcastActionData;
  syncing: boolean;
  filtersOpen: boolean;
  text: (zh: string, en: string) => string;
  onRefresh: () => Promise<void>;
  onToggleFilters: () => void;
  onPodcastChange: (podcast: PodcastActionData) => void;
  onMessage: (message: string) => void;
};

export function PodcastDetailActionsSurface({ podcast, syncing, filtersOpen, text, onRefresh, onToggleFilters, onPodcastChange, onMessage, port, guest = false }: PodcastDetailActionsProps & { port: PodcastDetailActionPort }) {
  const active = useRef(new Set<AbortController>());
  const stateSequencer = useRef(createOptimisticSequencer());
  const committedPodcastRef = useRef<PodcastActionData>(podcast);
  const alive = useRef(false);
  useEffect(() => {
    if (committedPodcastRef.current.id !== podcast.id) {
      committedPodcastRef.current = podcast;
    }
  }, [podcast]);
  useEffect(() => {
    alive.current = true;
    const requests = active.current;
    const sequencer = stateSequencer.current;
    return () => {
      alive.current = false;
      requests.forEach(request => request.abort());
      requests.clear();
      sequencer.abortAll();
    };
  }, []);
  // Unmount cancels pending port work; overlapping actions keep the original Web behavior.
  async function request<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController(); active.current.add(controller);
    try { const result = await work(controller.signal); controller.signal.throwIfAborted(); return result; }
    finally { active.current.delete(controller); }
  }
  const [listOpen, setListOpen] = useState(false);
  const [lists, setLists] = useState<NamedList[]>([]);
  const [busy, setBusy] = useState(false);
  const moreRootRef = useRef<HTMLDivElement>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const listTriggerRef = useRef<HTMLButtonElement>(null);
  const followTriggerRef = useRef<HTMLButtonElement>(null);
  const {
    state: moreState,
    isMounted: moreIsMounted,
    isOpen: moreIsOpen,
    open: openMore,
    close: closeMorePresence,
  } = useTimedPresence(150);
  const {
    state: unfollowState,
    isMounted: unfollowIsMounted,
    open: openUnfollow,
    close: closeUnfollowPresence,
  } = useTimedPresence(150);

  const closeMore = useCallback((restoreFocus = true) => {
    closeMorePresence();
    if (restoreFocus) window.requestAnimationFrame(() => moreTriggerRef.current?.focus());
  }, [closeMorePresence]);

  const openMoreFromKeyboard = useCallback((edge: "first" | "last") => {
    openMore();
    window.requestAnimationFrame(() => {
      const items = moreRootRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]');
      items?.[edge === "first" ? 0 : Math.max(0, items.length - 1)]?.focus();
    });
  }, [openMore]);

  useEffect(() => {
    if (!moreIsOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (!moreRootRef.current?.contains(event.target as Node)) closeMore(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeMore();
    };
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("keydown", escape);
    };
  }, [closeMore, moreIsOpen]);

  function moveMoreMenuFocus(event: React.KeyboardEvent<HTMLDivElement>) {
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]')];
    const activeIndex = items.indexOf(document.activeElement as HTMLElement);
    let nextIndex: number | null = null;
    if (event.key === "ArrowDown") nextIndex = (activeIndex + 1 + items.length) % items.length;
    if (event.key === "ArrowUp") nextIndex = (activeIndex - 1 + items.length) % items.length;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = items.length - 1;
    if (event.key === "Tab") {
      closeMore(false);
      return;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    items[nextIndex]?.focus();
  }

  async function updateState(update: { starred?: boolean; notifications_enabled?: boolean; following?: boolean }, close = false) {
    const tx = stateSequencer.current.begin();
    const optimistic = { ...podcast, ...update };
    onPodcastChange(optimistic);
    if (close) closeMore();
    try {
      const next = await port.update(podcast, update, tx.signal);
      if (tx.signal.aborted) return false;
      if (tx.shouldAdvanceCommitted()) {
        committedPodcastRef.current = next;
        tx.markCommitted();
      }
      if (tx.isLatest()) onPodcastChange(next);
      return true;
    } catch (error) {
      if (tx.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return false;
      if (alive.current && tx.isLatest()) {
        onPodcastChange(committedPodcastRef.current);
      }
      if (alive.current) onMessage(error instanceof Error ? error.message : text("操作失败", "Action failed"));
      return false;
    } finally {
      tx.finish();
    }
  }

  const closeUnfollow = useCallback(() => {
    closeUnfollowPresence();
    window.requestAnimationFrame(() => followTriggerRef.current?.focus());
  }, [closeUnfollowPresence]);

  async function confirmUnfollow() {
    closeUnfollow();
    await updateState({ following: false });
  }

  async function openListPicker() {
    setBusy(true);
    try {
      setLists(await request(signal => port.lists(signal)));
      setListOpen(true);
    } catch (error) {
      if (alive.current && !(error instanceof DOMException && error.name === "AbortError")) onMessage(error instanceof Error ? error.message : text("列表读取失败", "Failed to load lists"));
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function assignList(list: NamedList | null) {
    setBusy(true);
    try {
      const assigned = await request(signal => port.assign(podcast, list, signal));
      committedPodcastRef.current = assigned;
      onPodcastChange(assigned);
      setListOpen(false);
      window.requestAnimationFrame(() => listTriggerRef.current?.focus());
    } catch (error) {
      if (alive.current && !(error instanceof DOMException && error.name === "AbortError")) onMessage(error instanceof Error ? error.message : text("无法更新列表", "Could not update the list"));
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function createList(draft: ListDraft, signal: AbortSignal) {
    const created = await port.create(draft, signal);
    if (!signal.aborted) setLists(items => [...items.filter(item => item.id !== created.id), created]);
    return created;
  }

  async function copyFeed() {
    try {
      await request(() => port.copy(podcast));
      onMessage(text("RSS 地址已复制。", "RSS address copied."));
      closeMore();
    } catch (error) {
      if (alive.current && !(error instanceof DOMException && error.name === "AbortError")) onMessage(error instanceof Error ? error.message : text("复制失败", "Copy failed"));
    }
  }

  async function sharePodcast() {
    try {
      await request(() => port.share(podcast));
      closeMore();
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      if (alive.current) onMessage(error instanceof Error ? error.message : text("分享失败", "Could not share"));
    }
  }

  const starred = Boolean(podcast.starred);
  const notificationsEnabled = Boolean(podcast.notifications_enabled);
  const following = podcast.following !== false && podcast.following !== 0;

  return <>
    <div className="podcast-detail-action-primary">
      {!guest && <>
      <button
        ref={followTriggerRef}
        className="podcast-followed"
        type="button"
        disabled={busy}
        onClick={() => following ? openUnfollow() : void updateState({ following: true })}
      ><AppIcon name={following ? "list-check" : "plus"} size={16} />{following ? text("已关注", "Followed") : text("关注", "Follow")}</button>
      <button className="podcast-star" type="button" disabled={busy} aria-pressed={starred} onClick={() => void updateState({ starred: !starred })}><AppIcon name="star" size={16} fill={starred ? "currentColor" : "none"} />{starred ? text("已收藏", "Starred") : text("收藏", "Star")}</button>
      <button ref={listTriggerRef} className="podcast-add-list" type="button" disabled={busy} onClick={() => void openListPicker()}><AppIcon name="import" size={16} />{text("加入列表", "Add to List")}</button>
      </>}
      <div ref={moreRootRef} className="podcast-more-root">
        <button
          ref={moreTriggerRef}
          className="podcast-more-trigger"
          type="button"
          aria-expanded={moreIsOpen}
          aria-haspopup="menu"
          onClick={() => moreIsOpen ? closeMore(false) : openMore()}
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            event.preventDefault();
            openMoreFromKeyboard(event.key === "ArrowDown" ? "first" : "last");
          }}
          aria-label={text("更多播客操作", "More podcast actions")}
        ><AppIcon name="ellipsis" size={17} /></button>
        {moreIsMounted ? <div className="podcast-more-menu" role="menu" tabIndex={-1} data-state={moreState} onKeyDown={moveMoreMenuFocus}>
          {!guest && <>
          <button type="button" role="menuitemcheckbox" disabled={busy} aria-checked={notificationsEnabled} onClick={() => void updateState({ notifications_enabled: !notificationsEnabled }, true)}>
            <AppIcon name="square-check-big" size={16} />
            <span className="podcast-menu-label">{text("更新提醒", "Notification")}</span>
            <span className="podcast-menu-meta">{notificationsEnabled ? text("停用", "Disable") : text("启用", "Enable")}</span>
          </button>
          <div className="podcast-menu-separator" role="separator" />
          </>}
          <button type="button" role="menuitem" onClick={() => void copyFeed()}>
            <AppIcon name="rss" size={16} />
            <span className="podcast-menu-label">RSS</span>
            <span className="podcast-menu-meta">{text("复制", "Copy")}</span>
          </button>
          <button type="button" role="menuitem" onClick={() => void sharePodcast()}><AppIcon name="share-up" size={16} /><span className="podcast-menu-label">{text("分享", "Share")}</span></button>
          <a role="menuitem" href={podcast.feed_url} target="_blank" rel="noreferrer" onClick={() => closeMore()}>
            <AppIcon name="compass" size={16} />
            <span className="podcast-menu-label">{text("原始链接", "Original Link")}</span>
            <AppIcon className="podcast-menu-trailing-icon" name="square-arrow-out" size={16} />
          </a>
        </div> : null}
      </div>
    </div>
    <div className="podcast-detail-action-mobile">
      <button type="button" disabled={syncing} onClick={() => void onRefresh()} aria-busy={syncing} aria-label={text("拉取最新节目", "Pull latest episodes")}><AppIcon className={syncing ? "podcast-search-spinner" : undefined} name={syncing ? "loader" : "arrow-down-to-line"} size={16} /></button>
      <button type="button" aria-label={text("筛选节目", "Filter episodes")} aria-expanded={filtersOpen} onClick={onToggleFilters}><AppIcon name="filter" size={16} /></button>
    </div>
    <EpisodeAddToListDialog
      open={listOpen}
      episode={{ title: podcast.title, imageUrl: podcast.image_url }}
      contentType="podcast"
      lists={lists}
      currentListName={podcast.list_name}
      busy={busy}
      text={text}
      onClose={() => { setListOpen(false); window.requestAnimationFrame(() => listTriggerRef.current?.focus()); }}
      onRefresh={async () => setLists(await request(signal => port.lists(signal)))}
      onAssign={assignList}
      onCreate={createList}
    />
    {unfollowIsMounted ? <PodcastUnfollowDialog
      state={unfollowState}
      busy={busy}
      text={text}
      onCancel={closeUnfollow}
      onConfirm={() => void confirmUnfollow()}
    /> : null}
  </>;
}
