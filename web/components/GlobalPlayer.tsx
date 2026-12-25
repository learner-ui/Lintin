"use client";

import type { ComponentType, RefObject } from "react";
import type { ShellLinkProps } from "./ShellPlatform";
import { timeLabel } from "../../packages/podcast-domain/src/time-label";
import { AppIcon } from "./AppIcon";
import { CompactPlayerSurface } from "./CompactPlayerSurface";
import { PlayerCover } from "./PlayerCover";
import { PlayerQueueAdditionFeedback } from "./PlayerQueueAdditionFeedback";
import type { PlayerQueueFeedback } from "../features/player/player-types";
import type { PlayerEpisode } from "../features/player/player-types";
import { PlayerProgress } from "./PlayerProgress";
import { YouTubePlayerFrame, type PlayerMediaCommand } from "./YouTubePlayerFrame";
import jumpStyles from "./player-jump-icon.module.css";

type TextResolver = (zh: string, en: string) => string;

type GlobalPlayerProps = {
  Link: ComponentType<ShellLinkProps>;
  collapseButtonRef: RefObject<HTMLButtonElement | null>;
  compactCoverRef: RefObject<HTMLButtonElement | null>;
  compactQueueRef: RefObject<HTMLButtonElement | null>;
  compactTitleRef: RefObject<HTMLButtonElement | null>;
  current: PlayerEpisode;
  currentTime: number;
  duration: number;
  expanded: boolean;
  playing: boolean;
  queueFeedback: PlayerQueueFeedback | null;
  settingsOpen: boolean;
  settingsTriggerRef: RefObject<HTMLButtonElement | null>;
  mediaCommand: PlayerMediaCommand | null;
  mediaSurfaceActive: boolean;
  workspaceMode: boolean;
  videoVisible: boolean;
  text: TextResolver;
  onCollapse: () => void;
  onExpand: (trigger: "cover" | "title") => void;
  onOpenQueue: () => void;
  onOpenSettings: () => void;
  onOpenTranscript: () => boolean | void;
  onSeek: (seconds: number) => void;
  onTogglePlay: () => void;
  onToggleVideo: () => void;
  onMediaTime: (seconds: number) => void;
  onMediaDuration: (seconds: number) => void;
  onMediaPlaying: (playing: boolean) => void;
  onMediaEnded: () => void;
};

type ExpandedPlayerSurfaceProps = {
  Link: ComponentType<ShellLinkProps>;
  ariaLabel: string;
  className: string;
  collapseButtonRef?: RefObject<HTMLButtonElement | null>;
  current: PlayerEpisode;
  currentTime: number;
  duration: number;
  playing: boolean;
  queueFeedback?: PlayerQueueFeedback | null;
  settingsOpen: boolean;
  settingsTriggerRef?: RefObject<HTMLButtonElement | null>;
  mediaCommand?: PlayerMediaCommand | null;
  mediaSurfaceActive?: boolean;
  text: TextResolver;
  onCollapse?: () => void;
  onOpenQueue: () => void;
  onOpenSettings: () => void;
  onOpenTranscript: () => boolean | void;
  onSeek: (seconds: number) => void;
  onTogglePlay: () => void;
  onMediaTime?: (seconds: number) => void;
  onMediaDuration?: (seconds: number) => void;
  onMediaPlaying?: (playing: boolean) => void;
  onMediaEnded?: () => void;
};

function QueueAdditionFeedback({ feedback }: { feedback?: PlayerQueueFeedback | null }) {
  return feedback ? <PlayerQueueAdditionFeedback key={feedback.id} feedback={feedback} /> : null;
}

function JumpIcon({ seconds, direction }: { seconds: 15 | 30; direction: "back" | "forward" }) {
  return (
    <span className={`${jumpStyles.jumpIcon} ${direction === "back" ? jumpStyles.jumpBack : jumpStyles.jumpForward}`} data-player-jump={direction} aria-hidden="true">
      <AppIcon name={direction === "back" ? "rotate-ccw" : "rotate-cw"} size={28} strokeWidth={1.5} />
      <small>{seconds}</small>
    </span>
  );
}

function openTranscriptFromSurface(onOpenTranscript: () => boolean | void) {
  onOpenTranscript();
}

type ExpandedPlayerControlsProps = Pick<
  ExpandedPlayerSurfaceProps,
  | "Link"
  | "current"
  | "currentTime"
  | "duration"
  | "playing"
  | "settingsOpen"
  | "settingsTriggerRef"
  | "text"
  | "onOpenQueue"
  | "onOpenSettings"
  | "onOpenTranscript"
  | "onSeek"
  | "onTogglePlay"
