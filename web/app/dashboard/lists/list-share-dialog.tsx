"use client";

import { useBackdropDismiss } from "../../../components/use-backdrop-dismiss";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AppIcon } from "../../../components/AppIcon";
import { useLanguage } from "../../../components/LanguageProvider";
import { useListShare } from "./use-list-share";
import styles from "./list-share-dialog.module.css";

export function ListShareDialog({ listId, onClose }: { listId: number; onClose: () => void }) {
  const { text } = useLanguage();
  const { share, busy, error, toggle, retry } = useListShare(listId);
  const backdropDismiss = useBackdropDismiss(onClose, true);
  const dialog = useRef<HTMLDialogElement>(null);
  const [origin] = useState(() => typeof window === "undefined" ? "" : window.location.origin);
  const [notice, setNotice] = useState("");
  const ready = share !== null;
  useEffect(() => { if (ready) dialog.current?.querySelector<HTMLButtonElement>('[role="switch"]')?.focus(); }, [ready]);
  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden"; element?.showModal();
    return () => { element?.close(); document.body.style.overflow = overflow; if (previous?.isConnected) previous.focus(); };
  }, []);
  const link = share?.path ? `${origin}${share.path}` : "";
  async function copy() { try { await navigator.clipboard.writeText(`${location.origin}${share?.path}`); setNotice(text("链接已复制", "Link copied")); } catch { setNotice(text("复制失败，请手动复制链接", "Could not copy. Select the link to copy it.")); } }
  return createPortal(<dialog ref={dialog} className={styles.dialog} aria-labelledby="list-share-title" aria-describedby="list-share-description" onCancel={event => { event.preventDefault(); onClose(); }} {...backdropDismiss}>
    <button className={styles.close} aria-label={text("关闭", "Close")} onClick={onClose}><AppIcon name="x" size={16} /></button>
    <h2 id="list-share-title">{text("分享", "Share")}</h2><p id="list-share-description">{text("通过当前服务分享列表。", "Share this list through this server.")}</p>
    <label className={styles.label} htmlFor="list-share-toggle">{text("分享", "Share")}</label>
    <div className={styles.toggleRow}><button id="list-share-toggle" role="switch" aria-checked={!!share?.enabled} disabled={!share || busy} onClick={() => { setNotice(""); void toggle(); }} className={styles.toggle}><span /></button><span>{share?.enabled ? text("已启用", "Enabled") : text("未启用", "Disabled")}</span></div>
    <label className={`${styles.label} ${styles.linkLabel}`} htmlFor="list-share-link">{text("链接", "Link")}</label>
    <div className={styles.linkRow}><input id="list-share-link" readOnly disabled={!share?.enabled} value={link || text("不可用", "Not available")} onFocus={event => event.target.select()} /><button aria-label={text("复制链接", "Copy link")} disabled={!share?.enabled} onClick={() => void copy()}><AppIcon name="copy" size={16} /></button><button aria-label={text("打开链接", "Open link")} disabled={!share?.enabled} onClick={() => { if (share?.path) window.open(share.path, "_blank", "noopener,noreferrer"); }}><AppIcon name="external-link" size={16} /></button></div>
    {error || notice ? <p role="status" className={styles.notice}>{error || notice}{error && !share ? <button className={styles.retry} onClick={retry}>{text("重试", "Retry")}</button> : null}</p> : null}
  </dialog>, document.body);
}
