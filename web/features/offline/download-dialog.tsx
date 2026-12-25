"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AppIcon } from "../../components/AppIcon";
import { useLanguage } from "../../components/LanguageProvider";
import { ShellLink } from "../../components/ShellPlatform";
import { useBackdropDismiss } from "../../components/use-backdrop-dismiss";
import type { DownloadProgress, DownloadSelection, OfflineDraft, OfflineEpisode, OfflinePort } from "./offline-contract";
import styles from "./offline.module.css";

export function DownloadDialog({ draft, port, onClose, onSaved }: {
  draft: OfflineDraft; port: OfflinePort; onClose: () => void; onSaved: () => void;
}) {
  const { text } = useLanguage();
  const [saved, setSaved] = useState<OfflineEpisode | null>(null);
  const [ready, setReady] = useState(false);
  const [selection, setSelection] = useState<DownloadSelection>({ text: false, audio: false, languages: [] });
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const busy = Boolean(progress);
  const backdrop = useBackdropDismiss(() => { if (!pending.current) onClose(); });
  useEffect(() => {
    const request = new AbortController();
    void port.read(draft.episode.id, request.signal).then(value => { if (!request.signal.aborted) { setSaved(value); setReady(true); } })
      .catch(reason => { if (!request.signal.aborted) setError(String(reason instanceof Error ? reason.message : reason)); });
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    dialog.current?.querySelector<HTMLHeadingElement>("h2")?.focus({ preventScroll: true });
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { request.abort(); pending.current?.abort(); document.body.style.overflow = overflow; previous?.focus({ preventScroll: true }); };
  }, [draft.episode.id, port]);
  async function download() {
    if (pending.current || !ready) return;
    const request = new AbortController(); pending.current = request; setError(""); setProgress({ stage: port.localText ? "audio" : "saving" });
    try {
      await port.save(draft, selection, value => { if (!request.signal.aborted) setProgress(value); }, request.signal);
      if (!request.signal.aborted) onSaved();
    } catch (reason) {
      if (!request.signal.aborted) {
        setError(reason instanceof Error ? reason.message : text("下载失败，请重试。", "Download failed. Try again."));
        try { setSaved(await port.read(draft.episode.id, request.signal)); } catch { /* Keep the original actionable download error. */ }
      }
    } finally { if (pending.current === request) pending.current = null; if (!request.signal.aborted) setProgress(null); }
  }
  const hasText = selection.text || Boolean(saved?.text);
  const languages = (port.localText ? saved?.translations ?? [] : draft.translations).filter(item => item.status === "SUCCEEDED" && item.output);
  const selected = selection.text || selection.audio || selection.languages.length > 0;
  const percentage = progress?.total ? Math.min(99, Math.floor((progress.received ?? 0) / progress.total * 100)) : null;
  return createPortal(<dialog ref={dialog} aria-labelledby="download-title" className={styles.dialog} onCancel={event => { event.preventDefault(); if (!pending.current) onClose(); }}>
    <div className={styles.backdrop} {...backdrop}>
      <section className={styles.panel} aria-labelledby="download-title" aria-describedby="download-description">
        <h2 id="download-title" tabIndex={-1}>{text("下载节目", "Download Episode")}</h2>
        <p id="download-description" className={styles.subtitle}>{text("选择保存在此设备上的离线内容。", "Choose which offline assets to store on this device.")}</p>
        <div className={styles.choices}>
          <label><input type="checkbox" checked={selection.text || Boolean(saved?.text)} disabled={port.localText || !ready || busy || !draft.text || Boolean(saved?.text)} onChange={event => setSelection(value => ({ ...value, text: event.target.checked, languages: event.target.checked || saved?.text ? value.languages : [] }))} /><AppIcon name="file-text" size={18} /><span>{text("文本", "Text")}</span><small>{saved?.text ? text("已保存到本机", "Stored offline") : port.localText && ready ? text("尚无已生成内容", "No generated content yet") : text("摘要和逐字稿", "Summary and transcript")}</small><AppIcon className={saved?.text ? styles.stored : undefined} name={saved?.text ? "circle-check" : "circle"} size={18} /></label>
          <label><input type="checkbox" checked={selection.audio || Boolean(saved?.audio)} disabled={!ready || busy || !draft.canDownloadAudio || saved?.audio} onChange={event => setSelection(value => ({ ...value, audio: event.target.checked }))} /><AppIcon name="headphones" size={18} /><span>{text("音频", "Audio")}</span><small>{saved?.audio ? text("已保存到本机", "Stored offline") : text("播客音频文件", "Podcast audio file")}</small><AppIcon className={saved?.audio ? styles.stored : undefined} name={saved?.audio ? "circle-check" : "circle"} size={18} /></label>
        </div>
        <p className={styles.translationTitle}><AppIcon name="languages" size={18} />{text("翻译", "Translations")}</p>
        {!hasText ? <p>{text("请先选择或下载文本，再添加翻译。", "Select or download Text before adding translations.")}</p>
          : !languages.length ? <p>{text("暂无已完成的翻译。", "No completed translations available.")}</p>
          : <div className={styles.choices}>{languages.map(run => {
            const stored = saved?.translations.some(item => item.language_code === run.language_code);
            return <label key={run.language_code}><input type="checkbox" checked={selection.languages.includes(run.language_code) || Boolean(stored)} disabled={busy || stored} onChange={event => setSelection(value => ({ ...value, languages: event.target.checked ? [...value.languages, run.language_code] : value.languages.filter(code => code !== run.language_code) }))} /><span>{run.language_label}</span><small>{stored ? text("已保存到本机", "Stored offline") : run.short_code}</small><AppIcon className={stored ? styles.stored : undefined} name={stored ? "circle-check" : "circle"} size={18} /></label>;
          })}</div>}
        {port.localText ? <p>{text("已生成的文本和翻译自动保存在本机。", "Text and completed translations are already saved on this device.")}</p> : null}
        <p>{text("请保持 Lintin 打开，直到下载完成。", "Keep Lintin open until the download finishes.")}</p>
        <p>{text("管理已保存的节目：", "Manage saved episodes in the ")}<ShellLink href="/dashboard/episodes?view=downloads" onClick={event => { if (busy) event.preventDefault(); else onClose(); }}><AppIcon name="archive" size={15} />{text("下载页签", "Downloads tab")}</ShellLink></p>
        {progress ? <div role="status" className={styles.progress}><span>{progress.stage === "audio" ? text("正在下载音频", "Downloading audio") : text("正在保存", "Saving")}{percentage !== null ? ` ${percentage}%` : "…"}</span><progress max={100} value={percentage ?? undefined} /></div> : null}
        {error ? <p role="alert" className={styles.error}>{error}</p> : null}
        <button className={styles.primary} disabled={!ready || busy || !selected} onClick={() => void download()}><AppIcon name="download" size={18} />{text("下载选中内容", "Download Selected")}</button>
        <button className={styles.cancel} onClick={() => { pending.current?.abort(); pending.current = null; onClose(); }}>{busy ? text("停止下载", "Stop Download") : text("取消", "Cancel")}</button>
      </section>
    </div>
  </dialog>, document.body);
}
