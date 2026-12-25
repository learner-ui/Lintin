"use client";

import type { ComponentType, RefObject } from "react";
import type { ShellLinkProps } from "./ShellPlatform";
import { AppIcon } from "./AppIcon";
import { PlayerCover } from "./PlayerCover";
import type { PlayerEpisode } from "../features/player/player-types";
import { PlayerProgress } from "./PlayerProgress";
import coverStyles from "./compact-player-cover.module.css";

type TextResolver = (zh: string, en: string) => string;

type CompactPlayerSurfaceProps = {
  Link: ComponentType<ShellLinkProps>;
  compactCoverRef: RefObject<HTMLButtonElement | null>;
  compactQueueRef: RefObject<HTMLButtonElement | null>;
  compactTitleRef: RefObject<HTMLButtonElement | null>;
  current: PlayerEpisode;
  currentTime: number;
  duration: number;
  playing: boolean;
  text: TextResolver;
  onExpand: () => void;
  onOpenQueue: () => void;
  onOpenTranscript: () => boolean | void;
  onTogglePlay: () => void;
  onToggleVideo?: () => void;
  videoVisible?: boolean;
};

export function CompactPlayerSurface({
  Link,
  compactCoverRef,
  compactQueueRef,
  compactTitleRef,
  current,
  currentTime,
  duration,
  playing,
  text,
  onExpand,
  onOpenQueue,
  onOpenTranscript,
  onTogglePlay,
  onToggleVideo,
  videoVisible = true,
}: CompactPlayerSurfaceProps) {
  const clipHref = `/dashboard/episodes/${current.id}?tab=clips&t=${Math.floor(currentTime)}`;
  return <>
    <PlayerProgress
      ariaLabel={text("展开播放器并查看播放进度", "Expand player and inspect playback progress")}
      currentTime={currentTime}
      duration={duration}
      mode="compact"
      onExpand={onExpand}
    />
    <div className="compact-player-controls">
      <button
        ref={compactCoverRef}
        type="button"
        className="compact-player-cover"
        onClick={onTogglePlay}
        aria-label={playing ? text("暂停", "Pause") : text("播放", "Play")}
        title={playing ? text("暂停", "Pause") : text("播放", "Play")}
      >
        <PlayerCover key={current.id} current={current} className={`compact-player-cover-art ${coverStyles.art}${playing ? ` is-playing ${coverStyles.playing}` : ""}`} />
        <span className="compact-player-cover-icon">
          <AppIcon name={playing ? "pause" : "play"} size={16} fill="currentColor" />
        </span>
      </button>
      <button
        type="button"
        className="player-button compact-player-locate"
        onClick={() => onOpenTranscript()}
        aria-label={text("定位播放位置", "Locate playing position")}
        title={text("定位播放位置", "Locate playing position")}
      >
        <AppIcon name="locate" size={20} />
      </button>
      <button
        ref={compactTitleRef}
        type="button"
        className="compact-player-title"
        onClick={onExpand}
        aria-label={text("展开正在播放的单集", "Expand now playing episode")}
      >
        <span>{current.title}</span>
      </button>
      {onToggleVideo ? <button
        type="button"
        className={`player-button compact-player-video-toggle${videoVisible ? " active" : ""}`}
        onClick={onToggleVideo}
        aria-pressed={videoVisible}
        aria-label={videoVisible ? text("隐藏视频", "Hide video") : text("显示视频", "Show video")}
        title={text("切换视频画面", "Toggle video")}
      ><AppIcon name="tv-play" size={20} /></button> : null}
      <Link className="player-button compact-player-clip" href={clipHref} aria-label={text("剪辑", "Clip")} title={text("剪辑", "Clip")}>
        <AppIcon name="scissors" size={20} />
      </Link>
      <button
        ref={compactQueueRef}
        type="button"
        className="player-button compact-player-queue"
        onClick={onOpenQueue}
        aria-haspopup="dialog"
        aria-label={text("显示队列", "Show queue")}
        title={text("显示队列", "Show queue")}
      >
        <AppIcon name="list" size={20} />
      </button>
    </div>
  </>;
}
