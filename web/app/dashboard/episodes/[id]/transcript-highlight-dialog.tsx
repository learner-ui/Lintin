"use client";

import { useBackdropDismiss } from "../../../../components/use-backdrop-dismiss";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import backdrop from "../../../../components/library-modal-backdrop.module.css";
import "./transcript-highlight-dialog.css";
import { useClipShareImage } from "../../clips/[id]/use-clip-share-image";
import { AppIcon } from "../../../../components/AppIcon";
import { useLanguage } from "../../../../components/LanguageProvider";
import { timeLabel } from "../../../../../packages/podcast-domain/src/time-label";
import type { TranscriptSentence } from "./transcript-reader";

/** The card's own text; the page link is added only by the Web default (a device has no public URL). */
export type TranscriptHighlightCard = { fileName: string; podcastTitle?: string; episodeTitle: string; quote: string; time: string };

export type TranscriptHighlightActions = {
  copyLink: () => Promise<void>;
  download: (card: TranscriptHighlightCard, png: Blob) => Promise<void>;
  canCopyLink?: boolean;
};

type TranscriptHighlightDialogProps = {
  sentence: TranscriptSentence;
  episodeTitle: string;
  podcastTitle: string;
  podcastImageUrl?: string | null;
  onClose: () => void;
  onNotice: (message: string, kind?: "success" | "error") => void;
  actions?: TranscriptHighlightActions;
};

function highlightUrl(sentence: TranscriptSentence) {
  const url = new URL(window.location.href);
  url.searchParams.set("tab", "transcript");
  url.searchParams.set("locate", String(sentence.start_seconds));
  url.searchParams.delete("t");
  return url.toString();
}

