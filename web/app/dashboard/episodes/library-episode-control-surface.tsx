"use client";

import { useBackdropDismiss } from "../../../components/use-backdrop-dismiss";
import { episodeCoverUrl } from "../../../../packages/podcast-domain/src/episode-presentation";

import type { ComponentType, ReactNode } from "react";
import type { ShellLinkProps } from "../../../components/ShellPlatform";
import { useEffect, useRef } from "react";
import { AppIcon } from "../../../components/AppIcon";
import type { EpisodeListItem } from "../../../../packages/podcast-domain/src/library-episode";
import { useTimedPresence } from "../../../components/use-timed-presence";
import styles from "./library-episode-actions.module.css";

type Props = {
  guest?: boolean;
  variant?: "library" | "list";
  open: boolean;
  episode: EpisodeListItem;
  starred: boolean;
  completed: boolean;
  read: boolean;
  queued?: boolean;
  onMarkUnread: () => void;
  busy: boolean;
  error: string;
  text: (zh: string, en: string) => string;
  onClose: () => void;
  onAfterClose?: () => void;
  onPlayNow: () => void;
  onQueueNext: () => void;
  onQueueEnd: () => void;
  onToggleStar: () => void;
  onToggleComplete: () => void;
  onAddToList: () => void;
  onShare: () => void;
  showRemove?: boolean;
  removeLabel?: string;
  onRemove?: () => void;
};

type QueueProps = Pick<Props, "open" | "busy" | "error" | "text" | "onClose" | "onAfterClose" | "onPlayNow" | "onQueueNext" | "onQueueEnd"> & {
  variant: "queue";
  episode: Pick<EpisodeListItem, "id" | "title" | "podcast_title" | "podcast_image_url" | "episode_image_url">;
  onRemove: () => void;
};

export type LibraryEpisodeControlProps = Props | QueueProps;
type PlatformProps = { Link: ComponentType<ShellLinkProps>; renderExport?: (state: "open" | "closed", onClose: () => void) => ReactNode };

