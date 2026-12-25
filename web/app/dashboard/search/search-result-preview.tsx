"use client";

/* eslint-disable @next/next/no-img-element -- Podcast cover URLs come from arbitrary RSS hosts. */

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AppIcon } from "../../../components/AppIcon";
import { ShellLink as Link } from "../../../components/ShellPlatform";
import { useBackdropDismiss } from "../../../components/use-backdrop-dismiss";
import type { SearchPreviewLoader } from "../../../../packages/podcast-domain/src/content-search-core";
import styles from "./search-result-preview.module.css";

export type SearchPreviewTarget = {
  kind: "episode" | "podcast";
  title: string;
  subtitle?: string | null;
  imageUrl?: string | null;
  href: string;
  description: string;
  /** A local result loads its full show notes; a directory result shows what search returned. */
  localId?: number | null;
};

const EXIT_MS = 200;

/** The enlarged search result: cover, title and full show notes, with the header opening the page. */
export function SearchResultPreview({ target, highlight, loadPreview, returnFocus, onClose, text }: {
  target: SearchPreviewTarget;
  highlight: (value: string) => ReactNode;
  loadPreview?: SearchPreviewLoader;
  returnFocus: HTMLElement | null;
  onClose: () => void;
  text: (zh: string, en: string) => string;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const closeTimer = useRef<number | null>(null);
  const [closing, setClosing] = useState(false);
  const [description, setDescription] = useState(target.description);

  const requestClose = useCallback(() => {
    if (closeTimer.current !== null) return;
    setClosing(true);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    closeTimer.current = window.setTimeout(onClose, reduced ? 0 : EXIT_MS);
  }, [onClose]);
  const backdropDismiss = useBackdropDismiss(requestClose, !closing);

  useEffect(() => {
    const element = dialog.current;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    element?.showModal();
    element?.querySelector<HTMLButtonElement>("[data-close]")?.focus();
    return () => {
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
      element?.close();
      document.body.style.overflow = overflow;
      // Following the header link unmounts the page, and with it the zoom button.
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    };
  }, [returnFocus]);

  useEffect(() => {
    if (!loadPreview || target.localId == null) return;
    const controller = new AbortController();
    loadPreview(target.kind, target.localId, controller.signal)
      .then(preview => { if (preview.description) setDescription(preview.description); })
      // Best effort: on failure the dialog keeps the excerpt the search already returned.
      .catch(() => undefined);
    return () => controller.abort();
  }, [loadPreview, target.kind, target.localId]);

  return createPortal(<dialog
    ref={dialog}
    className={styles.dialog}
    data-state={closing ? "closed" : "open"}
    aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); requestClose(); }}
    {...backdropDismiss}
  >
    <header className={styles.header}>
      {target.imageUrl ? <img className={styles.cover} src={target.imageUrl} alt="" /> : <span className={styles.cover} aria-hidden="true" />}
      <div className={styles.titles}>
        <Link id={titleId} className={`${styles.title}${target.kind === "podcast" ? ` ${styles.podcastTitle}` : ""}`} href={target.href}>{highlight(target.title)}</Link>
        {target.kind === "episode" && target.subtitle ? <span className={styles.subtitle}><AppIcon name="podcast" size={16} /><span>{target.subtitle}</span></span> : null}
      </div>
      <AppIcon className={styles.openArrow} name="chevron-right" size={20} />
    </header>
    {description ? <div className={styles.notes}>{highlight(description)}</div> : null}
    <button type="button" data-close className={styles.close} aria-label={text("关闭", "Close")} onClick={requestClose}><AppIcon name="x" size={16} /></button>
  </dialog>, document.body);
}
