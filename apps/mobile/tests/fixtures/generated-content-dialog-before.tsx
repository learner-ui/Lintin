"use client";

import { useEffect, useRef, useState } from "react";
import { AppIcon } from "../../../../web/components/AppIcon";
import { useLanguage } from "../../../../web/components/LanguageProvider";

export function SettingsInfoDialog({ title, description, onClose, onConfirm, confirmLabel, busy = false }: { title: string; description: string; onClose: () => void; onConfirm?: () => void; confirmLabel?: string; busy?: boolean }) {
  const { text } = useLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const element = dialog.current;
    const scroller = document.querySelector<HTMLElement>(".settings-section-scroll");
    const previousOverflow = scroller?.style.overflowY || "";
    if (scroller) scroller.style.overflowY = "hidden";
    element?.showModal();
    return () => {
      if (timer.current) clearTimeout(timer.current);
      element?.close();
      if (scroller) scroller.style.overflowY = previousOverflow;
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  function close() {
    if (busy) return;
    if (timer.current) return;
    setClosing(true);
    timer.current = setTimeout(onClose, 200);
  }
  return <dialog ref={dialog} className="settings-info-dialog" data-state={closing ? "closed" : "open"} aria-labelledby="settings-info-title" onCancel={(event) => { event.preventDefault(); close(); }} onPointerDown={(event) => {
    if (event.target !== event.currentTarget) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
  }}>
    <h2 id="settings-info-title">{title}</h2>
    {title.startsWith("Readwise") ? <label className="settings-account-field"><span>Access Token · DEMO</span><input type="password" disabled placeholder={text("本地演示不接收凭据", "Credentials are disabled in this local demo")} /></label> : null}
    <p>{description}</p>
    {onConfirm ? <div className="developer-secondary-actions"><button type="button" disabled={busy} onClick={close}>{text("取消", "Cancel")}</button><button type="button" disabled={busy} className="danger-button" onClick={onConfirm}>{confirmLabel}</button></div> : null}
    {title.startsWith("Readwise") ? <button type="button" className="settings-secondary-button" disabled>{text("保存（演示）", "Save (demo)")}</button> : null}
    <button type="button" className="settings-info-close" aria-label={text("关闭", "Close")} onClick={close}><AppIcon name="x" size={16} /></button>
  </dialog>;
}
