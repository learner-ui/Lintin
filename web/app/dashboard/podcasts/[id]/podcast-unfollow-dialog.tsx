"use client";

import { useBackdropDismiss } from "../../../../components/use-backdrop-dismiss";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { TimedPresenceState } from "../../../../components/use-timed-presence";

type Props = {
  state: TimedPresenceState;
  busy: boolean;
  text: (zh: string, en: string) => string;
  onCancel: () => void;
  onConfirm: () => void;
};

export function PodcastUnfollowDialog({ state, busy, text, onCancel, onConfirm }: Props) {
  const backdropDismiss = useBackdropDismiss(onCancel, state === "open" && !busy);
  const dialogRef = useRef<HTMLElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const open = state === "open";

  useEffect(() => {
    if (!open) return;
    window.requestAnimationFrame(() => cancelRef.current?.focus());
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (!busy) onCancel();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = [...dialogRef.current.querySelectorAll<HTMLButtonElement>("button:not([disabled])")];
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
  }, [busy, onCancel, open]);

  return createPortal(
    <div
      className="podcast-unfollow-layer"
      role="presentation"
      data-state={state}
      {...backdropDismiss}
    >
      <section
        ref={dialogRef}
        className="podcast-unfollow-dialog"
        data-state={state}
        role="alertdialog"
        aria-modal="true"
        aria-hidden={!open}
        aria-labelledby="podcast-unfollow-title"
        aria-describedby="podcast-unfollow-description"
        aria-busy={busy}
      >
        <h2 id="podcast-unfollow-title">{text("取消关注播客", "Unfollow podcast")}</h2>
        <p id="podcast-unfollow-description">{text("你之后仍可重新关注，已处理的节目不会丢失。", "You can follow again later, and any processed episodes will not be lost.")}</p>
        <div className="podcast-unfollow-actions">
          <button type="button" className="podcast-unfollow-confirm" disabled={busy} tabIndex={open ? undefined : -1} onClick={onConfirm}>
            {busy ? text("正在取消…", "Unfollowing…") : text("取消关注", "Unfollow")}
          </button>
          <button ref={cancelRef} type="button" className="podcast-unfollow-cancel" disabled={busy} tabIndex={open ? undefined : -1} onClick={onCancel}>
            {text("取消", "Cancel")}
          </button>
        </div>
      </section>
    </div>,
    document.body,
  );
}
