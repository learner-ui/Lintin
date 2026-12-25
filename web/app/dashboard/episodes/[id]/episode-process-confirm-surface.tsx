"use client";

import { useBackdropDismiss } from "../../../../components/use-backdrop-dismiss";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";

export type EpisodeProcessConfirmSurfaceProps = {
  open: boolean; title: string; description: string | null; children?: ReactNode;
  ready: boolean; loading: boolean; busy: boolean; error: string;
  text: (zh: string, en: string) => string;
  onConfirm: () => void; onCancel: () => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
};

export function EpisodeProcessConfirmSurface({ open, title, description, children, ready, loading, busy, error, text, onConfirm, onCancel, returnFocusRef }: EpisodeProcessConfirmSurfaceProps) {
  const backdropDismiss = useBackdropDismiss(onCancel, true);
  const dialogRef = useRef<HTMLElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const priorOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>("button:not(:disabled), a[href]"));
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
    return () => {
      document.body.style.overflow = priorOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onCancel, open]);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => cancelRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open || !returnFocusRef) return;
    const previous = returnFocusRef.current;
    return () => { if (previous?.isConnected) previous.focus(); };
  }, [open, returnFocusRef]);

  if (!open) return null;
  return <div className="episode-process-backdrop" role="presentation" {...backdropDismiss}>
    <section ref={dialogRef} className="episode-process-dialog" role="alertdialog" aria-modal="true" aria-labelledby="episode-process-title" aria-describedby={description ? "episode-process-description" : undefined} aria-busy={busy}>
      <div className="episode-process-heading">
        <h2 id="episode-process-title">{title}</h2>
      </div>
      {description ? <p id="episode-process-description" className="episode-process-description">{description}</p> : null}
      {children}
      {error ? <p className="episode-process-status is-error" role="alert">{error}</p> : null}
      <div className="episode-process-actions">
        <button type="button" className="episode-process-continue" disabled={!ready || loading || busy} onClick={onConfirm}>{busy ? text("正在创建任务…", "Creating task…") : text("继续", "Continue")}</button>
        <button ref={cancelRef} type="button" className="episode-process-cancel" disabled={busy} onClick={onCancel}>{text("取消", "Cancel")}</button>
      </div>
    </section>
  </div>;
}
