"use client";

import { useBackdropDismiss } from "./use-backdrop-dismiss";
import { LibraryConfirmationDialog } from "./LibraryConfirmationDialog";

import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { ComponentType } from "react";
import type { ShellLinkProps } from "./ShellPlatform";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LibraryEpisodeControlSurface as LibraryEpisodeControlDialog } from "../app/dashboard/episodes/library-episode-control-surface";
import { queueTimeLabel } from "../../packages/podcast-domain/src/time-label";
import { RefreshCw } from "lucide-react";
import { AppIcon } from "./AppIcon";
import { useLanguage } from "./LanguageProvider";
import type { PlayerEpisode } from "../features/player/player-types";

type PlayerQueueDrawerProps = {
  Link: ComponentType<ShellLinkProps>;
  state: "open" | "closed";
  current: PlayerEpisode | null;
  currentTime: number;
  duration: number;
  queue: PlayerEpisode[];
  persistenceError?: string;
  onClose: () => void;
  onClear: () => Promise<void>;
  onPlayEpisode: (episode: PlayerEpisode) => void;
  onRemoveEpisode: (episode: PlayerEpisode) => Promise<void>;
  onRefresh: () => Promise<void>;
  onReorder: (episodes: PlayerEpisode[]) => Promise<void>;
  onSave: (name: string) => Promise<void>;
};

