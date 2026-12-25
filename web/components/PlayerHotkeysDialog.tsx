"use client";
import { useBackdropDismiss } from "./use-backdrop-dismiss";

import { Fragment, useEffect, useRef } from "react";
import { AppIcon } from "./AppIcon";
import { useLanguage } from "./LanguageProvider";

type PlayerHotkeysDialogProps = {
  onClose: () => void;
};

export function PlayerHotkeysDialog({ onClose }: PlayerHotkeysDialogProps) {
  const { text } = useLanguage();
  const backdropDismiss = useBackdropDismiss(onClose);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const hotkeys = [
    { keys: ["K"], label: text("播放 / 暂停", "Toggle play/pause") },
    { keys: ["J"], label: text("后退 10 秒", "Rewind 10 seconds") },
    { keys: ["L"], label: text("前进 10 秒", "Forward 10 seconds") },
    { keys: ["Shift", "C"], label: text("剪辑当前片段", "Create clip at current time") },
    { keys: ["Shift", ","], label: text("降低速度", "Decrease playback rate") },
    { keys: ["Shift", "."], label: text("提高速度", "Increase playback rate") },
    { keys: ["S"], label: text("切换音频同步", "Toggle sync with audio") },
    { keys: ["Shift", "/"], label: text("打开快捷键说明", "Show this help dialog") },
  ];

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleCancel = (event: Event) => {
      event.preventDefault();
      onClose();
    };
    const keepFocusInside = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const focusable = [...dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
      )];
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
    dialog.addEventListener("cancel", handleCancel);
    dialog.addEventListener("keydown", keepFocusInside);
    dialog.showModal();
    closeButtonRef.current?.focus();
    return () => {
      dialog.removeEventListener("cancel", handleCancel);
      dialog.removeEventListener("keydown", keepFocusInside);
      if (dialog.open) dialog.close();
    };
  }, [onClose]);

  return (
    <dialog
      ref={dialogRef}
      className="hotkeys-dialog"
      aria-labelledby="hotkeys-title"
      {...backdropDismiss}
    >
      <header className="hotkeys-heading">
        <h2 id="hotkeys-title">{text("键盘快捷键", "Keyboard shortcuts")}</h2>
        <button ref={closeButtonRef} type="button" onClick={onClose} aria-label={text("关闭键盘快捷键", "Close keyboard shortcuts")} title={text("关闭", "Close")}>
          <AppIcon name="x" size={19} />
        </button>
      </header>
      <div className="hotkey-groups">
        {hotkeys.map((item) => (
          <Fragment key={item.label}>
            <span className="hotkey-keys" aria-label={item.keys.join(" + ")}>
              {item.keys.map((key) => <kbd key={key}>{key}</kbd>)}
            </span>
            <p>{item.label}</p>
          </Fragment>
        ))}
      </div>
    </dialog>
  );
}
