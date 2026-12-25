"use client";

import { useBackdropDismiss } from "../../../components/use-backdrop-dismiss";

import { ShellLink as Link } from "../../../components/ShellPlatform";
import { useEffect, useRef } from "react";
import { AppIcon } from "../../../components/AppIcon";
import type { TimedPresenceState } from "../../../components/use-timed-presence";
import type { LibraryPodcast } from "./library-podcast-types";

type Props = {
  state: Exclude<TimedPresenceState, "unmounted">;
  podcast: LibraryPodcast;
  starred: boolean;
  busy: boolean;
  error: string;
  text: (zh: string, en: string) => string;
  onClose: () => void;
  onToggleStar: () => void;
  onAddToList: () => void;
  onShare: () => void;
  onUnfollow: () => void;
};

export function LibraryPodcastControlDialog({ state, podcast, starred, busy, error, text, onClose, onToggleStar, onAddToList, onShare, onUnfollow }: Props) {
  const backdropDismiss = useBackdropDismiss(onClose, state === "open");
  const dialogRef = useRef<HTMLElement>(null);
  const open = state === "open";

  useEffect(() => {
    if (!open) return;
    window.requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLButtonElement>("[data-control-action]")?.focus());
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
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
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, open]);

  return <div
    className="library-episode-control-layer is-podcast"
    data-state={state}
    role="presentation"
    aria-hidden={!open}
    {...backdropDismiss}
  >
    <section
      ref={dialogRef}
      inert={!open}
      className="library-episode-control-dialog is-podcast"
      data-state={state}
      role="dialog"
      aria-modal="true"
      aria-labelledby={`library-podcast-control-${podcast.id}`}
    >
      <h2 id={`library-podcast-control-${podcast.id}`} className="sr-only">{text("播客控制", "Podcast Control Dialog")}</h2>
      <div className="library-episode-control-panel">
        <div className="library-episode-control-main">
          <Link className="library-episode-control-identity" href={`/dashboard/podcasts/${podcast.id}`} onClick={onClose}>
            {podcast.image_url ? <img src={podcast.image_url} alt="" /> : <span className="library-row-placeholder" aria-hidden="true" />}
            <span><strong>{podcast.title}</strong>{podcast.author ? <small>{podcast.author}</small> : null}</span>
            <AppIcon name="chevron-right" size={20} />
          </Link>
          <div className="library-episode-control-actions">
            <div className="library-episode-control-group is-two-row">
              <button data-control-action type="button" disabled={busy} aria-pressed={starred} onClick={onToggleStar}><AppIcon name="star" size={16} fill={starred ? "currentColor" : "none"} />{starred ? text("取消收藏", "Unstar") : text("收藏", "Star")}</button>
              <button type="button" disabled={busy} onClick={onAddToList}><AppIcon name="import" size={16} />{text("加入列表", "Add to List")}</button>
            </div>
            <div className="library-episode-control-group is-two-row">
              <button type="button" disabled={busy} onClick={onShare}><AppIcon name="share-up" size={16} />{text("分享", "Share")}</button>
              <button type="button" disabled={busy} onClick={onUnfollow}><AppIcon name="user-minus" size={16} />{text("取消关注", "Unfollow")}</button>
            </div>
            {error ? <p className="library-episode-control-error" role="status">{error}</p> : null}
          </div>
        </div>
        <footer><button data-control-close type="button" onClick={onClose}>{text("关闭", "Close")}</button></footer>
      </div>
    </section>
  </div>;
}