function SortableQueueEpisode({
  episode,
  moveLabel,
  actionLabel,
  onOpen,
}: {
  episode: PlayerEpisode;
  moveLabel: string;
  actionLabel: string;
  onOpen: () => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: episode.id });

  return (
    <article
      ref={setNodeRef}
      role="listitem"
      data-queue-episode={episode.id}
      className={isDragging ? "is-dragging" : undefined}
      style={{ transform: CSS.Transform.toString(transform), transition }}
    >
      <button type="button" className="queue-episode-button" onClick={onOpen} aria-label={actionLabel} aria-haspopup="dialog">
        <span className="queue-episode-cover">
          {/* RSS cover origins are user-provided and cannot be enumerated for next/image. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {episode.imageUrl ? <img src={episode.imageUrl} alt="" /> : <span className="queue-cover-placeholder" aria-hidden="true" />}
          <span className="queue-row-play"><AppIcon name="play" size={12} /></span>
        </span>
        <span className="queue-episode-copy">
          <strong>{episode.title}</strong>
          <small>{queueTimeLabel(episode.playPositionSeconds)}/{queueTimeLabel(episode.durationSeconds)}</small>
        </span>
      </button>
      <button ref={setActivatorNodeRef} type="button" className="queue-drag-handle" aria-label={moveLabel} title={moveLabel} {...attributes} {...listeners}>
        <AppIcon name="grip" size={16} />
      </button>
    </article>
  );
}

export function PlayerQueueDrawer({
  Link,
  state,
  current,
  currentTime,
  duration,
  queue,
  persistenceError,
  onClose,
  onClear,
  onPlayEpisode,
  onRemoveEpisode,
  onRefresh,
  onReorder,
  onSave,
}: PlayerQueueDrawerProps) {
  const { text } = useLanguage();
  const drawerRef = useRef<HTMLDivElement>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [listName, setListName] = useState("");
  const [clearing, setClearing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [queueSync, setQueueSync] = useState(true);
  const [actionError, setActionError] = useState("");
  const [selectedEpisode, setSelectedEpisode] = useState<PlayerEpisode | null>(null);
  const backdropDismiss = useBackdropDismiss(onClose, state === "open" && selectedEpisode === null);
  const [controlOpen, setControlOpen] = useState(false);
  const [controlBusy, setControlBusy] = useState(false);
  const [controlError, setControlError] = useState("");
  const controlTriggerRef = useRef<HTMLElement | null>(null);
  const controlRevisionRef = useRef(0);
  const controlPendingRef = useRef(false);
  const upNext = useMemo(
    () => queue.filter((episode) => episode.id !== current?.id),
    [current?.id, queue],
  );
  const [orderedIds, setOrderedIds] = useState(() => upNext.map((episode) => episode.id));
  const orderedUpNext = useMemo(() => {
    const episodesById = new Map(upNext.map((episode) => [episode.id, episode]));
    const retained = orderedIds.flatMap((id) => {
      const episode = episodesById.get(id);
      return episode ? [episode] : [];
    });
    const retainedIds = new Set(retained.map((episode) => episode.id));
    return [...retained, ...upNext.filter((episode) => !retainedIds.has(episode.id))];
  }, [orderedIds, upNext]);
  const dragOrderRef = useRef<PlayerEpisode[] | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const visibleQueueCount = orderedUpNext.length + (current ? 1 : 0);

  function openEpisodeControl(episode: PlayerEpisode) {
    controlTriggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    controlRevisionRef.current += 1;
    setControlError("");
    setSelectedEpisode(episode);
    setControlOpen(true);
  }

  const closeEpisodeControl = useCallback(() => {
    controlRevisionRef.current += 1;
    setControlOpen(false);
  }, []);

  const restoreQueueFocus = useCallback(() => {
    setSelectedEpisode(null);
  }, []);

  useEffect(() => {
    if (selectedEpisode || !controlTriggerRef.current) return;
    // The parent remains mounted, preserving its scroll, order and media.
    const trigger = controlTriggerRef.current;
    controlTriggerRef.current = null;
    if (trigger.isConnected) trigger.focus({ preventScroll: true });
    else drawerRef.current?.focus({ preventScroll: true });
  }, [selectedEpisode]);

  useEffect(() => () => { controlRevisionRef.current += 1; }, []);

  async function applyEpisodeAction(action: "next" | "end" | "remove") {
    if (!selectedEpisode || controlPendingRef.current) return;
    const revision = controlRevisionRef.current;
    controlPendingRef.current = true;
    setControlBusy(true);
    setControlError("");
    try {
      if (action === "remove") await onRemoveEpisode(selectedEpisode);
      else {
        const others = orderedUpNext.filter((item) => item.id !== selectedEpisode.id);
        await onReorder(action === "next" ? [selectedEpisode, ...others] : [...others, selectedEpisode]);
      }
      setOrderedIds([]);
      if (revision === controlRevisionRef.current) closeEpisodeControl();
    } catch {
      if (revision === controlRevisionRef.current) setControlError(text("无法更新队列，请重试。", "Could not update the queue. Try again."));
    } finally {
      controlPendingRef.current = false;
      setControlBusy(false);
    }
  }

  useEffect(() => {
    const drawer = drawerRef.current;
    if (!drawer) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    drawer.focus({ preventScroll: true });
    const keepFocusInside = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const focusable = [...drawer.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )];
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (document.activeElement === drawer) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    drawer.addEventListener("keydown", keepFocusInside);
    return () => {
      drawer.removeEventListener("keydown", keepFocusInside);
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  async function clearQueue() {
    if (!queue.length) return;
    setClearing(true);
    setActionError("");
    try {
      await onClear();
    } catch {
      setActionError(text("无法清空队列，请重试。", "Could not clear the queue. Try again."));
    } finally {
      setClearing(false);
    }
  }

  async function refreshQueue() {
    setRefreshing(true);
    setActionError("");
    try {
      await onRefresh();
      setOrderedIds([]);
    } catch {
      setActionError(text("无法刷新队列，请重试。", "Could not refresh the queue. Try again."));
    } finally {
      setRefreshing(false);
    }
  }

  function moveEpisode(event: DragOverEvent | DragEndEvent) {
    const overId = Number(event.over?.id);
    const activeId = Number(event.active.id);
    const currentOrder = dragOrderRef.current ?? orderedUpNext;
    if (!Number.isFinite(overId) || overId === activeId) return currentOrder;
    const from = currentOrder.findIndex((episode) => episode.id === activeId);
    const to = currentOrder.findIndex((episode) => episode.id === overId);
    if (from < 0 || to < 0) return currentOrder;
    const nextOrder = arrayMove(currentOrder, from, to);
    dragOrderRef.current = nextOrder;
    setOrderedIds(nextOrder.map((episode) => episode.id));
    return nextOrder;
  }

  async function finishReorder(event: DragEndEvent) {
    const nextOrder = dragOrderRef.current ?? orderedUpNext;
    dragOrderRef.current = null;
    if (!event.over) {
      setOrderedIds(upNext.map((episode) => episode.id));
      return;
    }
    const orderChanged = nextOrder.length === upNext.length
      && nextOrder.some((episode, index) => episode.id !== upNext[index]?.id);
    if (!orderChanged) return;
    setReordering(true);
    setActionError("");
    try {
      await onReorder(nextOrder);
    } catch {
      setOrderedIds(upNext.map((episode) => episode.id));
      setActionError(text("无法保存队列顺序，请重试。", "Could not save the queue order. Try again."));
    } finally {
      setReordering(false);
    }
  }

  if (typeof document === "undefined") return null;

  return createPortal(
    <><div
      className="queue-drawer-layer"
      data-state={state}
      {...backdropDismiss}
    >
      <div ref={drawerRef} className="player-drawer queue-drawer" data-state={state} inert={state === "closed" || selectedEpisode !== null} role="dialog" aria-modal="true" aria-hidden={state === "closed" || selectedEpisode !== null} aria-labelledby="queue-drawer-title" tabIndex={-1}>
        <span id="queue-drawer-title" className="visually-hidden">{text("播放队列", "Play queue")}</span>
        <div className="queue-drawer-handle" aria-hidden="true" />
        <div className="queue-drawer-scroll">
          {current ? (
            <section className="queue-now" aria-labelledby="queue-now-heading">
              <h3 id="queue-now-heading">{text("当前", "Current")}</h3>
              <button type="button" className="queue-now-card" aria-haspopup="dialog" onClick={() => openEpisodeControl(current)}>
                {/* RSS cover origins are user-provided and cannot be enumerated for next/image. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {current.imageUrl ? <img src={current.imageUrl} alt="" /> : <span className="queue-cover-placeholder" aria-hidden="true" />}
                <span className="queue-now-copy">
                  <strong>{current.title}</strong>
                  <small>{queueTimeLabel(currentTime)}/{queueTimeLabel(duration)}</small>
                </span>
              </button>
            </section>
          ) : null}

          <section className="queue-up-next" aria-labelledby="queue-up-next-heading">
            <h3 id="queue-up-next-heading">{text("接下来", "Next")}</h3>
            {orderedUpNext.length ? (
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                modifiers={[restrictToVerticalAxis, restrictToParentElement]}
                onDragStart={() => {
                  dragOrderRef.current = orderedUpNext;
                }}
                onDragOver={moveEpisode}
                onDragEnd={(event) => void finishReorder(event)}
                onDragCancel={() => {
                  dragOrderRef.current = null;
                  setOrderedIds(upNext.map((episode) => episode.id));
                }}
              >
                <SortableContext items={orderedUpNext.map((episode) => episode.id)} strategy={verticalListSortingStrategy}>
                  <div className="queue-list drawer-queue" role="list" aria-busy={reordering}>
                    {orderedUpNext.map((episode) => (
                      <SortableQueueEpisode
                        key={episode.id}
                        episode={episode}
                        moveLabel={text(`调整队列顺序：${episode.title}`, `Reorder queue: ${episode.title}`)}
                        actionLabel={text(`节目操作：${episode.title}`, `Episode actions: ${episode.title}`)}
                        onOpen={() => openEpisodeControl(episode)}
                      />
                    ))}
                  </div>
                </SortableContext>
              </DndContext>
            ) : (
              <div className="queue-empty" role="status">
                <AppIcon name="list-end" size={24} />
                <strong>{text("队列已经播放完了", "You are all caught up")}</strong>
                <p>{text("从资料库选择单集并加入队尾。", "Choose episodes from your library and add them to the queue.")}</p>
                <Link href="/dashboard/episodes">{text("浏览单集", "Browse episodes")}</Link>
              </div>
            )}
          </section>
        </div>

        <footer className="queue-drawer-footer">
          <div className="queue-footer-main">
            <span className="queue-count">{text(`队列 ${visibleQueueCount}/100`, `Queue ${visibleQueueCount}/100`)}</span>
            <label className="queue-sync-control">
              <button type="button" role="checkbox" aria-checked={queueSync} onClick={() => setQueueSync((value) => !value)}>
                {queueSync ? <AppIcon name="check" size={16} /> : null}
              </button>
              <span>{text("队列同步", "Queue Sync")}</span>
            </label>
            <div className="queue-footer-actions">
              <button type="button" className="queue-footer-icon" disabled={refreshing} onClick={() => void refreshQueue()} aria-label={text("刷新队列", "Refresh queue")} title={text("刷新队列", "Refresh queue")}>
                <RefreshCw size={16} aria-hidden="true" />
              </button>
              <button type="button" className="queue-footer-icon" disabled={clearing || !queue.length} onClick={() => void clearQueue()} aria-label={text("清空队列", "Clear queue")} title={text("清空队列", "Clear queue")}>
                <AppIcon name="trash" size={16} />
              </button>
              <button type="button" className="queue-footer-save" disabled={!queue.length} onClick={() => { setListName(""); setSaveOpen(true); }}>
                <AppIcon name="list-plus" size={16} />
                <span>{text("保存为列表", "Save as List")}</span>
              </button>
            </div>
            <button type="button" className="queue-footer-close" onClick={onClose} aria-label={text("关闭播放队列", "Close play queue")} title={text("关闭", "Close")}>
              <AppIcon name="chevron-down" size={20} />
            </button>
          </div>
          <p className="queue-action-status" aria-live="polite">{actionError || persistenceError}</p>
        </footer>
      </div>
    </div>
      {saveOpen && <LibraryConfirmationDialog title={text("保存为列表", "Save as List")} description={text("给这个播放队列命名", "Name this queue")}
        confirmLabel={text("保存", "Save")} pendingLabel={text("保存中…", "Saving…")} confirmDisabled={!listName.trim()}
        onClose={() => setSaveOpen(false)} onConfirm={() => onSave(listName.trim())}>
        <input className="queue-list-name" aria-label={text("列表名称", "List name")} value={listName} maxLength={100} onChange={event => setListName(event.target.value)} />
      </LibraryConfirmationDialog>}
      {selectedEpisode ? <LibraryEpisodeControlDialog
        Link={Link}
        variant="queue"
        open={controlOpen && state === "open"}
        episode={{ id: selectedEpisode.id, title: selectedEpisode.title, podcast_title: selectedEpisode.podcastTitle, podcast_image_url: selectedEpisode.imageUrl }}
        busy={controlBusy}
        error={controlError}
        text={text}
        onClose={closeEpisodeControl}
        onAfterClose={restoreQueueFocus}
        onPlayNow={() => { onPlayEpisode(selectedEpisode); closeEpisodeControl(); onClose(); }}
        onQueueNext={() => void applyEpisodeAction("next")}
        onQueueEnd={() => void applyEpisodeAction("end")}
        onRemove={() => void applyEpisodeAction("remove")}
      /> : null}
    </>,
    document.body,
  );
}
