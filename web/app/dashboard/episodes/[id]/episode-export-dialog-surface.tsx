"use client";

import { useBackdropDismiss } from "../../../../components/use-backdrop-dismiss";

import { useEffect, useRef, useState } from "react";
import { EpisodeExportIcon } from "./episode-export-icon";
import { AppIcon } from "../../../../components/AppIcon";
import accessStyles from "../../../../features/accounts/locked-action.module.css";
import styles from "./episode-export-access.module.css";
import "../../../episode-export.css";

/** Platform delivery: Web downloads the file / prints the page; iOS hands the file to the Share Sheet / prints natively.
 * A dismissed share rejects with AbortError. */
export type EpisodeExportPort = {
  exportFile: (episodeId: number, kind: "markdown" | "srt") => Promise<"downloaded" | "shared">;
  print: () => void;
};

type Props = {
  port: EpisodeExportPort;
  state: "open" | "closed";
  episodeId: number;
  episodeTitle: string;
  text: (zh: string, en: string) => string;
  onClose: () => void;
  printInWorkspace?: boolean;
  onRequestSignIn?: () => void;
};

type ExportOption = {
  id: "notion" | "reader" | "obsidian" | "logseq" | "markdown" | "pdf" | "xmind" | "srt";
  label: string;
  kind?: "markdown" | "srt";
  demo?: boolean;
};

const options: ExportOption[] = [
  { id: "notion", label: "Notion", demo: true },
  { id: "reader", label: "Reader", demo: true },
  { id: "obsidian", label: "Obsidian", kind: "markdown" },
  { id: "logseq", label: "Logseq", kind: "markdown" },
  { id: "markdown", label: "Markdown", kind: "markdown" },
  { id: "pdf", label: "PDF" },
  { id: "xmind", label: "Xmind", demo: true },
  { id: "srt", label: "SRT", kind: "srt" },
];

function trapDialogFocus(event: KeyboardEvent, dialog: HTMLElement | null) {
  if (event.key !== "Tab") return;
  const focusable = Array.from(dialog?.querySelectorAll<HTMLElement>(
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  ) || []).filter((element) => element.getClientRects().length > 0);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable.at(-1) || first;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

/** Episode export shared by Web and iOS. */
export function EpisodeExportDialogSurface({ port, state, episodeId, episodeTitle, text, onClose, printInWorkspace = true, onRequestSignIn }: Props) {
  const backdropDismiss = useBackdropDismiss(onClose, state === "open");
  const dialogRef = useRef<HTMLElement>(null);
  const [notice, setNotice] = useState("");
  const [busyOption, setBusyOption] = useState<ExportOption["id"] | null>(null);
  const open = state === "open";

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const frame = window.requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLButtonElement>("button")?.focus());
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
        return;
      }
      trapDialogFocus(event, dialogRef.current);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose, open]);

  async function runOption(option: ExportOption) {
    if (onRequestSignIn) { onRequestSignIn(); return; }
    if (option.demo) {
      setNotice(text(`${option.label} 尚未连接；没有发送或生成任何内容。`, `${option.label} is not connected. Nothing was sent or generated.`));
      return;
    }
    if (option.id === "pdf") {
      if (!printInWorkspace) {
        setNotice(text("请先打开节目详情，再选择 PDF 导出。", "Open the episode workspace first to export PDF."));
        return;
      }
      onClose();
      window.requestAnimationFrame(() => port.print());
      return;
    }
    if (option.kind) {
      setBusyOption(option.id);
      setNotice("");
      try {
        const delivery = await port.exportFile(episodeId, option.kind);
        setNotice(delivery === "downloaded"
          ? text(`${option.label} 下载已开始。`, `${option.label} download started.`)
          : text(`${option.label} 已导出。`, `${option.label} exported.`));
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setNotice(text(`${option.label} 导出不可用：${error instanceof Error ? error.message : "未知错误"}`, `${option.label} export is unavailable: ${error instanceof Error ? error.message : "Unknown error"}`));
      } finally {
        setBusyOption(null);
      }
    }
  }

  return <div className="episode-export-backdrop" data-state={state} role="presentation" {...backdropDismiss}>
    <section ref={dialogRef} className={`episode-export-dialog ${onRequestSignIn ? styles.guestExport : ""}`} data-state={state} role="dialog" tabIndex={-1} aria-hidden={!open} inert={!open} aria-modal="true" aria-labelledby="episode-export-title" aria-describedby="episode-export-description">
      <header>
        <h2 id="episode-export-title">{text("导出", "Export")}</h2>
        <p id="episode-export-description">{episodeTitle}</p>
      </header>
      <div className="episode-export-options">
        {options.map((option) => <button className={onRequestSignIn ? accessStyles.accessLockedAction : undefined} key={option.id} type="button" disabled={busyOption !== null} onClick={() => void runOption(option)} aria-describedby={option.demo ? "episode-export-demo-boundary" : undefined}>
          <EpisodeExportIcon name={option.id} />
          <span>{busyOption === option.id ? text("准备中…", "Preparing…") : option.label}</span>
          {onRequestSignIn && <AppIcon name="lock" className={accessStyles.accessLockIndicator} label={text("登录后使用", "Sign in required")} />}
        </button>)}
      </div>
      <button className="episode-export-cancel" type="button" onClick={onClose}>{text("取消", "Cancel")}</button>
      <p id="episode-export-demo-boundary" className={notice ? "episode-export-feedback active" : "episode-export-feedback"} role="status">{notice}</p>
    </section>
  </div>;
}
