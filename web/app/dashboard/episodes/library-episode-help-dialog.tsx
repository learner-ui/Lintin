"use client";

import { Fragment, useCallback, useEffect, useRef, type RefObject } from "react";
import { AppIcon } from "../../../components/AppIcon";
import type { TimedPresenceState } from "../../../components/use-timed-presence";
import { useBackdropDismiss } from "../../../components/use-backdrop-dismiss";

type Props = {
  variant: "dialog" | "drawer";
  state: Exclude<TimedPresenceState, "unmounted">;
  triggerRef: RefObject<HTMLButtonElement | null>;
  text: (zh: string, en: string) => string;
  onClose: () => void;
  onSelect?: (key: string) => void;
  activeKey?: string;
  onHelp?: () => void;
  showDownloads?: boolean;
};

const HELP_ITEMS = [
  { key: "downloads", zh: "下载", en: "Downloads", zhDescription: "此设备已下载的节目音频及离线内容。", enDescription: "Episodes saved on this device" },
  {
    key: "inbox",
    zh: "收件箱",
    en: "Inbox",
    zhDescription: "你关注的播客新节目；未完成、隐藏或清除的节目。",
    enDescription: "New episodes from followed podcasts that are not completed, hidden, or dismissed",
  },
  {
    key: "updates",
    zh: "更新",
    en: "Updates",
    zhDescription: "你关注的播客最新节目。",
    enDescription: "Latest episodes from followed podcasts",
  },
  {
    key: "stars",
    zh: "收藏",
    en: "Stars",
    zhDescription: "你收藏的节目。",
    enDescription: "Episodes you starred",
  },
  {
    key: "read",
    zh: "已读",
    en: "Read",
    zhDescription: "你已读过的节目。",
    enDescription: "Episodes you've read",
  },
  {
    key: "process",
    zh: "处理",
    en: "Process",
    zhDescription: "你请求 AI 处理的节目，包括正在处理的节目。",
    enDescription: "Episodes you requested to process, including ongoing ones",
  },
  {
    key: "history",
    zh: "播放历史",
    en: "Play History",
    zhDescription: "你播放过的节目。",
    enDescription: "Episodes you've played",
  },
  {
    key: "imports",
    zh: "导入",
    en: "Imports",
    zhDescription: "你手动导入的节目，按最近导入时间排序。",
    enDescription: "Episodes you manually imported, sorted by recent import time",
  },
  {
    key: "uploads",
    zh: "上传",
    en: "Uploads",
    zhDescription: "你上传的节目（不会出现在其他列表）。",
    enDescription: "Episodes you uploaded (won't appear in other lists)",
  },
] as const;
const DRAWER_GROUPS = [
  { label: "", keys: ["inbox", "updates", "stars"] },
  { label: "history", keys: ["read", "process", "history"] },
  { label: "", keys: ["imports", "uploads", "downloads"] },
] as const;

const DRAWER_ICONS = {
  downloads: "archive",
  inbox: "inbox",
  updates: "newspaper",
  stars: "star",
  read: "book-open-check",
  process: "bot",
  history: "list-video",
  imports: "chain-link",
  uploads: "cloud-upload",
} as const;

export function LibraryEpisodeHelpDialog({ variant, state, triggerRef, text, onClose, onSelect, activeKey, onHelp, showDownloads = true }: Props) {
  const visibleHelpItems = showDownloads ? HELP_ITEMS : HELP_ITEMS.filter((item) => item.key !== "downloads");
  const visibleDrawerGroups = DRAWER_GROUPS.map((group) => ({
    ...group,
    keys: showDownloads ? group.keys : group.keys.filter((key) => key !== "downloads"),
  }));
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const isDrawer = variant === "drawer";

  const close = useCallback(() => {
    onClose();
    window.requestAnimationFrame(() => {
      const target = triggerRef.current?.getClientRects().length
        ? triggerRef.current
        : document.querySelector<HTMLButtonElement>(".library-status-overflow-mobile:not([disabled])");
      target?.focus({ preventScroll: true });
    });
  }, [onClose, triggerRef]);
  const backdrop = useBackdropDismiss(close, state === "open");

  const focusInitial = useCallback(() => {
    const initial = isDrawer
      ? dialogRef.current?.querySelector<HTMLButtonElement>("[data-drawer-item]")
      : closeRef.current;
    initial?.focus({ preventScroll: true });
  }, [isDrawer]);

  useEffect(() => {
    window.requestAnimationFrame(focusInitial);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), [tabindex]:not([tabindex="-1"])'));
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
    /* Capture only the nested Help layer's Escape so it closes without also
     * dismissing the section drawer that remains mounted underneath it. */
    const capture = !isDrawer;
    window.addEventListener("keydown", handleKeyDown, capture);
    return () => window.removeEventListener("keydown", handleKeyDown, capture);
  }, [close, focusInitial, isDrawer]);

  return <div
    className={`library-episode-help-layer${isDrawer ? " is-drawer-layer" : ""}`}
    data-state={state}
    role="presentation"
    {...backdrop}
  >
    <section
      ref={dialogRef}
      className={`library-episode-help-dialog${isDrawer ? " is-drawer" : ""}`}
      data-state={state}
      inert={state === "closed"}
      aria-hidden={state === "closed"}
      role="dialog"
      aria-modal="true"
      aria-labelledby={isDrawer ? "library-episode-drawer-title" : "library-episode-help-title"}
    >
      <header>
        <h2 id={isDrawer ? "library-episode-drawer-title" : "library-episode-help-title"}>{text(isDrawer ? "节目" : "帮助", isDrawer ? "Episodes" : "Help")}</h2>
      </header>
      <div className="library-episode-help-list">
        {isDrawer ? visibleDrawerGroups.map((group, index) => <Fragment key={group.keys.join("-")}>
          {index > 0 ? <div className="library-episode-help-separator" role="separator" /> : null}
          {group.label ? <h3><AppIcon name="history" size={14} /><span>{text("历史", "History")}</span></h3> : null}
          {group.keys.map((key) => { const item = HELP_ITEMS.find((candidate) => candidate.key === key)!; return <button key={item.key} data-drawer-item type="button" className={activeKey === item.key ? "is-active" : ""} onClick={() => { onSelect?.(item.key); close(); }}><AppIcon name={DRAWER_ICONS[item.key]} size={16} /><span>{text(item.zh, item.en)}</span></button>; })}
          {index === visibleDrawerGroups.length - 1 ? <>
            <div className="library-episode-help-separator" role="separator" />
            <button className="library-episode-help-extra library-episode-help-more" type="button" onClick={() => { onHelp?.(); if (!onHelp) onClose(); }}><AppIcon name="circle-question" size={16} /><span>{text("帮助", "Help")}</span></button>
          </> : null}
        </Fragment>) : visibleHelpItems.map((item) => <article key={item.key}>
          <label>{text(item.zh, item.en)}</label><p>{text(item.zhDescription, item.enDescription)}</p>
        </article>)}
      </div>
      {isDrawer ? <footer className="library-episode-help-footer">
        <button className="library-episode-help-extra library-episode-help-close" type="button" onClick={close}>{text("关闭", "Close")}</button>
      </footer> : null}
      <button ref={closeRef} type="button" onClick={close} aria-label={text(isDrawer ? "关闭节目分区" : "关闭帮助", isDrawer ? "Close episode sections" : "Close help")} className="library-episode-help-dismiss"><AppIcon name="x" size={16} /></button>
    </section>
  </div>;
}