>;

function ExpandedPlayerControls({
  Link,
  current,
  currentTime,
  duration,
  playing,
  settingsOpen,
  settingsTriggerRef,
  text,
  onOpenQueue,
  onOpenSettings,
  onOpenTranscript,
  onSeek,
  onTogglePlay,
}: ExpandedPlayerControlsProps) {
  const clipHref = `/dashboard/episodes/${current.id}?tab=clips&t=${Math.floor(currentTime)}`;
  const episodeHref = `/dashboard/episodes/${current.id}`;
  const remaining = Math.max(0, duration - currentTime);
  return <>
    <PlayerProgress
      ariaLabel={text("播放进度", "Playback progress")}
      currentTime={currentTime}
      duration={duration}
      mode="expanded"
      onSeek={onSeek}
    />
    <div className="expanded-player-times">
      <span>{timeLabel(currentTime)}</span>
      <span>-{timeLabel(remaining)}</span>
    </div>
    <div className="expanded-player-actions">
      <div className="expanded-player-primary-controls">
        <button ref={settingsTriggerRef} type="button" className="player-button" onClick={onOpenSettings} aria-haspopup="dialog" aria-expanded={settingsOpen} aria-label={text("播放设置", "Playback settings")} title={text("播放设置", "Settings")}>
          <AppIcon name="settings" size={20} />
        </button>
        <button type="button" className="player-button" onClick={() => onSeek(currentTime - 15)} aria-label={text("后退 15 秒", "Back 15 seconds")} title={text("后退", "Backward")}>
          <JumpIcon seconds={15} direction="back" />
        </button>
        <button type="button" className="expanded-player-play" onClick={onTogglePlay} aria-label={playing ? text("暂停", "Pause") : text("播放", "Play")} title={text("播放或暂停", "Play/Pause")}>
          <span><AppIcon name={playing ? "pause" : "play"} size={24} fill="currentColor" /></span>
        </button>
        <button type="button" className="player-button" onClick={() => onSeek(currentTime + 30)} aria-label={text("前进 30 秒", "Forward 30 seconds")} title={text("前进", "Forward")}>
          <JumpIcon seconds={30} direction="forward" />
        </button>
        <Link className="player-button" href={clipHref} aria-label={text("剪辑", "Clip")} title={text("剪辑", "Clip")}>
          <AppIcon name="scissors" size={20} />
        </Link>
      </div>
      <div className="expanded-player-secondary-controls">
        <Link className="player-button" href={episodeHref}>
          <AppIcon name="door-open" size={16} />
          <span>{text("单集", "Episode")}</span>
        </Link>
        <button type="button" className="player-button" onClick={() => openTranscriptFromSurface(onOpenTranscript)}>
          <AppIcon name="locate" size={16} />
          <span>{text("逐字稿", "Transcript")}</span>
        </button>
        <button type="button" className="player-button" onClick={onOpenQueue} aria-haspopup="dialog">
          <AppIcon name="list" size={16} />
          <span>{text("队列", "Queue")}</span>
        </button>
      </div>
    </div>
  </>;
}

