"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";
import { AppIcon } from "../../../../components/AppIcon";
import { useLanguage } from "../../../../components/LanguageProvider";
import { ShellLink as Link } from "../../../../components/ShellPlatform";
import { useDashboardScrollChrome } from "../../../../components/DashboardScrollChrome";
import { timeLabel } from "../../../../../packages/podcast-domain/src/time-label";
import type { ClipReviewItem } from "../../../../features/player/player-types";
import type { ListDraft } from "../../lists/list-editor";
import type { NamedList } from "../../episodes/[id]/episode-types";
import { EpisodeAddToListDialog } from "../../episodes/[id]/episode-add-to-list-dialog";
import { LibraryDeleteDialog } from "../../../../components/LibraryDeleteDialog";
import { ClipActionMenu, type ClipMenuItem } from "../../../../components/ClipActionMenu";
import { ClipSummarySection } from "./clip-summary-section";
import type { ClipSummary, ClipSummaryPort } from "./clip-summary-contract";
import type { ClipDetailData } from "./clip-detail-types";
import { clipContentParagraphs } from "./clip-content";
import styles from "./clip-detail.module.css";

export type ClipDetailPort = {
  clip: ClipDetailData | null; error: string; lists: NamedList[]; busy: boolean;
  remove: (signal: AbortSignal) => Promise<void>; loadLists: () => Promise<void>;
  assign: (list: NamedList | null) => Promise<void>; createList: (draft: ListDraft, signal: AbortSignal) => Promise<NamedList>;
  setSummary: (summary: ClipSummary | null) => void; retry: () => void;
};

