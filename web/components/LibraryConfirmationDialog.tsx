"use client";

import { useEffect, useId, useRef, useState, type RefObject, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLanguage } from "./LanguageProvider";
import styles from "./library-confirmation-dialog.module.css";

type Props = {
  title: string; description: string; confirmLabel: string; pendingLabel: string;
  children?: ReactNode; confirmDisabled?: boolean;
  destructive?: boolean; onClose: () => void;
  appearance?: "default" | "download" | "account";
  returnFocusRef?: RefObject<HTMLElement | null>;
  onConfirm: (signal: AbortSignal) => Promise<void>;
};

/** Confirm a library mutation; cancellation never submits the action. */
export function LibraryConfirmationDialog({ title, description, confirmLabel, pendingLabel, destructive, onClose, onConfirm, returnFocusRef, children, confirmDisabled = false, appearance = "default" }: Props) {
  const { text } = useLanguage();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current;
    const previous = returnFocusRef?.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    element?.showModal();
    element?.querySelector<HTMLButtonElement>("[data-cancel]")?.focus();
    return () => { request.current?.abort(); element?.close(); document.body.style.overflow = overflow; if (previous?.isConnected) previous.focus(); };
  }, [returnFocusRef]);
  async function submit() {
    if (request.current || confirmDisabled) return;
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setError("");
    try { await onConfirm(controller.signal); if (!controller.signal.aborted) onClose(); }
    catch (reason) { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { if (!controller.signal.aborted) setBusy(false); if (request.current === controller) request.current = null; }
  }
  return createPortal(<dialog ref={dialog} role="alertdialog" className={`${styles.dialog} ${appearance === "download" ? styles.download : appearance === "account" ? styles.accountConfirmation : ""}`} aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`} onCancel={event => { event.preventDefault(); if (!request.current) onClose(); }} onKeyDown={event => {
    if (event.key !== "Tab" || event.defaultPrevented) return;
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])')).filter(element => element.tabIndex >= 0 && element.getClientRects().length > 0);
    const first = controls[0]; const last = controls.at(-1);
    if (!first) { event.preventDefault(); event.currentTarget.focus(); }
    else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }}>
    <header><h2 id={`${id}-title`}>{title}</h2></header>
    <p id={`${id}-description`}>{description}</p>
    {children}
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
    <div className={styles.actions}><button type="button" className={destructive ? styles.delete : styles.confirm} disabled={busy || confirmDisabled} onClick={() => void submit()}>{busy ? pendingLabel : confirmLabel}</button><button type="button" data-cancel disabled={busy} onClick={onClose}>{text("取消", "Cancel")}</button></div>
  </dialog>, document.body);
}
