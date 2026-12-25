"use client";

import { useMemo, useRef, type FormEvent } from "react";
import { LibraryActivityIcon } from "../../../components/LibraryActivityIcon";
import { AppIcon } from "../../../components/AppIcon";
import { getDashboardScrollTarget, useDashboardScrollChrome } from "../../../components/DashboardScrollChrome";
import { useLanguage } from "../../../components/LanguageProvider";
import { LibraryNav } from "../../../components/LibraryNav";
import { LibrarySelect } from "../../../components/LibrarySelect";
import { useTimedPresence } from "../../../components/use-timed-presence";
import { useLibraryTabRailScroll } from "../../../components/use-library-tab-rail";
import { LibraryEpisodeHelpDialog } from "./library-episode-help-dialog";
import refreshStyles from "./library-refresh.module.css";
import { SEARCH_VIEWS, type EpisodeView, type FilterValue } from "./library-episode-selection";

export function LibraryEpisodesToolbar({ view, filter, queryDraft, refreshing, dismissing, selectView,
  onRefresh, onFilter, onDismiss, onSearch, onQueryDraft, onDownloads }: {
  view: EpisodeView | "downloads"; filter: FilterValue; queryDraft: string; refreshing: boolean; dismissing: boolean;
  selectView: (view: EpisodeView) => void; onRefresh: () => void; onFilter: (filter: FilterValue) => void;
  onDismiss: () => void; onSearch: (event: FormEvent) => void; onQueryDraft: (value: string) => void;
  onDownloads?: () => void;
}) {
  const { text } = useLanguage();
  const navigationRef = useRef<HTMLElement>(null);
  const statusToolbarRef = useRef<HTMLDivElement>(null);
  const statusTabsRef = useRef<HTMLDivElement>(null);
  const helpTriggerRef = useRef<HTMLButtonElement>(null);
  const drawerTriggerRef = useRef<HTMLButtonElement>(null);
  const helpRestoreRef = useRef<HTMLButtonElement>(null);
  const drawer = useTimedPresence(300);
  const help = useTimedPresence(200);
  const chromeLabel = text("资料库 / 节目", "Library / Episodes");
  const chromeContext = useMemo(() => ({ kind: "text" as const, label: chromeLabel }), [chromeLabel]);
  useDashboardScrollChrome({
    context: chromeContext,
    contextRevealAtChrome: true,
    getScrollTarget: getDashboardScrollTarget,
    stickyAnchorRef: statusToolbarRef,
    titleAnchorRef: navigationRef,
  });
  useLibraryTabRailScroll(statusTabsRef, view);
  const tabs: Array<[EpisodeView, string]> = [
    ["inbox", text("收件箱", "Inbox")], ["updates", text("更新", "Updates")], ["stars", text("收藏", "Stars")],
    ["read", text("已读", "Read")], ["process", text("处理", "Process")], ["history", text("播放历史", "Play History")],
    ["imports", text("导入", "Imports")], ["uploads", text("上传", "Uploads")],
  ];

  return <>
      <LibraryNav ref={navigationRef} />
      <div ref={statusToolbarRef} className="library-scroll-toolbar library-status-scroller episodes-status-toolbar">
        <button type="button" className={`library-refresh ${refreshStyles.refresh}`} disabled={refreshing} aria-busy={refreshing} onClick={onRefresh} aria-label={text("刷新当前节目列表", "Refresh current episode list")} title={text("刷新当前列表", "Refresh current list")}><LibraryActivityIcon kind="refresh" busy={refreshing} /></button>
        <div ref={statusTabsRef} className="library-status-tabs" role="tablist" aria-label={text("节目视图", "Episode views")}>
          {tabs.slice(0, 3).map(([value, label]) => <button type="button" role="tab" aria-selected={view === value} key={value} className={view === value ? "active" : ""} onClick={() => selectView(value)}>{label}</button>)}
          <span className="library-status-divider" aria-hidden="true" />
          {tabs.slice(3, 6).map(([value, label]) => <button type="button" role="tab" aria-selected={view === value} key={value} className={view === value ? "active" : ""} onClick={() => selectView(value)}>{label}</button>)}
          <span className="library-status-divider" aria-hidden="true" />
          {tabs.slice(6).map(([value, label]) => <button type="button" role="tab" aria-selected={view === value} key={value} className={view === value ? "active" : ""} onClick={() => selectView(value)}>{label}</button>)}
          {onDownloads ? <button type="button" role="tab" aria-selected={view === "downloads"} className={view === "downloads" ? "active" : ""} onClick={onDownloads}>{text("下载", "Downloads")}</button> : null}
          <button ref={helpTriggerRef} type="button" className="library-status-help library-status-help-desktop" aria-haspopup="dialog" aria-expanded={help.isOpen} onClick={() => { helpRestoreRef.current = helpTriggerRef.current; help.open(); }} aria-label={text("查看节目分类说明", "Show episode sections help")} title={text("分类说明", "Episode sections help")}><AppIcon name="circle-question" size={16} /></button>
        </div>
        <button ref={drawerTriggerRef} type="button" className="library-status-help library-status-overflow-mobile" aria-haspopup="dialog" aria-expanded={drawer.isOpen} onClick={drawer.open} aria-label={text("打开节目分区", "Open episode sections")}><AppIcon name="ellipsis" size={16} /></button>
      </div>
      {view === "inbox" || view === "updates" ? <div className={`episode-filter-row${view === "updates" ? " is-filter-only" : ""}`}>
          <LibrarySelect
            label={text("筛选", "Filter")}
            leadingIcon="filter"
            value={filter}
            options={[
              { value: "all", label: text("全部", "All") },
              { value: "ready", label: text("就绪", "Ready") },
            ]}
            onChange={onFilter}
          />
          {view === "inbox" ? <button type="button" className="episode-dismiss" disabled={dismissing} onClick={onDismiss}><AppIcon name="archive" size={16} aria-hidden="true" />{text("清除", "Dismiss")}</button> : null}
        </div> : null}
      {view !== "downloads" && SEARCH_VIEWS.has(view) ? <form className="library-single-search episode-search-row" onSubmit={onSearch}>
        <label><AppIcon name="search" size={18} /><span className="sr-only">{text("节目名称", "Name")}</span><input value={queryDraft} onChange={(event) => onQueryDraft(event.target.value)} placeholder={text("名称", "Name")} /></label>
        <button type="submit" disabled={refreshing} aria-busy={refreshing} aria-label={text("提交搜索", "Submit search")}><LibraryActivityIcon kind="search" busy={refreshing} /></button>
      </form> : null}
      {drawer.isMounted ? <LibraryEpisodeHelpDialog variant="drawer" state={drawer.state === "open" ? "open" : "closed"} triggerRef={drawerTriggerRef} text={text} onClose={drawer.close} onHelp={() => { helpRestoreRef.current = drawerTriggerRef.current; help.open(); }} onSelect={(key) => key === "downloads" ? onDownloads?.() : selectView(key as EpisodeView)} activeKey={view} showDownloads={Boolean(onDownloads)} /> : null}
      {help.isMounted ? <LibraryEpisodeHelpDialog variant="dialog" state={help.state === "open" ? "open" : "closed"} triggerRef={helpRestoreRef} text={text} onClose={help.close} showDownloads={Boolean(onDownloads)} /> : null}
  </>;
}