export function LibraryEpisodeControlSurface(props: LibraryEpisodeControlProps & PlatformProps) {
  const { Link, renderExport } = props;
  const { open, episode, busy, error, text, onClose, onAfterClose, onPlayNow, onQueueNext, onQueueEnd, onRemove } = props;
  const isQueue = props.variant === "queue";
  const guest = !isQueue && props.guest;
  const isList = props.variant === "list";
  const backdropDismiss = useBackdropDismiss(onClose, open);
  const dialogRef = useRef<HTMLElement>(null);
  const exportDialog = useTimedPresence(160);
  const duration = typeof window !== "undefined" && window.matchMedia("(max-width: 1023px)").matches ? 500 : 200;
  const presence = useTimedPresence(duration);
  const { open: show, close: hide } = presence;
  useEffect(() => { if (open) show(); else hide(); }, [open, show, hide]);
  const ready = !isQueue && Boolean(props.episode.workspace_ready);
  const wasMounted = useRef(false);
  useEffect(() => {
    if (wasMounted.current && !presence.isMounted) onAfterClose?.();
    wasMounted.current = presence.isMounted;
  }, [onAfterClose, presence.isMounted]);

  useEffect(() => {
    if (!presence.isMounted) return;
    const focusFrame = open ? window.requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLButtonElement>("[data-control-action]")?.focus({ preventScroll: true })) : null;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!open) return; // A retiring panel must not intercept the next modal.
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (open) onClose();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    // Capture dismissal while open, but release keyboard ownership on exit.
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      if (focusFrame !== null) window.cancelAnimationFrame(focusFrame);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [onClose, open, presence.isMounted]);

  return <>{presence.isMounted ? <div className={`library-episode-control-layer ${styles.layer}${isQueue ? ` ${styles.queueLayer}` : ""}`} data-state={presence.state} data-control-variant={isQueue ? "queue" : "library"} role="presentation" {...backdropDismiss}>
    <section ref={dialogRef} className={`library-episode-control-dialog ${styles.dialog}${isQueue ? ` ${styles.queueDialog}` : ""}`} data-state={presence.state} data-guest={guest || undefined} inert={!open} aria-hidden={!open} data-list={isList || undefined} data-read={!guest && !isQueue && !isList && ready && props.read} data-remove={!guest && !isQueue && props.showRemove && Boolean(onRemove)} role="dialog" aria-modal="true" aria-labelledby={`library-episode-control-${episode.id}`}>
      <h2 id={`library-episode-control-${episode.id}`} className="sr-only">{text("节目控制", "Episode Control Dialog")}</h2>
      <div className="library-episode-control-panel">
        <div className="library-episode-control-main">
          <Link className="library-episode-control-identity" href={`/dashboard/episodes/${episode.id}`} onClick={onClose}>
            {episodeCoverUrl(episode) ? <img src={episodeCoverUrl(episode)} alt="" /> : <span className="library-row-placeholder" aria-hidden="true" />}
            <span><strong>{episode.title}</strong><small>{episode.podcast_title}</small></span>
            <AppIcon name="chevron-right" size={20} />
          </Link>
          <div className="library-episode-control-actions">
            <div className={`library-episode-control-group ${guest ? "is-one-row" : "is-three-row"}`}>
              <button data-control-action type="button" disabled={busy} onClick={onPlayNow}><AppIcon name={isQueue ? "circle-play" : "play"} size={16} />{text("立即播放", "Play Now")}</button>
              {!guest && <>
              <button type="button" className={!isQueue && props.queued ? styles.queued : undefined} disabled={busy} onClick={onQueueNext}><AppIcon name="list-start" size={16} />{text("接着播放", "Play Next")}</button>
              <button type="button" disabled={busy} onClick={onQueueEnd}><AppIcon name="list-end" size={16} />{isQueue ? text("移至队尾", "Move to End") : text("加入队尾", "Add to End")}</button>
              </>}
            </div>
            {isQueue ? <div className="library-episode-control-group is-one-row">
              <button className={styles.removeFromQueue} type="button" disabled={busy} onClick={onRemove}><AppIcon name="trash" size={16} />{text("移出队列", "Remove from Queue")}</button>
            </div> : <>
            {!guest && <>
            <div className="library-episode-control-group is-one-row">
              {ready ? <button type="button" disabled={busy} onClick={() => { onClose(); exportDialog.open(); }}><AppIcon name="send" size={16} />{text("导出", "Export")}</button>
                : <Link className={styles.processLink} href={`/dashboard/episodes/${episode.id}`} onClick={onClose}><AppIcon name="ask" size={16} />{text("AI 处理", "AI Process")}</Link>}
            </div>
            <div className={`library-episode-control-group ${isList ? "is-one-row" : ready && props.read ? styles.fourRows : "is-three-row"}`}>
              {!isList ? <button type="button" disabled={busy} onClick={props.onToggleStar}><AppIcon name="star" size={16} fill={props.starred ? "currentColor" : "none"} />{props.starred ? text("取消收藏", "Unstar") : text("收藏", "Star")}</button> : null}
              <button type="button" disabled={busy} onClick={props.onToggleComplete}><AppIcon name="complete" size={16} />{props.completed ? text("标记未完成", "Mark Incomplete") : text("标记完成", "Mark Complete")}</button>
              {!isList && ready && props.read ? <button type="button" disabled={busy} onClick={props.onMarkUnread}><AppIcon name="book-open" size={16} />{text("标记未读", "Mark Unread")}</button> : null}
              {!isList ? <button type="button" disabled={busy} onClick={props.onAddToList}><AppIcon name="list-plus" size={16} />{text("加入列表", "Add to List")}</button> : null}
            </div>
            </>}
            <div className="library-episode-control-group is-one-row">
              <button type="button" disabled={busy} onClick={props.onShare}><AppIcon name="share-up" size={16} />{text("分享", "Share")}</button>
            </div>
            {!guest && props.showRemove && onRemove ? <div className="library-episode-control-group is-one-row">
              <button type="button" disabled={busy} onClick={onRemove}><AppIcon name="trash" size={16} />{props.removeLabel || text("移出资料库", "Remove from Library")}</button>
            </div> : null}
            </>}
            {error ? <p className="library-episode-control-error" role="status">{error}</p> : null}
          </div>
        </div>
        <footer><button data-control-close type="button" onClick={onClose}>{text("关闭", "Close")}</button></footer>
      </div>
    </section>
  </div> : null}
    {exportDialog.isMounted && renderExport ? renderExport(exportDialog.state === "open" ? "open" : "closed", exportDialog.close) : null}
  </>;
}
