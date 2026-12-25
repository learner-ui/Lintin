"use client";

import { useEffect, useRef } from "react";
import { useBackdropDismiss } from "../../../../components/use-backdrop-dismiss";
import { AppIcon } from "../../../../components/AppIcon";
import type { EpisodeTranslationDisplayMode, EpisodeTranslationRun } from "./episode-types";
import { EpisodeTranslationOptions } from "./episode-translation-options";
import styles from "./episode-translation-options.module.css";

export type EpisodeTranslateDialogProps = {
  state: "open" | "closed";
  episodeTitle: string;
  translations: EpisodeTranslationRun[];
  sourceLanguageLabel: { zh: string; en: string };
  activeLanguageCode: string | null;
  displayMode: EpisodeTranslationDisplayMode;
  savedOnly?: boolean;
  text: (zh: string, en: string) => string;
  onClose: () => void;
  onTranslate: (languageCode: string) => void;
  onUse: (languageCode: string) => void;
  onToggleHidden: () => void;
  onToggleTranslationOnly: () => void;
  onRequestSignIn?: () => void;
};

export function EpisodeTranslateDialog({ state, episodeTitle, ...options }: EpisodeTranslateDialogProps) {
  const { text, onClose } = options;
  const open = state === "open";
  const backdropDismiss = useBackdropDismiss(onClose, open);
  const dialogRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const frame = requestAnimationFrame(() => dialogRef.current?.focus({ preventScroll: true }));
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") { event.stopPropagation(); onClose(); return; }
      if (event.key !== "Tab") return;
      const items = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])') || []).filter(item => item.getClientRects().length > 0);
      const first = items[0], last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    window.addEventListener("keydown", keydown);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("keydown", keydown); document.body.style.overflow = overflow; };
  }, [onClose, open]);
  return <div className="episode-translate-backdrop" data-state={state} role="presentation" {...backdropDismiss}>
    <section ref={dialogRef} className={`episode-translate-dialog ${styles.translationDialog}`} data-state={state} role="dialog" tabIndex={-1} aria-hidden={!open} inert={!open} aria-modal="true" aria-labelledby="episode-translate-title" aria-describedby="episode-translate-description">
      <header><h2 id="episode-translate-title"><AppIcon name="languages" size={20} />{text("翻译", "Translation")}</h2><p id="episode-translate-description">{episodeTitle}</p></header>
      <EpisodeTranslationOptions {...options} />
    </section>
  </div>;
}
