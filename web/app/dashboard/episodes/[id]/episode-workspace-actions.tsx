"use client";

import type { RefObject } from "react";
import { AppIcon } from "../../../../components/AppIcon";
import { useLanguage } from "../../../../components/LanguageProvider";
import { YouTubeMark } from "../../../../components/YouTubeMark";
import type { TimedPresenceState } from "../../../../components/use-timed-presence";
import type { EpisodeDetail, EpisodeTranslationRun } from "./episode-types";
import styles from "./episode-action-menu.module.css";

export type EpisodeActionDetail = Pick<EpisodeDetail, "episode" | "state" | "media"> & {
  quality: Pick<EpisodeDetail["quality"], "workspace_ready" | "can_stream" | "audio_source">;
};

type EpisodeWorkspaceActionsProps = {
  guest?: boolean;
  readOnly?: boolean;
  detail: EpisodeActionDetail;
  isCurrentEpisode: boolean;
  playing: boolean;
  activeTranslationRun: EpisodeTranslationRun | null;
  morePresence: TimedPresenceState;
  moreMounted: boolean;
  moreOpen: boolean;
  exportTriggerRef: RefObject<HTMLButtonElement | null>;
  translateTriggerRef: RefObject<HTMLButtonElement | null>;
  moreTriggerRef: RefObject<HTMLButtonElement | null>;
  moreMenuRef: RefObject<HTMLDivElement | null>;
  onQueueEpisode: (position: "next" | "end") => Promise<void>;
  onTogglePlay: () => void;
  onPlay: () => void;
  onUpdateState: (values: Record<string, unknown>) => Promise<boolean>;
  onOpenListPicker: (trigger: HTMLButtonElement) => Promise<void>;
  onOpenExport: () => void;
  onOpenTranslate: () => void;
  onShareEpisode: () => Promise<void>;
  onDownload?: () => void;
  onCloseMoreMenu: (restoreFocus?: boolean) => void;
  onOpenMoreMenu: () => void;
  onMoveMoreMenuFocus: (target: "first" | "last" | "next" | "previous") => void;
};

