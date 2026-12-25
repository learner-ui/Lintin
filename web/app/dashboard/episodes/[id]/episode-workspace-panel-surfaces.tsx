"use client";

import type { ReactNode } from "react";
import { AppIcon } from "../../../../components/AppIcon";
import { useLanguage } from "../../../../components/LanguageProvider";

export function WorkspaceTranscriptPanelSurface({ close, swap, children }: {
  close: () => void; swap: () => void; children: ReactNode;
}) {
  const { text } = useLanguage();
  return <aside className="workspace-side-panel" aria-label={text("逐字稿侧栏", "Transcript side panel")}>
    <button className="workspace-pane-swap" onClick={swap}
      aria-label={text("交换左右两栏", "Swap left and right panes")} title={text("交换左右两栏", "Swap left and right panes")}>
      <AppIcon name="arrow-left-right" size={18} strokeWidth={1.8} />
    </button>
    <section className="workspace-pane-card">
      <header className="workspace-pane-heading">
        <h2><AppIcon name="captions" size={17} />{text("逐字稿", "Transcript")}</h2>
        <button onClick={close} aria-label={text("关闭逐字稿侧栏", "Close transcript panel")}><AppIcon name="x" size={18} /></button>
      </header>
      <div className="workspace-pane-scroll">{children}</div>
    </section>
  </aside>;
}

export function WorkspacePlayerPanelSurface({ swap, children }: { swap: () => void; children?: ReactNode }) {
  const { text } = useLanguage();
  return <aside className="workspace-side-panel player-workspace-panel" aria-label={text("播放中心", "Player center")}>
    <button className="workspace-pane-swap" onClick={swap}
      aria-label={text("交换左右两栏", "Swap left and right panes")} title={text("交换左右两栏", "Swap left and right panes")}>
      <AppIcon name="arrow-left-right" size={18} strokeWidth={1.8} />
    </button>
    {children}
  </aside>;
}
