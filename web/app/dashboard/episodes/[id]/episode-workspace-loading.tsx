"use client";

import { useLanguage } from "../../../../components/LanguageProvider";
import { useRef } from "react";
import { AppIcon, type AppIconName } from "../../../../components/AppIcon";
import { EpisodeWorkspaceNavigation } from "./episode-workspace-navigation";
import type { WorkspaceMode, WorkspaceTab } from "./episode-types";

export function EpisodeWorkspaceLoading({ message, error = false, mode = "content", tabs, selectMode, swap, onRetry, modeControlsDisabled = false }: {
  message?: string;
  error?: boolean;
  mode?: WorkspaceMode;
  tabs: Array<[WorkspaceTab, string, AppIconName]>;
  selectMode: (mode: WorkspaceMode) => void;
  swap: () => void;
  onRetry?: () => void;
  modeControlsDisabled?: boolean;
}) {
  const { text } = useLanguage();
  const navRef = useRef<HTMLDivElement>(null);
  const status = message || text("正在打开单集工作台…", "Opening episode workspace…");

  return (
    <>
    <div
      className={`episode-workspace episode-workspace-loading${error ? " is-error" : ""}`}
      aria-busy={!error}
      aria-live="polite"
    >
      {!error ? <span className="episode-loading-sr">{text("加载中", "Loading")}</span> : null}
      <section className="episode-hero episode-loading-hero" aria-hidden="true">
        <div className="episode-identity">
          <div className="episode-loading-cover-column">
            <span className="episode-loading-block episode-loading-cover" />
            <div className="episode-navigation"><span><AppIcon name="chevron-first" size={16} />{text("上一集", "Prev")}</span><span>{text("下一集", "Next")}<AppIcon name="chevron-last" size={16} /></span></div>
          </div>
          <div className="episode-identity-copy episode-loading-copy">
            <span className="episode-loading-block episode-loading-meta" />
            <div className="episode-title-slot episode-loading-title-slot">
              <span className="episode-loading-block episode-loading-title" />
            </div>
            <span className="episode-loading-block episode-loading-byline" />
          </div>
        </div>
      </section>
      <div className="episode-primary-actions episode-loading-actions" aria-hidden="true" />
      <EpisodeWorkspaceNavigation stickyNavRef={navRef} visibleTabs={mode === "transcript" ? tabs.filter(([tab]) => tab !== "transcript") : tabs} effectiveWorkspaceTab="summary" activeWorkspaceMode={mode} selectWorkspaceTab={() => {}} selectWorkspaceMode={selectMode} modeControlsDisabled={modeControlsDisabled} loading />
      <section className="workspace-content workspace-content-summary episode-loading-content">
        {error ? <div className="episode-loading-status is-error" role="alert">{status}
          {onRetry ? <button className="settings-secondary-button" onClick={onRetry}>{text("重试读取", "Retry")}</button> : null}
        </div> : [0, 1, 2, 3].map(index => <span key={index} className={`episode-loading-block episode-loading-lead${index === 3 ? " is-short" : ""}`} aria-hidden="true" />)}
      </section>
    </div>
    {!error && mode !== "content" ? <aside className="workspace-side-panel"><button className="workspace-pane-swap" onClick={swap} aria-label={text("交换左右两栏", "Swap left and right panes")}><AppIcon name="arrow-left-right" size={18} /></button></aside> : null}
    </>
  );
}