export function EpisodeWorkspaceActions({
  guest = false,
  readOnly = false,
  detail,
  isCurrentEpisode,
  playing,
  activeTranslationRun,
  morePresence,
  moreMounted,
  moreOpen,
  exportTriggerRef,
  translateTriggerRef,
  moreTriggerRef,
  moreMenuRef,
  onQueueEpisode,
  onTogglePlay,
  onPlay,
  onUpdateState,
  onOpenListPicker,
  onOpenExport,
  onOpenTranslate,
  onShareEpisode,
  onDownload,
  onCloseMoreMenu,
  onOpenMoreMenu,
  onMoveMoreMenuFocus,
}: EpisodeWorkspaceActionsProps) {
  const { text } = useLanguage();
  const { episode, state, quality } = detail;
  const workspaceReady = Boolean(quality.workspace_ready);
  const isYouTubeEpisode = detail.media.kind === "youtube";
  return <div className="episode-actions">
    <div className="episode-action-group">
      <button
        className="play-button"
        disabled={!quality.can_stream}
        title={quality.audio_source === "remote"
          ? text("在线播放；生成逐字稿时才会下载音频", "Stream online; audio is downloaded only when generating a transcript")
          : !quality.can_stream ? text("节目未提供可播放的音频链接", "This episode has no playable audio link") : undefined}
        onClick={() => isCurrentEpisode ? onTogglePlay() : onPlay()}
      >
        {isCurrentEpisode && playing ? <AppIcon name="pause" size={16} /> : isYouTubeEpisode ? <YouTubeMark size={16} /> : <AppIcon name="circle-play" size={16} />}
        <span>{isCurrentEpisode && playing ? text("暂停", "Pause") : text("播放", "Play")}</span>
      </button>
      {!readOnly && !guest ? <><div className="episode-queue-actions">
        <button className="episode-action-next" onClick={() => void onQueueEpisode("next")}><AppIcon name="list-start" size={16} /><span>{text("接着播放", "Play next")}</span></button>
        <button className="episode-action-end" onClick={() => void onQueueEpisode("end")}><AppIcon name="list-end" size={16} /><span>{text("加入队尾", "Add to end")}</span></button>
      </div>
      <button className={`episode-action-complete${state.completed ? " active" : ""}`} aria-pressed={Boolean(state.completed)} onClick={() => void onUpdateState({ completed: !state.completed })}><AppIcon name="complete" size={16} /><span>{state.completed ? text("标记未完成", "Mark Incomplete") : text("标记完成", "Mark Complete")}</span></button>
      <button className={`episode-action-star${state.starred ? " active" : ""}`} aria-pressed={Boolean(state.starred)} onClick={() => void onUpdateState({ starred: !state.starred })}><AppIcon name="star" size={16} fill={state.starred ? "currentColor" : "none"} /><span>{state.starred ? text("已收藏", "Starred") : text("收藏", "Star")}</span></button>
      <button className={`episode-action-list${state.list_name ? " active" : ""}`} onClick={(event) => void onOpenListPicker(event.currentTarget)}><AppIcon name="list" size={16} /><span>{state.list_name || text("加入列表", "Add to list")}</span></button>
      </> : null}
      {!readOnly ? <div className="action-popover-wrap">
        <button ref={moreTriggerRef} className="more-button" aria-label={text("更多操作", "More actions")} aria-haspopup="menu" aria-expanded={moreOpen} aria-controls={moreMounted ? "episode-action-menu" : undefined} onClick={() => { if (moreOpen) onCloseMoreMenu(true); else onOpenMoreMenu(); }}><AppIcon name="ellipsis" size={16} /></button>
        {moreMounted ? <div ref={moreMenuRef} id="episode-action-menu" className={`action-menu ${styles.menu}`} data-state={morePresence === "open" ? "open" : "closed"} role="menu" aria-hidden={!moreOpen} aria-orientation="vertical" tabIndex={-1} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onCloseMoreMenu(true); } else if (event.key === "ArrowDown") { event.preventDefault(); onMoveMoreMenuFocus("next"); } else if (event.key === "ArrowUp") { event.preventDefault(); onMoveMoreMenuFocus("previous"); } else if (event.key === "Home") { event.preventDefault(); onMoveMoreMenuFocus("first"); } else if (event.key === "End") { event.preventDefault(); onMoveMoreMenuFocus("last"); } }}>
          {!guest && <><button className="action-menu-compact-only" role="menuitem" tabIndex={-1} onClick={() => { onCloseMoreMenu(); void onQueueEpisode("next"); }}><AppIcon name="list-start" size={16} /><span>{text("接着播放", "Play Next")}</span></button>
          <button className="action-menu-compact-only" role="menuitem" tabIndex={-1} onClick={() => { onCloseMoreMenu(); void onQueueEpisode("end"); }}><AppIcon name="list-end" size={16} /><span>{text("加入队尾", "Add to End")}</span></button>
          <div className="action-menu-separator action-menu-compact-only" role="separator" />
          {workspaceReady ? <button role="menuitem" tabIndex={-1} onClick={() => { onCloseMoreMenu(); void onUpdateState({ is_read: !state.is_read }); }}><AppIcon name="book-open" size={16} /><span>{state.is_read ? text("标记未读", "Mark Unread") : text("标记已读", "Mark Read")}</span></button> : null}
          <button className="action-menu-compact-only" role="menuitem" tabIndex={-1} onClick={() => { onCloseMoreMenu(); void onUpdateState({ completed: !state.completed }); }}><AppIcon name="complete" size={16} /><span>{state.completed ? text("标记未完成", "Mark Incomplete") : text("标记完成", "Mark Complete")}</span></button>
          <div className="action-menu-separator action-menu-compact-only" role="separator" />
          <button className="action-menu-compact-only" role="menuitem" tabIndex={-1} onClick={() => { onCloseMoreMenu(); void onUpdateState({ starred: !state.starred }); }}><AppIcon name="star" size={16} fill={state.starred ? "currentColor" : "none"} /><span>{state.starred ? text("取消收藏", "Unstar") : text("收藏", "Star")}</span></button>
          <button className="action-menu-compact-only" role="menuitem" tabIndex={-1} onClick={() => { onCloseMoreMenu(); if (moreTriggerRef.current) void onOpenListPicker(moreTriggerRef.current); }}><AppIcon name="import" size={16} /><span>{state.list_name || text("加入列表", "Add to List")}</span></button>
          <div className={workspaceReady && state.is_read ? "action-menu-separator" : "action-menu-separator action-menu-compact-only"} role="separator" />
          </>}
          <button role="menuitem" tabIndex={-1} onClick={() => { onCloseMoreMenu(); void onShareEpisode(); }}><AppIcon name="share-up" size={16} /><span>{text("分享", "Share")}</span></button>
          {episode.episode_url ? <a role="menuitem" tabIndex={-1} href={episode.episode_url} target="_blank" rel="noreferrer" onClick={() => onCloseMoreMenu()}><AppIcon name="compass" size={16} /><span>{text("原始链接", "Original Link")}</span><AppIcon className="action-menu-trailing-icon" name="square-arrow-out" size={16} /></a> : null}
          {!guest && onDownload ? <><div className="action-menu-separator" role="separator" /><button role="menuitem" tabIndex={-1} onClick={() => { onCloseMoreMenu(); onDownload(); }}><AppIcon name="file-down" size={16} /><span>{text("下载", "Download")}</span></button></> : null}
        </div> : null}
      </div> : null}
    </div>
    {!readOnly ? <div className="episode-action-group episode-actions-right">
      {workspaceReady ? <><button ref={exportTriggerRef} onClick={onOpenExport} aria-label={text("导出", "Export")}><AppIcon name="send" size={16} /><span>{text("导出", "Export")}</span></button>
      <button ref={translateTriggerRef} data-translation-trigger data-active-language={activeTranslationRun?.language_code || undefined} className={activeTranslationRun ? "has-active-translation" : ""} onClick={onOpenTranslate} aria-label={text("翻译", "Translate")}><AppIcon name="languages" size={16} /><span>{text("翻译", "Translate")}</span>{activeTranslationRun ? <small className="episode-translation-code">{activeTranslationRun.short_code}</small> : null}</button></> : null}
    </div> : null}
  </div>;
}
