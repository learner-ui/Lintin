"use client";
import { useEffect, useRef, useState } from "react";
import { LibraryEpisodesToolbar } from "../../app/dashboard/episodes/library-episodes-toolbar";
import { LibraryEpisodeRowSurface } from "../../app/dashboard/episodes/library-episode-row-surface";
import type { EpisodeView } from "../../app/dashboard/episodes/library-episode-selection";
import { LibraryConfirmationDialog } from "../../components/LibraryConfirmationDialog";
import { ClipActionMenu } from "../../components/ClipActionMenu";
import { ShellLink } from "../../components/ShellPlatform";
import { useLanguage } from "../../components/LanguageProvider";
import { AppIcon } from "../../components/AppIcon";
import type { OfflinePort, OfflineSummary } from "./offline-contract";
import styles from "./offline.module.css";
import { listDescription } from "../../../packages/podcast-domain/src/episode-text";

function DownloadRow({ item, onRemove }: { item: OfflineSummary; onRemove: () => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const { text } = useLanguage();
  return <LibraryEpisodeRowSurface episode={{ ...item.episode, description: listDescription(item.episode.description) }} read={false} queued={false} menuOpen={false}
    triggerRef={trigger} onToggleMenu={onRemove} Link={ShellLink} href={`/dashboard/downloads/${item.episode.id}`}
    renderMore={button => <ClipActionMenu trigger={button} label={text("下载操作", "Download actions")} align="end" alignOffset={48} sideOffset={12}
      items={[{ label: text("删除", "Delete"), icon: "trash", action: onRemove }]} />}
    offlineBadges={<span className={styles.badges}>
      {item.hasText ? <AppIcon name="file-text" size={14} aria-label={text("文本已保存", "Text saved")} /> : null}
      {item.audio ? <AppIcon name="headphones" size={14} aria-label={text("音频已下载", "Audio downloaded")} /> : null}
    </span>} />;
}

export function DownloadLibrary({ port, selectView }: { port: OfflinePort; selectView: (view: EpisodeView) => void }) {
  const { text } = useLanguage();
  const [items, setItems] = useState<OfflineSummary[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<number[] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void port.list(controller.signal).then(value => { if (!controller.signal.aborted) setItems(value); })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [attempt, port]);
  const refresh = () => { setLoading(true); setError(""); setAttempt(value => value + 1); };
  return <div className="library-page podwise-library-page episodes-library-page">
    <LibraryEpisodesToolbar view="downloads" filter="all" queryDraft="" refreshing={loading} dismissing={false}
      selectView={selectView} onDownloads={() => undefined} onRefresh={refresh} onFilter={() => undefined}
      onDismiss={() => undefined} onSearch={event => event.preventDefault()} onQueryDraft={() => undefined} />
    <div className={styles.manage}>
      <button disabled={loading} onClick={refresh}><AppIcon name="refresh-ccw" size={17} />{text("刷新", "Refresh")}</button>
      <button disabled={loading || !items.length} onClick={() => setRemoving(items.map(item => item.episode.id))}><AppIcon name="trash" size={17} />{port.localText ? text("删除全部音频", "Delete All Audio") : text("删除全部", "Delete All")}</button>
    </div>
    {error ? <p role="alert">{error}</p> : null}
    <div className="podwise-library-list">
      {items.map(item => <DownloadRow key={item.episode.id} item={item} onRemove={() => setRemoving([item.episode.id])} />)}
      {!items.length && !loading && !error ? <p className="library-inline-state">{text("暂无下载", "No downloads yet")}</p> : null}
      {loading ? <p role="status" className="library-inline-state">{text("正在读取下载…", "Loading downloads…")}</p> : null}
    </div>
    {removing ? <LibraryConfirmationDialog appearance="download" title={removing.length === 1 ? text("删除节目", "Delete Episode") : text("删除全部下载", "Delete All Downloads")}
      description={port.localText ? text("仅删除下载的音频缓存，逐字稿、AI 内容和翻译仍保留在本机。", "Only downloaded audio is removed. Transcripts, AI content and translations stay on this device.")
        : text("删除此浏览器中的离线副本，原节目内容不受影响。", "Remove copies from this browser. Original episode content is kept.")}
      confirmLabel={text("删除", "Delete")} pendingLabel={text("正在删除…", "Deleting…")} onClose={() => setRemoving(null)}
      onConfirm={async signal => {
        try { for (const id of removing) { signal.throwIfAborted(); await port.remove(id, signal); } }
        finally { refresh(); }
      }} /> : null}
  </div>;
}
