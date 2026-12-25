"use client";

import { useBackdropDismiss } from "../../../components/use-backdrop-dismiss";

import { useEffect, useRef } from "react";
import { useLanguage } from "../../../components/LanguageProvider";

type PaidASRVerificationDialogProps = {
  busy: boolean;
  open: boolean;
  profileName: string;
  onCancel: () => void;
  onConfirm: () => void;
};

function focusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
  ));
}

export function PaidASRVerificationDialog({
  busy,
  open,
  profileName,
  onCancel,
  onConfirm,
}: PaidASRVerificationDialogProps) {
  const { text } = useLanguage();
  const backdropDismiss = useBackdropDismiss(onCancel, !busy);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!open) return;
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const frame = window.requestAnimationFrame(() => dialogRef.current?.focus());
    return () => {
      window.cancelAnimationFrame(frame);
      document.body.style.overflow = previousOverflow;
      if (returnFocus?.isConnected) returnFocus.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || busy) return;
      event.preventDefault();
      onCancel();
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [busy, onCancel, open]);

  if (!open) return null;

  return (
    <div
      className="asr-paid-dialog-backdrop"
      {...backdropDismiss}
    >
      <dialog
        open
        ref={dialogRef}
        className="asr-paid-dialog"
        aria-modal="true"
        aria-labelledby="asr-paid-dialog-title"
        aria-describedby="asr-paid-dialog-description"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key !== "Tab") return;
          const focusable = focusableElements(event.currentTarget);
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
        }}
      >
        <span className="eyebrow">{text("显式付费操作", "Explicit paid action")}</span>
        <h2 id="asr-paid-dialog-title">{text("确认一次真实 ASR 验证", "Confirm one real ASR verification")}</h2>
        <p id="asr-paid-dialog-description">
          {text(
            `将向 ${profileName} 上传一段短小的虚构测试语音。这可能产生少量费用。`,
            `A short synthetic test recording will be uploaded to ${profileName}. This may incur a small charge.`,
          )}
        </p>
        <ul>
          <li>{text("不会上传任何节目音频或逐字稿。", "No episode audio or transcript will be uploaded.")}</li>
          <li>{text("只发送一次；不会自动重试或切换 Key。", "Exactly one request; no automatic retry or key failover.")}</li>
          <li>{text("取消、按 Escape 或点击遮罩不会发起请求。", "Cancel, Escape, and backdrop dismissal perform no request.")}</li>
        </ul>
        <div className="asr-paid-dialog-actions">
          <button type="button" onClick={onCancel} disabled={busy}>{text("取消", "Cancel")}</button>
          <button type="button" className="primary-button" onClick={onConfirm} disabled={busy}>
            {busy ? text("正在验证…", "Verifying…") : text("确认付费验证", "Confirm paid verification")}
          </button>
        </div>
      </dialog>
    </div>
  );
}
