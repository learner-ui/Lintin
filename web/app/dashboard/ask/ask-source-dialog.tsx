"use client";
import { useBackdropDismiss } from "../../../components/use-backdrop-dismiss";

/* eslint-disable @next/next/no-img-element -- Source covers come from arbitrary podcast hosts. */

import { ShellLink as Link } from "../../../components/ShellPlatform";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppIcon } from "../../../components/AppIcon";
import { useLanguage } from "../../../components/LanguageProvider";
import { timeLabel } from "../../../../packages/podcast-domain/src/time-label";
import type { Citation } from "./ask-types";

type AskSourceDialogProps = {
  source: Citation;
  onClose: () => void;
  onPlay: (source: Citation) => void;
};

export function AskSourceDialog({ source, onClose, onPlay }: AskSourceDialogProps) {
  const { text } = useLanguage();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [closing, setClosing] = useState(false);
  const requestClose = useCallback(() => {
    if (closeTimer.current) return;
    setClosing(true);
    const duration = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0
      : window.matchMedia("(max-width: 639px)").matches ? 300 : 200;
    closeTimer.current = setTimeout(onClose, duration);
  }, [onClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.showModal();
    closeRef.current?.focus();
    const cancel = (event: Event) => { event.preventDefault(); requestClose(); };
    dialog.addEventListener("cancel", cancel);
    return () => {
      dialog.removeEventListener("cancel", cancel);
      if (closeTimer.current) clearTimeout(closeTimer.current);
      if (dialog.open) dialog.close();
      const target = returnFocusRef.current;
      window.requestAnimationFrame(() => { if (target?.isConnected) target.focus(); });
    };
  }, [requestClose]);

  const backdropDismiss = useBackdropDismiss(requestClose);
  const timestamp = timeLabel(source.start_seconds).padStart(5, "0");
  return <dialog
    ref={dialogRef}
    className="ask-source-dialog"
    data-state={closing ? "closing" : "open"}
    aria-labelledby="ask-source-title"
    {...backdropDismiss}
  >
    <header className="ask-source-dialog-heading">
      <Link href={`/dashboard/episodes/${source.episode_id}`} onClick={onClose}>
        {source.podcast_image_url ? <img src={source.podcast_image_url} alt="" /> : <span className="ask-source-cover-fallback"><AppIcon name="podcast" size={24} /></span>}
        <span className="ask-source-heading-copy"><strong id="ask-source-title">{source.episode_title}</strong><small>{source.podcast_title}</small></span>
        <AppIcon name="chevron-right" size={18} />
      </Link>
    </header>
    <div className="ask-source-dialog-body">
      <div className="ask-source-excerpt">
        <span className="ask-source-time"><AppIcon name="ask-question" size={15} />{timestamp}</span>
        <p>{source.text}</p>
      </div>
    </div>
    <div className="ask-source-dialog-actions">
      <button type="button" onClick={() => onPlay(source)}><AppIcon name="play" size={16} />{text("立即播放", "Play Now")}</button>
      <button ref={closeRef} type="button" onClick={requestClose}>{text("关闭", "Close")}</button>
    </div>
  </dialog>;
}
