"use client";
import type { RefObject, ReactNode } from "react";
import { AppIcon, type AppIconName } from "../../../../components/AppIcon";
import { useLanguage } from "../../../../components/LanguageProvider";
import type { WorkspaceTab, WorkspaceMode } from "./episode-types";

type EpisodeWorkspaceNavigationProps = {
  stickyNavRef: RefObject<HTMLDivElement | null>;
  visibleTabs: Array<[WorkspaceTab, string, AppIconName]>;
  effectiveWorkspaceTab: WorkspaceTab;
  activeWorkspaceMode: WorkspaceMode;
  selectWorkspaceTab: (value: WorkspaceTab) => void;
  selectWorkspaceMode: (value: WorkspaceMode) => void;
  loading?: boolean;
  singleColumnOnly?: boolean;
  modeControlsDisabled?: boolean;
};

export function EpisodeWorkspaceNavigation({ stickyNavRef, visibleTabs, effectiveWorkspaceTab, activeWorkspaceMode, selectWorkspaceTab, selectWorkspaceMode, loading = false, singleColumnOnly = false, modeControlsDisabled = false }: EpisodeWorkspaceNavigationProps) {
  return <div ref={stickyNavRef} className={`episode-sticky-nav${loading ? " episode-loading-tabs" : ""}`}>
    <div className="workspace-navigation-row">
      <div className="workspace-tabs" role="tablist" aria-label="单集内容">
        {visibleTabs.map(([value, label, icon]) => <button key={value} disabled={loading} className={effectiveWorkspaceTab === value ? "active" : ""} role="tab" aria-selected={effectiveWorkspaceTab === value} onClick={() => selectWorkspaceTab(value)}><AppIcon name={icon} size={20} />{label}{effectiveWorkspaceTab === value ? <span className="workspace-tab-indicator" aria-hidden="true" /> : null}</button>)}
      </div>
      {!singleColumnOnly ? <WorkspaceViewControls mode={activeWorkspaceMode} selectMode={selectWorkspaceMode} disabled={modeControlsDisabled} /> : null}
    </div>
  </div>;
}

function WorkspaceViewControls({ mode, selectMode, disabled = false }: { mode: WorkspaceMode; selectMode: (value: WorkspaceMode) => void; disabled?: boolean }) {
  const { text } = useLanguage();
  const controls: Array<[WorkspaceMode, string, ReactNode]> = [
    ["content", text("普通单栏", "Single column"), <svg key="content" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M7 8h10M7 12h10M7 16h10" /></svg>],
    ["transcript", text("逐字稿双栏", "Transcript split view"), <AppIcon key="transcript" name="columns" size={16} strokeWidth={1.8} />],
    ["player", text("播放中心双栏", "Player split view"), <svg key="player" viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2" /><path d="m10 8 5 3-5 3zM7 21h10" /></svg>],
  ];
  return <div className="workspace-view-controls" role="group" aria-label={text("阅读布局", "Reading layout")}>
    {controls.map(([value, label, icon]) => <button key={value} disabled={disabled} className={mode === value ? "active" : ""} aria-pressed={mode === value} aria-label={label} title={label} onClick={() => selectMode(value)}>{icon}</button>)}
  </div>;
}