export function ExpandedPlayerSurface({
  Link,
  ariaLabel,
  className,
  collapseButtonRef,
  current,
  currentTime,
  duration,
  playing,
  queueFeedback = null,
  settingsOpen,
  settingsTriggerRef,
  mediaCommand = null,
  mediaSurfaceActive = true,
  text,
  onCollapse,
  onOpenQueue,
  onOpenSettings,
  onOpenTranscript,
  onSeek,
  onTogglePlay,
  onMediaTime = () => undefined,
  onMediaDuration = () => undefined,
  onMediaPlaying = () => undefined,
  onMediaEnded = () => undefined,
}: ExpandedPlayerSurfaceProps) {
  const youtubeVideoId = current.media?.kind === "youtube" ? current.media.youtubeVideoId : null;

  return (
    <section className={`${className} expanded-player-surface${youtubeVideoId ? " is-youtube" : ""}`} aria-label={ariaLabel}>
      <QueueAdditionFeedback feedback={queueFeedback} />
      {youtubeVideoId ? <>
        {onCollapse ? <div className="youtube-player-collapse-bar"><button
          ref={collapseButtonRef}
          type="button"
          className="collapse-player"
          onClick={onCollapse}
          aria-label={text("收起播放器", "Collapse player")}
          title={text("收起播放器", "Collapse player")}
        ><AppIcon name="chevron-down" size={16} /></button></div> : null}
        <div className="expanded-youtube-player">
          <YouTubePlayerFrame
            active={mediaSurfaceActive}
            videoId={youtubeVideoId}
            title={current.title}
            currentTime={currentTime}
            playing={playing}
            command={mediaCommand}
            sourceUrl={current.media?.sourceUrl}
            onCurrentTime={onMediaTime}
            onDuration={onMediaDuration}
            onPlayingChange={onMediaPlaying}
            onEnded={onMediaEnded}
          />
        </div>
        <div className="expanded-player-title">{current.title}</div>
      </> : <div className="expanded-player-summary">
        {onCollapse ? (
          <button
            ref={collapseButtonRef}
            type="button"
            className="collapse-player"
            onClick={onCollapse}
            aria-label={text("收起播放器", "Collapse player")}
            title={text("收起播放器", "Collapse player")}
          >
            <AppIcon name="chevron-down" size={16} />
          </button>
        ) : null}
        <div className="expanded-player-cover">
          <PlayerCover current={current} />
        </div>
        <div className="expanded-player-title">{current.title}</div>
      </div>}
      <ExpandedPlayerControls
        Link={Link}
        current={current}
        currentTime={currentTime}
        duration={duration}
        playing={playing}
        settingsOpen={settingsOpen}
        settingsTriggerRef={settingsTriggerRef}
        text={text}
        onOpenQueue={onOpenQueue}
        onOpenSettings={onOpenSettings}
        onOpenTranscript={onOpenTranscript}
        onSeek={onSeek}
        onTogglePlay={onTogglePlay}
      />
    </section>
  );
}

function YouTubeGlobalPlayer({
  Link,
  youtubeVideoId,
  collapseButtonRef,
  compactCoverRef,
  compactQueueRef,
  compactTitleRef,
  current,
  currentTime,
  duration,
  expanded,
  playing,
  queueFeedback,
  settingsOpen,
  settingsTriggerRef,
  mediaCommand,
  mediaSurfaceActive,
  workspaceMode,
  videoVisible,
  text,
  onCollapse,
  onExpand,
  onOpenQueue,
  onOpenSettings,
  onOpenTranscript,
  onSeek,
  onTogglePlay,
  onToggleVideo,
  onMediaTime,
  onMediaDuration,
  onMediaPlaying,
  onMediaEnded,
}: GlobalPlayerProps & { youtubeVideoId: string }) {
  const expandedSurface = expanded || workspaceMode;
  return (
    <section
      className={workspaceMode
        ? "workspace-player-card expanded-player-surface is-youtube stable-youtube-player stable-workspace-player"
        : `${expanded ? "expanded-player expanded-player-surface" : "global-player"} is-youtube`}
      aria-label={workspaceMode
        ? text("播放中心播放器", "Player center player")
        : expanded ? text("展开播放器", "Expanded player") : text("全局播放器", "Global player")}
      data-player-surface={workspaceMode ? "workspace" : expanded ? "expanded" : "compact"}
    >
      {!workspaceMode ? <QueueAdditionFeedback feedback={queueFeedback} /> : null}
      <div
        className={expandedSurface ? "expanded-youtube-player" : `compact-youtube-player${videoVisible ? "" : " is-hidden"}`}
        aria-hidden={!expandedSurface && !videoVisible}
      >
        <YouTubePlayerFrame
          active={mediaSurfaceActive}
          videoId={youtubeVideoId}
          title={current.title}
          currentTime={currentTime}
          playing={playing}
          command={mediaCommand}
          sourceUrl={current.media?.sourceUrl}
          onCurrentTime={onMediaTime}
          onDuration={onMediaDuration}
          onPlayingChange={onMediaPlaying}
          onEnded={onMediaEnded}
        />
      </div>
      {workspaceMode ? <>
        <div className="expanded-player-title">{current.title}</div>
        <ExpandedPlayerControls
          Link={Link}
          current={current}
          currentTime={currentTime}
          duration={duration}
          playing={playing}
          settingsOpen={settingsOpen}
          settingsTriggerRef={settingsTriggerRef}
          text={text}
          onOpenQueue={onOpenQueue}
          onOpenSettings={onOpenSettings}
          onOpenTranscript={onOpenTranscript}
          onSeek={onSeek}
          onTogglePlay={onTogglePlay}
        />
      </> : expanded ? <>
        <div className="youtube-player-collapse-bar"><button
          ref={collapseButtonRef}
          type="button"
          className="collapse-player"
          onClick={onCollapse}
          aria-label={text("收起播放器", "Collapse player")}
          title={text("收起播放器", "Collapse player")}
        ><AppIcon name="chevron-down" size={16} /></button></div>
        <div className="expanded-player-title">{current.title}</div>
        <ExpandedPlayerControls
          Link={Link}
          current={current}
          currentTime={currentTime}
          duration={duration}
          playing={playing}
          settingsOpen={settingsOpen}
          settingsTriggerRef={settingsTriggerRef}
          text={text}
          onOpenQueue={onOpenQueue}
          onOpenSettings={onOpenSettings}
          onOpenTranscript={onOpenTranscript}
          onSeek={onSeek}
          onTogglePlay={onTogglePlay}
        />
      </> : <CompactPlayerSurface
        Link={Link}
        compactCoverRef={compactCoverRef}
        compactQueueRef={compactQueueRef}
        compactTitleRef={compactTitleRef}
        current={current}
        currentTime={currentTime}
        duration={duration}
        playing={playing}
        text={text}
        onExpand={() => onExpand("title")}
        onOpenQueue={onOpenQueue}
        onOpenTranscript={onOpenTranscript}
        onTogglePlay={onTogglePlay}
        onToggleVideo={onToggleVideo}
        videoVisible={videoVisible}
      />}
    </section>
  );
}