export function TranscriptHighlightDialog({
  sentence,
  episodeTitle,
  podcastTitle,
  podcastImageUrl,
  onClose,
  onNotice,
  actions,
}: TranscriptHighlightDialogProps) {
  const { text } = useLanguage();
  const initialFocusRef = useRef<HTMLButtonElement>(null);
  const backdropDismiss = useBackdropDismiss(() => dismiss(), true);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeCallback = useRef(onClose);
  useEffect(() => { closeCallback.current = onClose; }, [onClose]);
  const [closing, setClosing] = useState(false);
  const [quote, setQuote] = useState(sentence.text);
  const [editing, setEditing] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const image = useClipShareImage(cardRef, actions ? png => actions.download({
    fileName: `highlight-${Math.floor(sentence.start_seconds)}.png`, podcastTitle, episodeTitle,
    quote, time: timeLabel(sentence.start_seconds),
  }, png) : undefined);

  function dismiss() {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) closeCallback.current();
    else setClosing(true);
  }

  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => closeCallback.current(), 220);
    return () => window.clearTimeout(timer);
  }, [closing]);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    const dialog = dialogRef.current;
    document.body.style.overflow = "hidden";
    dialog?.showModal();
    initialFocusRef.current?.focus({ preventScroll: true });
    return () => {
      dialog?.close();
      document.body.style.overflow = overflow;
      // Sharing dismisses the selection toolbar, so return to its source sentence.
      const source = document.getElementById(`transcript-sentence-${sentence.id}`);
      if (source) {
          const tabIndex = source.getAttribute("tabindex");
          source.setAttribute("tabindex", "-1");
          source.addEventListener("blur", () => {
            if (tabIndex === null) source.removeAttribute("tabindex");
            else source.setAttribute("tabindex", tabIndex);
          }, { once: true });
          source.focus({ preventScroll: true });
      } else if (previous?.isConnected && previous !== document.body) previous.focus({ preventScroll: true });
    };
  }, [sentence.id]);

  async function copyLink() {
    if (actions) {
      try { await actions.copyLink(); }
      catch (error) { onNotice(error instanceof Error ? error.message : text("分享未完成", "Sharing failed"), "error"); }
      return;
    }
    try {
      await navigator.clipboard.writeText(highlightUrl(sentence));
      onNotice(text("链接已复制", "Link copied"));
    } catch {
      onNotice(text("复制失败，请允许浏览器访问剪贴板。", "Copy failed. Allow clipboard access and try again."), "error");
    }
  }

  return createPortal(<dialog ref={dialogRef} className={`transcript-highlight-dialog ${backdrop.surface}`} data-state={closing ? "closed" : "open"} aria-labelledby="transcript-highlight-title"
    onCancel={event => { event.preventDefault(); dismiss(); }}
    onKeyDown={event => {
      if (event.key !== "Tab") return;
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), textarea:not(:disabled)"));
      const index = buttons.indexOf(document.activeElement as HTMLElement);
      event.preventDefault();
      buttons[(index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus();
    }}
    onAnimationEnd={event => { if (closing && event.target === event.currentTarget) closeCallback.current(); }}
    {...backdropDismiss}>
      <header className="transcript-highlight-header">
        <h2 id="transcript-highlight-title">{text("高亮", "Highlight")}</h2>
        <p>{actions?.canCopyLink === false ? text("保存卡片以便分享。", "Save the card to share.") : text("保存卡片以便分享，或复制带时间点的链接。", "Save the card to share, or copy its timestamped link.")}</p>
        <div className="transcript-highlight-edit-actions" aria-label={text("卡片操作", "Card actions")}>
          <button ref={initialFocusRef} disabled={image.busy} onClick={() => setEditing(value => !value)}><AppIcon name="pencil" size={15} />{editing ? text("完成", "Done") : text("编辑", "Edit")}</button>
          <button disabled={image.busy} onClick={() => { setQuote(sentence.text); setEditing(false); }}><AppIcon name="rotate-cw" size={15} />{text("刷新", "Refresh")}</button>
        </div>
      </header>
      {editing && <textarea className="transcript-highlight-editor" aria-label={text("卡片文字", "Card text")} value={quote} onChange={event => setQuote(event.target.value)} maxLength={2000} />}
      {image.error && <p role="alert">{image.error}</p>}
      <div ref={cardRef} className="transcript-highlight-card">
        <div className="transcript-highlight-episode">
          {podcastImageUrl ? <span className="transcript-highlight-cover has-image" aria-hidden="true" style={{ backgroundImage: `url(${JSON.stringify(podcastImageUrl).slice(1, -1)})` }} /> : <span className="transcript-highlight-cover" aria-hidden="true" />}
          <div><span><AppIcon name="podcast" size={14} />{podcastTitle}</span><strong>{episodeTitle}</strong></div>
        </div>
        <blockquote>{quote}</blockquote>
        <div className="transcript-highlight-time"><AppIcon name="mic" size={13} />{timeLabel(sentence.start_seconds)}</div>
        <div className="transcript-highlight-brand"><span aria-hidden="true">聆</span><div><strong>聆听</strong><small>Lintin local podcast lab</small></div></div>
      </div>
      <footer className="transcript-highlight-footer">
        <div><button disabled={image.busy || !quote.trim()} onClick={() => void image.exportImage(false)}><AppIcon name="download" size={16} />{image.busy ? text("生成中…", "Generating…") : text("下载", "Download")}</button><button disabled={actions?.canCopyLink === false} title={actions?.canCopyLink === false ? text("本机逐字稿没有公开链接", "Local transcripts have no public link") : undefined} onClick={() => void copyLink()}><AppIcon name="link" size={16} />{text("复制链接", "Copy link")}</button></div>
        <button className="transcript-highlight-readwise" onClick={() => onNotice(text("Readwise 为演示入口，尚未连接。", "Readwise is a demo destination and is not connected."))}><AppIcon name="highlighter" size={16} />Readwise</button>
      </footer>
      <button className="transcript-highlight-close" aria-label={text("关闭", "Close")} onClick={dismiss}><AppIcon name="x" size={16} /></button>
  </dialog>, document.body);
}
