"use client";
import { useBackdropDismiss } from "../../../components/use-backdrop-dismiss";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { AppIcon } from "../../../components/AppIcon";
import { useLanguage } from "../../../components/LanguageProvider";

export function SettingsInfoDialog({ title, description, onClose, onConfirm, confirmLabel, busy = false, children, returnFocusRef, initialFocusRef }: { title: string; description: string; onClose: () => void; onConfirm?: () => void; confirmLabel?: string; busy?: boolean; children?: ReactNode; returnFocusRef?: RefObject<HTMLElement | null>; initialFocusRef?: RefObject<HTMLElement | null> }) {
  const { text } = useLanguage();
  const backdropDismiss = useBackdropDismiss(() => close());
  const dialog = useRef<HTMLDialogElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    const trigger = returnFocusRef?.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const element = dialog.current;
    const scroller = document.querySelector<HTMLElement>(".settings-section-scroll");
    const previousOverflow = scroller?.style.overflowY || "";
    if (scroller) scroller.style.overflowY = "hidden";
    element?.showModal();
    initialFocusRef?.current?.focus({ preventScroll: true });
    return () => {
      if (timer.current) clearTimeout(timer.current);
      element?.close();
      if (scroller) scroller.style.overflowY = previousOverflow;
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [returnFocusRef, initialFocusRef]);
  function close() {
    if (busy) return;
    if (timer.current) return;
    setClosing(true);
    timer.current = setTimeout(onClose, 200);
  }
  return <dialog ref={dialog} className="settings-info-dialog" data-state={closing ? "closed" : "open"} aria-labelledby="settings-info-title" onCancel={(event) => {
    // Portal confirmation dialogs remain React descendants; their cancel event
    // must not dismiss this underlying dialog, especially during a mutation.
    if (event.target !== event.currentTarget) return;
    event.preventDefault(); close();
  }} {...backdropDismiss}>
    <h2 id="settings-info-title">{title}</h2>
    {title.startsWith("Readwise") ? <label className="settings-account-field"><span>Access Token · DEMO</span><input type="password" disabled placeholder={text("本地演示不接收凭据", "Credentials are disabled in this local demo")} /></label> : null}
    <p>{description}</p>
    {children}
    {onConfirm ? <div className="developer-secondary-actions"><button type="button" disabled={busy} onClick={close}>{text("取消", "Cancel")}</button><button type="button" disabled={busy} className="danger-button" onClick={onConfirm}>{confirmLabel}</button></div> : null}
    {title.startsWith("Readwise") ? <button type="button" className="settings-secondary-button" disabled>{text("保存（演示）", "Save (demo)")}</button> : null}
    <button type="button" className="settings-info-close" aria-label={text("关闭", "Close")} onClick={close}><AppIcon name="x" size={16} /></button>
  </dialog>;
}