/** Clip detail shared by Web and iOS: platforms supply data, summary, review, audio export and sharing. */
export function ClipDetailSurface({ clipId, useDetail, useSummary, startClipReview, onDeleted, audioExport, renderShare }: {
  clipId: string;
  useDetail: (clipId: string) => ClipDetailPort;
  useSummary: (clipId: string) => ClipSummaryPort;
  startClipReview: (items: ClipReviewItem[], index?: number) => void;
  onDeleted: () => void;
  audioExport: (clipId: string) => { href: string } | { run: () => Promise<void> };
  renderShare: (clip: ClipDetailData, onClose: () => void) => ReactNode;
}) {
  const { text, locale } = useLanguage();
  const data = useDetail(clipId);
  const { clip } = data;
  const summaryData = useSummary(clipId);
  const processing = summaryData.state?.status === "RUNNING" || (!summaryData.state && clip?.summary_status === "RUNNING");
  const [listOpen, setListOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const title = useRef<HTMLHeadingElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const context = useMemo(() => ({ kind: "text" as const, label: clip?.episode_title || "" }), [clip?.episode_title]);
  useDashboardScrollChrome({ enabled: !!clip, context, titleAnchorRef: title });
  if (!clip) return <section role={data.error ? "alert" : "status"}>{data.error || text("正在读取片段…", "Loading clip…")}{data.error ? <button onClick={data.retry}>{text("重试", "Retry")}</button> : null}</section>;
  const image = clip.episode_image_url || clip.podcast_image_url;
  const identity = { id: clip.episode_id, title: clip.episode_title, podcastTitle: clip.podcast_title, imageUrl: image };
  const paragraphs = clipContentParagraphs(clip.sentences, clip.paragraph_ids);
  function play() {
    startClipReview([{ id: clip!.id, episodeId: clip!.episode_id, title: clip!.title, episodeTitle: clip!.episode_title, podcastTitle: clip!.podcast_title, imageUrl: image, durationSeconds: clip!.end_seconds - clip!.start_seconds }]);
  }
  function audioItem(target: { href: string } | { run: () => Promise<void> }): Pick<ClipMenuItem, "href" | "action"> {
    return "href" in target ? { href: target.href }
      : { action: () => { void target.run().catch(error => setNotice(error instanceof Error ? error.message : String(error))); } };
  }
  async function openLists() {
    try { await data.loadLists(); setListOpen(true); setNotice(""); }
    catch (error) { setNotice(error instanceof Error ? error.message : String(error)); }
  }
  async function copy(markdown = false) {
    try {
      const body = markdown ? `# ${clip!.title}\n\n${clip!.episode_title}\n\n${paragraphs.join("\n\n")}` : window.location.href;
      await navigator.clipboard.writeText(body); setNotice(text("已复制", "Copied"));
    } catch { setNotice(text("复制失败，请重试", "Could not copy. Try again.")); }
  }
  return <div ref={root} className={styles.page}>
    <header className={styles.hero}>
      <div className={styles.cover}>{image ? <img src={image} alt="" /> : <span><AppIcon name="podcast" size={32} /></span>}<i className={styles.badge}><AppIcon name="scissors" size={16} /></i></div>
      <div className={styles.identity}><h1 ref={title}>{clip.episode_title}</h1>
        <Link className={styles.podcast} href={`/dashboard/podcasts/${clip.podcast_id}`}>{clip.podcast_image_url ? <img src={clip.podcast_image_url} alt="" /> : null}{clip.podcast_title}</Link>
        <div className={styles.metadata}><span><AppIcon name="scissors" size={14} />{timeLabel(clip.start_seconds).padStart(5,"0")} - {timeLabel(clip.end_seconds).padStart(5,"0")}</span><span><AppIcon name="calendar" size={14} />{text("创建于：", "Created: ")}{new Date(clip.created_at).toLocaleDateString(locale === "zh" ? "zh-CN" : "en-GB", { day:"numeric", month:"short", year:"numeric" })}</span></div>
      </div>
    </header>
    <nav className={styles.actions} aria-label={text("片段操作", "Clip actions")}>
      {!processing ? <button className={styles.play} onClick={play}><AppIcon name="circle-play" size={16} />{text("播放", "Play")}</button> : null}
      <Link href={`/dashboard/episodes/${clip.episode_id}?tab=transcript&locate=${clip.start_seconds}`} aria-label={text("前往单集", "Episode")}><AppIcon name="crosshair" size={16} /><span className={styles.desktopLabel}>{text("单集", "Episode")}</span></Link>
      {!processing ? <ClipActionMenu label={text("导出", "Export")} trigger={<button aria-label={text("导出", "Export")}><AppIcon name="send" size={16} /><span className={styles.desktopLabel}>{text("导出", "Export")}</span></button>} items={[
        { label: "Readwise", icon: "book-open", action: () => setNotice(text("尚未配置 Readwise 连接", "Readwise is not connected")) },
        { label: "Notion", icon: "file-text", action: () => setNotice(text("尚未配置 Notion 连接", "Notion is not connected")) },
        { label: "Markdown", icon: "copy", action: () => void copy(true) },
        { label: text("下载音频", "Download Audio"), icon: "download", ...audioItem(audioExport(clip.id)), separator: true },
      ]} /> : null}
      <button className={styles.desktop} onClick={() => void openLists()}><AppIcon name="list-plus" size={16} />{text("加入列表", "Add to List")}</button>
      <button className={styles.desktop} onClick={() => setShareOpen(true)}><AppIcon name="share-up" size={16} />{text("分享", "Share")}</button>
      <button className={`${styles.desktop} ${styles.danger}`} onClick={() => setActionsOpen(true)}><AppIcon name="trash-outline" size={16} />{text("删除", "Delete")}</button>
      <ClipActionMenu align="center" label={text("更多", "More")} trigger={<button className={styles.mobile} aria-label={text("更多", "More")}><AppIcon name="ellipsis" size={16} /></button>} items={[
        { label: text("加入列表", "Add to List"), icon: "list-plus", action: () => void openLists() },
        { label: text("分享", "Share"), icon: "share-up", action: () => setShareOpen(true) },
        { label: text("删除", "Delete"), icon: "trash", danger: true, separator: true, action: () => setActionsOpen(true) },
      ]} />
    </nav>
    {notice ? <p role="status" className={styles.empty}>{notice}</p> : null}
    <ClipSummarySection key={clip.id} clip={clip} onSummary={data.setSummary} data={summaryData} />
    {!processing ? <section className={styles.section}><h2>{text("内容", "Content")}</h2><div className={styles.content}>{paragraphs.length ? paragraphs.map((item,index) => <p key={index}>{item}</p>) : <p className={styles.empty}>{text("该时间范围暂无逐字稿", "No transcript in this time range")}</p>}</div></section> : null}
    <EpisodeAddToListDialog open={listOpen} contentType="clip" episode={{ ...identity, title: clip.title }} lists={data.lists} currentListName={clip.list_name} busy={data.busy} text={text} onClose={() => setListOpen(false)} onRefresh={data.loadLists} onCreate={data.createList} onAssign={async list => { await data.assign(list); setListOpen(false); }} />
    {actionsOpen ? <LibraryDeleteDialog title={text("删除片段", "Delete Clip")} description={text("确定删除这个片段吗？此操作无法撤销。", "Are you sure you want to delete this clip? This action cannot be undone.")} onClose={() => setActionsOpen(false)} onDelete={async signal => { await data.remove(signal); if (!signal.aborted) onDeleted(); }} /> : null}
    {shareOpen ? renderShare(clip, () => setShareOpen(false)) : null}
  </div>;
}
