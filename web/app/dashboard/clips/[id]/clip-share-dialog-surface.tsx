"use client";

import { useBackdropDismiss } from "../../../../components/use-backdrop-dismiss";
import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useLanguage } from "../../../../components/LanguageProvider";
import { AppIcon } from "../../../../components/AppIcon";
import { ClipShareCard, type ShareClip } from "./clip-share-card";
import styles from "./clip-share.module.css";

export type ClipShareLink = { share: { enabled: boolean; path: string | null } | null; busy: boolean; error: string; toggle: () => Promise<void>; retry: () => void };
export type ClipShareImage = { busy: boolean; error: string; exportImage: (copy: boolean) => Promise<void> };

/** Share dialog shared by Web and iOS; public links and image delivery are platform ports. */
export function ClipShareDialogSurface({ clip, onClose, useShareLink, useShareImage }: {
  clip: ShareClip & { id: string }; onClose: () => void;
  useShareLink: (id: string) => ClipShareLink; useShareImage: (card: RefObject<HTMLDivElement | null>) => ClipShareImage;
}) {
  const { text } = useLanguage();
  const [tab, setTab] = useState<"image" | "link">("image");
  const [notice, setNotice] = useState("");
  const [closing, setClosing] = useState(false);
  const backdropDismiss = useBackdropDismiss(() => dismiss(), true);
  const closeCallback = useRef(onClose);
  useEffect(() => { closeCallback.current = onClose; }, [onClose]);
  function dismiss() {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) closeCallback.current();
    else setClosing(true);
  }
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => closeCallback.current(), 220);
    return () => window.clearTimeout(timer);
  }, [closing]);
  const dialog = useRef<HTMLDialogElement>(null), card = useRef<HTMLDivElement>(null);
  const state = useShareLink(clip.id);
  const image = useShareImage(card);
  useEffect(() => {
    const element = dialog.current, previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow; document.body.style.overflow = "hidden";
    element?.showModal(); element?.querySelector<HTMLButtonElement>('[role="tab"]')?.focus();
    return () => { element?.close(); document.body.style.overflow = overflow; if (previous?.isConnected) previous.focus(); };
  }, []);
  const link = state.share?.path ? `${location.origin}${state.share.path}` : "";
  async function shareLink(native: boolean) {
    if (!link) return;
    try { if (native && navigator.share) await navigator.share({ title: clip.title, url: link }); else { await navigator.clipboard.writeText(link); setNotice(text("链接已复制", "Link copied")); } }
    catch (reason) { if (!(reason instanceof DOMException && reason.name === "AbortError")) setNotice(text("分享失败，请重试", "Could not share. Try again.")); }
  }
  return createPortal(<dialog ref={dialog} className={styles.dialog} data-state={closing ? "closed" : "open"} onAnimationEnd={event => { if (event.target === event.currentTarget && closing) closeCallback.current(); }} {...backdropDismiss} aria-labelledby="clip-share-title" aria-describedby="clip-share-description" onCancel={event => { event.preventDefault(); dismiss(); }}>
    <button className={styles.close} aria-label={text("关闭", "Close")} onClick={dismiss}><AppIcon name="x" size={16} /></button>
    <h2 id="clip-share-title">{text("分享片段", "Share Clip")}</h2><p id="clip-share-description" className={styles.description}>{text("将此片段分享为图片或公开链接。", "Share this clip as an image or a public link.")}</p>
    <div role="tablist" className={styles.tabs}>{(["image", "link"] as const).map(value => <button key={value} id={`share-${value}`} aria-controls={`share-panel-${value}`} role="tab" aria-selected={tab === value} tabIndex={tab === value ? 0 : -1} onClick={() => setTab(value)} onKeyDown={event => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) { event.preventDefault(); const next = event.key === "Home" ? "image" : event.key === "End" ? "link" : value === "image" ? "link" : "image"; setTab(next); dialog.current?.querySelector<HTMLButtonElement>(`#share-${next}`)?.focus(); } }}>{value === "image" ? text("分享图片", "Share Image") : text("分享链接", "Share Link")}</button>)}</div>
    {tab === "image" ? <div role="tabpanel" id="share-panel-image" aria-labelledby="share-image">
      <div className={styles.preview}><div ref={card}><ClipShareCard clip={clip} /></div></div>
      <div className={styles.buttons}><button disabled={image.busy} onClick={() => void image.exportImage(true)}><AppIcon name="copy" size={16} />{text("复制图片", "Copy Image")}</button><button disabled={image.busy} onClick={() => void image.exportImage(false)}><AppIcon name="download" size={16} />{text("下载图片", "Download Image")}</button></div>
    </div> : <div role="tabpanel" id="share-panel-link" aria-labelledby="share-link">
      <div className={styles.access}><div><strong>{text("公开访问", "Public Access")}</strong><p>{text("允许持有链接的人查看此片段。", "Allow anyone with the link to view this clip.")}</p></div><button role="switch" aria-label={text("公开访问", "Public Access")} aria-checked={!!state.share?.enabled} disabled={!state.share || state.busy} onClick={() => void state.toggle()} className={styles.toggle}><span /></button></div>
      <label className={styles.linkLabel} htmlFor="clip-public-link">{text("公开链接", "Public Link")}</label><input id="clip-public-link" className={styles.link} value={link || text("不可用", "Not available")} disabled={!state.share?.enabled} readOnly onFocus={event => event.target.select()} />
      <div className={styles.buttons}><button disabled={!state.share?.enabled} onClick={() => void shareLink(true)}><AppIcon name="share" size={16} />{text("分享至…", "Share via...")}</button><button disabled={!state.share?.enabled} onClick={() => void shareLink(false)}><AppIcon name="copy" size={16} />{text("复制链接", "Copy Link")}</button></div>
    </div>}
    {state.error || image.error || notice ? <p role="status" className={styles.notice}>{state.error || image.error || notice}{state.error && !state.share ? <button className={styles.retry} onClick={state.retry}>{text("重试", "Retry")}</button> : null}</p> : null}
  </dialog>, document.body);
}