export function GlobalPlayer(props: GlobalPlayerProps) {
  const {
  Link,
  collapseButtonRef,
  compactCoverRef,
  compactQueueRef,
  compactTitleRef,
  current,
  currentTime,
  duration,
  expanded,
  playing,
  queueFeedback,
  settingsOpen,
  settingsTriggerRef,
  mediaCommand,
  mediaSurfaceActive,
  text,
  onCollapse,
  onExpand,
  onOpenQueue,
  onOpenSettings,
  onOpenTranscript,
  onSeek,
  onTogglePlay,
  onMediaTime,
  onMediaDuration,
  onMediaPlaying,
  onMediaEnded,
  } = props;
  const youtubeVideoId = current.media?.kind === "youtube" ? current.media.youtubeVideoId : null;

  if (youtubeVideoId) {
    return <YouTubeGlobalPlayer {...props} youtubeVideoId={youtubeVideoId} />;
  }

  if (!expanded && !props.workspaceMode) {
    return (
      <section className="global-player" aria-label={text("全局播放器", "Global player")}>
        {!props.workspaceMode ? <QueueAdditionFeedback feedback={queueFeedback} /> : null}
        <CompactPlayerSurface
          Link={Link}
          compactCoverRef={compactCoverRef}
          compactQueueRef={compactQueueRef}
          compactTitleRef={compactTitleRef}
          current={current}
          currentTime={currentTime}
          duration={duration}
          playing={playing}
          text={text}
          onExpand={() => onExpand("title")}
          onOpenQueue={onOpenQueue}
          onOpenTranscript={onOpenTranscript}
          onTogglePlay={onTogglePlay}
        />
      </section>
    );
  }

  return <ExpandedPlayerSurface
    Link={Link}
    ariaLabel={props.workspaceMode ? text("播放中心播放器", "Player center player") : text("展开播放器", "Expanded player")}
    className={props.workspaceMode ? "workspace-player-card stable-workspace-player" : "expanded-player"}
    collapseButtonRef={collapseButtonRef}
    current={current}
    currentTime={currentTime}
    duration={duration}
    playing={playing}
    queueFeedback={props.workspaceMode ? null : queueFeedback}
    settingsOpen={settingsOpen}
    settingsTriggerRef={settingsTriggerRef}
    mediaCommand={mediaCommand}
    mediaSurfaceActive={mediaSurfaceActive}
    text={text}
    onCollapse={props.workspaceMode ? undefined : onCollapse}
    onOpenQueue={onOpenQueue}
    onOpenSettings={onOpenSettings}
    onOpenTranscript={onOpenTranscript}
    onSeek={onSeek}
    onTogglePlay={onTogglePlay}
    onMediaTime={onMediaTime}
    onMediaDuration={onMediaDuration}
    onMediaPlaying={onMediaPlaying}
    onMediaEnded={onMediaEnded}
  />;
}
