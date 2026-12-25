"use client";

import { useRef, useState } from "react";
import { AppIcon } from "../../../../components/AppIcon";
import { useLanguage } from "../../../../components/LanguageProvider";
import { ClipActionMenu } from "../../../../components/ClipActionMenu";
import { ClipCard } from "../../../../components/ClipCard";
import type { EpisodeClip, NamedList } from "./episode-types";
import { EpisodeClipActionsDialog } from "./episode-clip-actions-dialog";
import type { CreateClipList } from "./use-clip-action-lists";

type EpisodeIdentity = {
  id: number;
  title: string;
  podcastTitle: string;
  imageUrl?: string | null;
  publishedAt: string;
};

type Props = {
  clips: EpisodeClip[];
  episode: EpisodeIdentity;
  lists: NamedList[];
  excerptFor: (clip: EpisodeClip) => string;
  onDelete: (clip: EpisodeClip, signal?: AbortSignal) => Promise<void>;
  onExportAll: (format: "readwise" | "notion" | "markdown") => Promise<void>;
  onOpenLists: () => Promise<void>;
  onPlay: (clip: EpisodeClip) => void;
  onReviewAll: () => void;
  onSetList: (clip: EpisodeClip, list: NamedList | null) => Promise<void>;
  createList: CreateClipList;
};

export function EpisodeClips({ clips, episode, lists, excerptFor, onDelete, onExportAll, onOpenLists, onPlay, onReviewAll, onSetList, createList }: Props) {
  const { text } = useLanguage();
  const [activeClip, setActiveClip] = useState<EpisodeClip | null>(null);
  const moreTriggerRef = useRef<HTMLButtonElement | null>(null);
  function closeActions(restoreFocus = true) {
    setActiveClip(null);
    if (restoreFocus) window.requestAnimationFrame(() => moreTriggerRef.current?.focus());
  }

  if (!clips.length) {
    return <div className="episode-clips-empty" role="status">
      <AppIcon name="scissors" size={32} />
      <span>{text("还没有片段。可以从播放器或逐字稿创建。", "No clips yet. Create one from the player or transcript.")}</span>
    </div>;
  }

  return <>
    <div className="episode-clips-panel">
      <div className="episode-clips-toolbar">
        <span>{text(`${clips.length} 个片段已就绪`, `${clips.length} ready ${clips.length === 1 ? "clip" : "clips"}`)}</span>
        <div className="episode-clips-bulk-actions">
          <button type="button" className="episode-clips-review" onClick={onReviewAll}><AppIcon name="circle-play" size={16} />{text("全部复习", "Review All")}</button>
          <ClipActionMenu align="end" label={text("全部导出", "Export All")} trigger={<button type="button" className="episode-clips-export"><AppIcon name="download" size={16} />{text("全部导出", "Export All")}</button>} items={[
            { label: "Readwise", icon: "book-open", action: () => void onExportAll("readwise") },
            { label: "Notion", icon: "notebook", action: () => void onExportAll("notion") },
            { label: text("下载 Markdown", "Download Markdown"), icon: "file-down", action: () => void onExportAll("markdown") },
          ]} />
        </div>
      </div>

      <div className="episode-clips-list">
        {clips.map((clip) => <ClipCard key={clip.id} clip={clip} episode={episode} excerpt={excerptFor(clip)} onMore={(trigger) => {
          moreTriggerRef.current = trigger;
          setActiveClip(clip);
        }} />)}
      </div>
    </div>

    {activeClip ? <EpisodeClipActionsDialog
      clip={activeClip}
      episode={episode}
      lists={lists}
      text={text}
      onClose={() => closeActions()}
      onDelete={async signal => { await onDelete(activeClip, signal); if (!signal.aborted) closeActions(false); }}
      onOpenLists={onOpenLists}
      onPlay={() => { onPlay(activeClip); closeActions(false); }}
      onSetList={(list) => onSetList(activeClip, list)}
      createList={createList}
    /> : null}
  </>;
}
