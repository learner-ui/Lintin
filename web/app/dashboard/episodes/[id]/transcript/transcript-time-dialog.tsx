"use client";

import { useBackdropDismiss } from "../../../../../components/use-backdrop-dismiss";

import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { AppIcon } from "../../../../../components/AppIcon";
import { useLanguage } from "../../../../../components/LanguageProvider";
import { timeLabel } from "../../../../../../packages/podcast-domain/src/time-label";
import styles from "./transcript-time-dialog.module.css";

export function TranscriptTimeDialog({ mode, value, maximum = 600, onClose, onApply, returnFocusRef }: {
  mode: "jump" | "offset"; value: number; maximum?: number;
  onClose: () => void; onApply: (seconds: number) => void;
  returnFocusRef: RefObject<HTMLElement | null>;
}) {
  const { text } = useLanguage();
  const id = useId();
  const backdropDismiss = useBackdropDismiss(onClose, true);
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(String(value));
  const offset = mode === "offset";
  const number = Number(draft);
  const valid = draft.trim() !== "" && Number.isFinite(number) && number >= (offset ? -600 : 0) && number <= maximum;
  useEffect(() => {
    const element = dialog.current;
    const target = returnFocusRef.current;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    element?.showModal();
    // Keep the software keyboard closed until the user chooses numeric entry.
    element?.querySelector<HTMLButtonElement>("[data-close]")?.focus({ preventScroll: true });
    return () => { element?.close(); document.body.style.overflow = overflow; target?.focus({ preventScroll: true }); };
  }, [returnFocusRef]);
  return createPortal(<dialog ref={dialog} className={styles.dialog} aria-labelledby={`${id}-title`} aria-describedby={`${id}-description`}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => {
      if (event.key !== "Tab") return;
      const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)"));
      const index = controls.indexOf(document.activeElement as HTMLElement);
      event.preventDefault();
      controls[(index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
    }}
    {...backdropDismiss}>
    <form onSubmit={event => { event.preventDefault(); if (valid) onApply(number); }}>
      <header><h2 id={`${id}-title`}>{offset ? text("调整时间偏移", "Adjust offset") : text("跳转到时间", "Jump to time")}</h2>
        <button data-close type="button" aria-label={text("关闭", "Close")} onClick={onClose}><AppIcon name="x" size={16} /></button></header>
      <p id={`${id}-description`}>{offset ? text("正数让逐字稿晚出现，负数让逐字稿提前。", "Positive values delay the transcript; negative values bring it forward.") : text("快速定位到本集的具体时间", "Quick locate to a specific time")}</p>
      <label className={styles.field}>{text("秒", "Seconds")}<input type="number" inputMode={offset ? "text" : "decimal"} min={offset ? -600 : 0} max={maximum} step="any" value={draft} onChange={event => setDraft(event.target.value)} /></label>
      {!offset && <div className={styles.range}><div><span>{timeLabel(valid ? number : 0)}</span><span>{timeLabel(maximum)}</span></div><input aria-label={text("目标时间", "Target time")} type="range" min={0} max={maximum} step={1} value={valid ? number : 0} onChange={event => setDraft(event.target.value)} /></div>}
      {offset && <button className={styles.reset} type="button" onClick={() => setDraft("0")}>{text("恢复为 0 秒", "Reset to 0 seconds")}</button>}
      <footer><button type="submit" disabled={!valid}>{offset ? text("应用", "Apply") : text("定位", "Locate")}</button><button type="button" onClick={onClose}>{text("取消", "Cancel")}</button></footer>
    </form>
  </dialog>, document.body);
}
