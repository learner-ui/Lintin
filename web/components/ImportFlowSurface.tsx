"use client";

import { useBackdropDismiss } from "./use-backdrop-dismiss";

import { useEffect, useRef, useState, type KeyboardEvent, type ComponentType } from "react";
import { createPortal } from "react-dom";
import { AppIcon } from "./AppIcon";
import { ContentSourceMark } from "./ContentSourceMark";
import { useLanguage } from "./LanguageProvider";
import type { ImportFlowController, ImportVisibility } from "./import-flow-state";
import type { ShellLinkProps } from "./ShellPlatform";
import "./import-flow.css";

function importSourceLabel(url: string) {
  const host = new URL(url).hostname.toLowerCase();
  if (host === "xiaoyuzhoufm.com" || host.endsWith(".xiaoyuzhoufm.com")) return "Xiaoyuzhou 🪐";
  if (host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtu.be") return "YouTube";
  if (host === "podcasts.apple.com") return "Apple Podcasts";
  return "Podcast";
}

export function ImportFlowSurface({ url, controller, Link, onClose, onError, publicLabel, resultHref, resultLabel }: {
  url: string; controller: ImportFlowController; Link: ComponentType<ShellLinkProps>;
  onClose: () => void; onError: (message: string) => void;
  publicLabel?: string; resultHref?: string; resultLabel?: string;
}) {
  const { text } = useLanguage();
  const { step, setStep, job, error, launch, retry } = controller;
  const [visibility, setVisibility] = useState<ImportVisibility>("public");
  const [closing, setClosing] = useState(false);
  const [confirmClosing, setConfirmClosing] = useState(false);
  const backdropDismiss = useBackdropDismiss(() => close(), true);
  const rootRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const confirmRef = useRef<HTMLDialogElement>(null);
  const exitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const returnFromConfirm = useRef(false);
  const isConfirm = step === "confirm";
  const terminalFailure = step === "failed" && (!job || ["FAILED", "STALE"].includes(job.status));

  useEffect(() => {
    if (terminalFailure) {
      onError(`${text("导入失败", "Import failed")}: ${error}`);
    }
  }, [terminalFailure, error, onError, text]);

  // Capture the opener before the next effect moves focus inside the portal.
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const siblings = Array.from(document.body.children).filter((e): e is HTMLElement => e instanceof HTMLElement && !e.contains(rootRef.current));
    const inert = siblings.map(e => e.inert);
    siblings.forEach(e => { e.inert = true; });
    document.body.style.overflow = "hidden";
    return () => {
      if (exitTimer.current) clearTimeout(exitTimer.current);
      siblings.forEach((e, i) => { e.inert = inert[i]; });
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);

  useEffect(() => {
    const target = isConfirm ? confirmRef.current : dialogRef.current;
    const selector = returnFromConfirm.current ? ".import-flow-primary" : "button";
    (target?.querySelector<HTMLElement>(selector) || target)?.focus();
    returnFromConfirm.current = false;
  }, [step, isConfirm]);

  function close() {
    if (step === "progress") return;
    if (closing || confirmClosing) return;
    const delay = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 150;
    if (isConfirm) {
      setConfirmClosing(true);
      exitTimer.current = setTimeout(() => {
        returnFromConfirm.current = true;
        setStep("visibility");
        setConfirmClosing(false);
      }, delay);
    } else {
      setClosing(true);
      exitTimer.current = setTimeout(onClose, delay);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key !== "Tab") return;
    const target = isConfirm ? confirmRef.current : dialogRef.current;
    const focusable = Array.from(target?.querySelectorAll<HTMLElement>("a[href], button:not(:disabled), [tabindex]:not([tabindex='-1'])") || []).filter(e => e.getClientRects().length > 0);
    const first = focusable[0];
    const last = focusable.at(-1);
    if (!first) { event.preventDefault(); target?.focus(); }
    else if (event.shiftKey && (document.activeElement === first || document.activeElement === target)) {
      event.preventDefault(); last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault(); first.focus();
    }
  }

  const sourceLabel = importSourceLabel(url);
  const isYouTube = sourceLabel === "YouTube";
  const viewHref = resultHref ?? (job?.result_episode_id ? `/dashboard/episodes/${job.result_episode_id}`
    : job?.result_podcast_id ? `/dashboard/podcasts/${job.result_podcast_id}` : "/dashboard/episodes?view=imports");
  const confirmText = visibility === "public"
    ? text("如果这个播客公开可用，建议保持公开。公开导入会加入此设备的公共目录，方便在发现和检索中使用。", "If this podcast is publicly available, we recommend keeping it public. It will join this device’s public catalog for discovery and search.")
    : text("私有导入的内容仅保存在你的本地资料库，不会加入公共发现目录。", "Private imports stay in your local library and are excluded from the public discovery catalog.");

  return createPortal(<div ref={rootRef} className={`import-flow-root${closing ? " is-closing" : ""}`}>
    <div className="import-flow-backdrop" role="presentation" {...backdropDismiss}>
      <dialog open ref={dialogRef} className={`import-flow-dialog is-${isConfirm ? "visibility" : step}`}
        aria-modal={!isConfirm} aria-hidden={isConfirm || undefined} inert={isConfirm}
        aria-labelledby="import-flow-title" aria-busy={step === "progress"} tabIndex={-1} onKeyDown={handleKeyDown}>
        {step === "visibility" || isConfirm ? <>
          <header><h2 id="import-flow-title">{text(`导入 ${sourceLabel}`, `Import ${sourceLabel}`)}{isYouTube ? <ContentSourceMark provider="youtube" /> : null}</h2>
            <p className="import-flow-url">{url}</p></header>
          <div className="import-visibility-options" role="radiogroup" tabIndex={-1} aria-label={text("可见范围", "Visibility")} onKeyDown={e => {
            if (["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(e.key)) {
              e.preventDefault(); const next = visibility === "public" ? "private" : "public";
              setVisibility(next); e.currentTarget.querySelectorAll<HTMLButtonElement>("button")[next === "public" ? 0 : 1]?.focus();
            }
          }}>
            <button type="button" role="radio" aria-checked={visibility === "public"} className={visibility === "public" ? "is-selected" : ""} onClick={() => setVisibility("public")}><AppIcon name="lock-open" size={16} /><span>{publicLabel ?? text("公开：所有人可见", "Public: Visible to everyone")}</span></button>
            <button type="button" role="radio" aria-checked={visibility === "private"} className={visibility === "private" ? "is-selected" : ""} onClick={() => setVisibility("private")}><AppIcon name="lock-keyhole" size={16} /><span>{text("私有：只有你可以访问", "Private: Only you can access")}</span></button>
          </div>
          <div className="import-visibility-note"><p><AppIcon name="info" size={16} />{text("如果播客本身公开，请保持公开。", "Keep it public if the podcast is public.")}</p></div>
          <footer className="is-stacked"><button type="button" className="import-flow-primary" onClick={() => setStep("confirm")}>{text("导入", "Import")}</button><button type="button" className="import-flow-cancel" onClick={close}>{text("取消", "Cancel")}</button></footer>
        </> : null}
        {step === "progress" || terminalFailure ? <div className="import-flow-center" role="status">
          <span className="import-flow-loader"><AppIcon name="loader" size={28} /></span>
          <h2 id="import-flow-title">{text("正在导入…", "Importing...")}</h2>
          <p className="import-flow-url-state is-progress">{url}</p>
        </div> : null}
        {step === "success" ? <div className="import-flow-center is-success" role="status">
          <span className="import-flow-success-icon"><AppIcon name="complete" size={28} /></span>
          <h2 id="import-flow-title">{text("导入成功", "Import Successful")}</h2>
          <p className="import-flow-url-state is-success">{url}</p>
          <p className="import-flow-success-note">{text("可在资料库的节目 > 导入中找到。", "Find it in your Library under Episodes > Imports.")}</p>
          <div className="import-flow-success-actions"><Link className="import-flow-primary" href={viewHref} onClick={onClose}>{resultLabel ?? (job?.result_episode_id ? text("查看节目", "View Episode") : text("查看播客", "View Podcast"))}</Link>
            <Link className="import-flow-library" href="/dashboard/episodes" onClick={onClose}>{text("前往资料库", "Go to Library")}</Link><button type="button" onClick={close}>{text("关闭", "Close")}</button></div>
        </div> : null}
        {step === "failed" && !terminalFailure ? <div className="import-flow-center is-failed" role="alert">
          <span className="import-flow-failed-icon"><AppIcon name="info" size={28} /></span><h2 id="import-flow-title">{text("导入失败", "Import Failed")}</h2><p>{error}</p>
          <div className="import-flow-success-actions"><button type="button" className="import-flow-primary" onClick={retry}>{text("重试", "Try Again")}</button><button type="button" onClick={close}>{text("关闭", "Close")}</button></div>
        </div> : null}
      </dialog>
    </div>
    {isConfirm ? <div className={`import-flow-backdrop import-flow-confirm-backdrop${confirmClosing ? " is-closing" : ""}`} role="presentation">
      <dialog open ref={confirmRef} className="import-flow-dialog is-confirm" role="alertdialog" aria-modal="true" aria-labelledby="import-confirm-title" aria-describedby="import-confirm-description" tabIndex={-1} onKeyDown={handleKeyDown}>
        <header><h2 id="import-confirm-title">{text("确认可见范围", "Confirm Visibility")}</h2></header>
        <div className="import-confirm-description" id="import-confirm-description"><p>{confirmText}</p>
          {visibility === "private" ? <p className="import-private-note">{text("以私有方式导入，即表示你确认由自己负责确保内容使用符合适用的版权法律。", "By importing privately, you acknowledge that you are solely responsible for ensuring your use of this content complies with applicable copyright laws.")}</p> : null}
        </div>
        <footer className="is-stacked"><button type="button" className="import-flow-primary" disabled={confirmClosing} onClick={() => void launch(visibility)}>{visibility === "public" ? text("公开导入", "Import as Public") : text("私有导入", "Import as Private")}</button><button type="button" className="import-flow-cancel" onClick={close}>{text("取消", "Cancel")}</button></footer>
      </dialog>
    </div> : null}
  </div>, document.body);
}
