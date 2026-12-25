"use client";
import { useBackdropDismiss } from "../../../components/use-backdrop-dismiss";

import { useEffect, useRef, useState } from "react";
import { AppIcon } from "../../../components/AppIcon";
import { ContentCoverImage } from "../../../components/ContentCoverImage";
import { useLanguage } from "../../../components/LanguageProvider";
import type { ImportFeed, useOpmlImportBatch } from "./use-opml-import-batch";
import "./opml-import.css";

export function OpmlImportDialog({ batch }: { batch: ReturnType<typeof useOpmlImportBatch> }) {
  const { text } = useLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  const [confirm, setConfirm] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const selected = batch.feeds.filter(feed => feed.selected);
  const ready = selected.filter(feed => feed.status === "ready" || (feed.status === "importing" && feed.jobId));
  const validated = batch.feeds.filter(feed => feed.status !== "validating").length;
  const percent = Math.round(validated / batch.feeds.length * 100);
  const setOpen = batch.setOpen;
  const backdropDismiss = useBackdropDismiss(() => setOpen(false));
  useEffect(() => {
    const element = dialog.current;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    element?.showModal();
    return () => { element?.close(); document.body.style.overflow = overflow; };
  }, [setOpen]);
  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const closeOutside = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node) && !menuTrigger.current?.contains(event.target as Node)) setMenu(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [menu]);
  function bulk(patch: Partial<ImportFeed>) {
    batch.setFeeds(current => current.map(feed => feed.selected && ["ready", "validating"].includes(feed.status) ? {...feed, ...patch} : feed));
    setMenu(false);
    menuTrigger.current?.focus();
  }
  const statusText = (feed: ImportFeed) => ({validating: text("正在校验", "Validating"), ready: text("就绪", "Ready"), invalid: text("校验失败", "Invalid"), importing: text("正在导入", "Importing"), success: text("已导入", "Imported"), failed: text("失败", "Failed")})[feed.status];
  return <dialog ref={dialog} className={`opml-dialog${confirm ? " is-confirm" : ""}`} aria-labelledby="opml-title" {...backdropDismiss}
    onCancel={event => {event.preventDefault(); if (menu) setMenu(false); else if (confirm) setConfirm(false); else batch.setOpen(false);}}>
    {confirm ? <>
      <h2 id="opml-title">{text("取消 OPML 导入？", "Cancel OPML import?")}</h2>
      <p>{text("已经提交的导入会继续完成；尚未开始的项目将停止。已导入内容保留在资料库。", "Submitted imports will finish; unstarted feeds will stop. Imported content stays in your Library.")}</p>
      <footer><button type="button" onClick={() => setConfirm(false)}>{text("返回", "Back")}</button><button type="button" className="opml-primary" onClick={batch.cancel}>{text("取消导入", "Cancel import")}</button></footer>
    </> : <>
      <header><h2 id="opml-title">{text("从 OPML 导入播客", "Import podcasts from OPML")}</h2>
        <p>{validated < batch.feeds.length ? text("正在校验订阅源，你可以同时配置导入设置。", "Feeds are being validated. You can configure them as results arrive.") : text("检查设置后，确认批量导入。", "Review your settings, then confirm the batch import.")}</p>
      <div className="opml-validation" aria-live="polite"><span>{text(`已校验 ${validated} / ${batch.feeds.length} 个订阅源`, `${validated} of ${batch.feeds.length} feeds validated`)}</span><span>{percent}%</span><progress max={100} value={percent} /></div></header>
      <div className="opml-toolbar"><label><input type="checkbox" aria-label={text("全选", "Select all")} disabled={batch.busy} checked={selected.length === batch.feeds.length} ref={node => {if(node) node.indeterminate = selected.length > 0 && selected.length < batch.feeds.length;}} onChange={e => batch.setFeeds(current => current.map(feed => ({...feed, selected: e.target.checked && !["invalid", "success", "failed"].includes(feed.status)})))} />{text("全选", "Select all")}</label>
        <div className="opml-bulk"><button ref={menuTrigger} type="button" aria-haspopup="menu" aria-expanded={menu} disabled={!selected.length || batch.busy} onClick={() => setMenu(!menu)}><AppIcon name="sliders" size={16} />{text(`编辑所选 (${selected.length})`, `Edit selected (${selected.length})`)}<AppIcon name="chevron-down" size={16} /></button>
          {menu ? <div ref={menuRef} className="opml-bulk-menu" role="menu" tabIndex={-1} aria-label={text("批量编辑", "Bulk edit")} onKeyDown={event => {
            const buttons = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>("button") || [])];
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            if (event.key === "Escape") {event.preventDefault(); event.stopPropagation(); setMenu(false); menuTrigger.current?.focus();}
            else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
              event.preventDefault();
              const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
              buttons[next]?.focus();
            } else if (event.key === "Tab") setMenu(false);
          }}>{([['public',text("设为公开", "Set Public")],['private',text("设为私有", "Set Private")],['off',text("关闭通知", "Turn off")],['on',text("开启通知", "Turn on")]] as const).map(([value,label]) => <button type="button" role="menuitem" key={value} onClick={() => bulk(value === 'public' || value === 'private' ? {visibility:value} : {notifications:value === 'on'})}>{label}</button>)}</div> : null}
        </div></div>
      <div className="opml-feed-list">{batch.feeds.map(feed => <article className="opml-feed" key={feed.url}>
        <input type="checkbox" aria-label={text(`导入 ${feed.title}`, `Import ${feed.title}`)} checked={feed.selected} disabled={batch.busy || !["ready", "validating"].includes(feed.status)} onChange={e => batch.update(feed.url,{selected:e.target.checked})} />
        <span className="opml-cover"><ContentCoverImage src={feed.image_url} fallback={<AppIcon name="rss" size={24} />} /></span>
        <div className="opml-feed-main"><div className="opml-feed-meta"><strong title={feed.title}>{feed.title}</strong><p title={feed.url}>{feed.url}</p>{feed.group ? <p>{feed.group}</p> : null}<span className={`opml-status is-${feed.status}`}>{statusText(feed)}</span>
          {feed.error ? <p className="opml-error" role="status">{feed.error}</p> : null}</div>
          <div className="opml-settings"><div className="opml-visibility" role="group" aria-label={text(`${feed.title} 的可见范围`, `Visibility for ${feed.title}`)}>{(['public','private'] as const).map(value => <button type="button" key={value} aria-pressed={feed.visibility === value} disabled={batch.busy || !['ready','validating'].includes(feed.status)} onClick={() => batch.update(feed.url,{visibility:value})}>{value === 'public' ? text("公开", "Public") : text("私有", "Private")}</button>)}</div>
            <label className="opml-notification"><AppIcon name="bell" size={16} />{text("通知", "Notification")}<input type="checkbox" role="switch" aria-label={text(`${feed.title} 的通知`, `Notification for ${feed.title}`)} checked={feed.notifications} disabled={batch.busy || !['ready','validating'].includes(feed.status)} onChange={e => batch.update(feed.url,{notifications:e.target.checked})} /></label></div>
        </div></article>)}</div>
      <footer><button type="button" onClick={() => setConfirm(true)}>{text("取消导入", "Cancel import")}</button><button type="button" onClick={() => batch.setOpen(false)}>{text("关闭", "Close")}</button><span />
        <button type="button" disabled={!batch.dirty || batch.busy || validated < batch.feeds.length} onClick={batch.save}><AppIcon name="save" size={16} />{text("保存", "Save")}</button>
        <button type="button" className="opml-primary" disabled={batch.busy || !ready.length || validated < batch.feeds.length} onClick={() => void batch.start()}>{batch.busy ? text("正在导入…", "Importing...") : text(`导入 ${ready.length} 个播客`, `Import ${ready.length} podcasts`)}</button></footer>
      <button type="button" className="opml-close" aria-label={text("关闭", "Close")} onClick={() => batch.setOpen(false)}><AppIcon name="x" size={16} /></button>
    </>}
  </dialog>;
}
