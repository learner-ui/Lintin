"use client";

import { useEffect, useRef, useState } from "react";
import { timeLabel } from "../../packages/podcast-domain/src/time-label";
import { PlayerSettingsDialog } from "./PlayerSettingsDialog";
import { useTimedPresence } from "./use-timed-presence";
import { PlayerProgress } from "./PlayerProgress";
import "./clip-review-player.css";
import { AppIcon } from "./AppIcon";
import type { ClipReviewItem } from "../features/player/player-types";

type ClipReviewState = {
  items: ClipReviewItem[];
  index: number;
  autoplayNext: boolean;
};

type Props = {
  currentTime: number;
  duration: number;
  playing: boolean;
  rate: number;
  review: ClipReviewState;
  text: (zh: string, en: string) => string;
  volume: number;
  onEnd: () => void;
  onMove: (index: number) => void;
  onRateChange: (rate: number) => void;
  onSeek: (seconds: number) => void;
  onToggleAutoplay: () => void;
  onTogglePlay: () => void;
  onVolumeChange: (volume: number) => void;
};

export function ClipReviewPlayer({
  currentTime,
  duration,
  playing,
  rate,
  review,
  text,
  volume,
  onEnd,
  onMove,
  onRateChange,
  onSeek,
  onToggleAutoplay,
  onTogglePlay,
  onVolumeChange,
}: Props) {
  const expandRef = useRef<HTMLButtonElement>(null);
  const minimizeRef = useRef<HTMLButtonElement>(null);
  const settingsReturnFocus = useRef(false);
  const settingsTriggerRef = useRef<HTMLButtonElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const clock = (seconds: number) => timeLabel(seconds).padStart(5, "0");
  const [contextOpen, setContextOpen] = useState(false);
  const settings = useTimedPresence(200);
  const settingsOpen = settings.isOpen;
  const item = review.items[review.index];

  useEffect(() => {
    if (collapsed) window.requestAnimationFrame(() => expandRef.current?.focus());
  }, [collapsed]);

  useEffect(() => {
    if (settings.state === "unmounted" && settingsReturnFocus.current) {
      settingsReturnFocus.current = false;
      settingsTriggerRef.current?.focus();
    }
  }, [settings.state]);

  function closeSettings() {
    settingsReturnFocus.current = true;
    settings.close();
  }

  function expand() {
    setCollapsed(false);
    window.requestAnimationFrame(() => minimizeRef.current?.focus());
  }

  function minimize() {
    setContextOpen(false);
    settings.close();
    // Switch surfaces in the same commit; waiting for a fade delays the mini controls.
    setCollapsed(true);
  }

  if (collapsed) {
    return <div className="clip-review-collapsed">
      <button ref={expandRef} className="clip-review-expand" type="button" onClick={expand} aria-label={text("展开片段播放器", "Expand Clip player")} />
      <div className="clip-review-mini-heading"><span>{text("片段复习", "Clip Review")}</span><span className={review.autoplayNext ? "is-on" : ""}><i />{text("自动", "Auto")}</span></div>
      <div className="clip-review-mini-copy">
        <span className="clip-review-collapsed-cover">{item.imageUrl ? <img src={item.imageUrl} alt="" /> : <AppIcon name="scissors" size={20} />}<AppIcon name={playing ? "pause" : "play"} size={16} fill="currentColor" /></span>
        <span><strong>{item.title}</strong><small>{item.episodeTitle}</small></span>
      </div>
      <div className="clip-review-mini-time"><span>{clock(currentTime)}/{clock(duration)}</span><span>{review.index + 1} of {review.items.length}</span></div>
      <div className="clip-review-mini-controls">
        <button type="button" disabled={review.index === 0} onClick={() => onMove(review.index - 1)} aria-label={text("上一个片段", "Previous Clip")}><AppIcon name="chevron-left" size={16} /></button>
        <button type="button" onClick={onTogglePlay} aria-label={playing ? text("暂停片段", "Pause Clip") : text("播放片段", "Play Clip")}><AppIcon name={playing ? "pause" : "play"} size={16} fill="currentColor" /></button>
        <button type="button" disabled={review.index === review.items.length - 1} onClick={() => onMove(review.index + 1)} aria-label={text("下一个片段", "Next Clip")}><AppIcon name="chevron-right" size={16} /></button>
      </div>
    </div>;
  }

  return <>
  <section className="clip-review-player" aria-label={text("片段复习", "Clip Review")}>
    {contextOpen ? <header className="clip-review-context-heading">
      <button type="button" onClick={() => setContextOpen(false)}><AppIcon name="chevron-left" size={16} />{text("返回正在播放", "Back to Now Playing")}</button>
      <button type="button" onClick={minimize} aria-label={text("最小化播放器", "Minimize Player")}><AppIcon name="minimize" size={16} /></button>
    </header> : <header className="clip-review-heading">
      <div><strong>{text("片段复习", "Clip Review")}</strong><span>{item.episodeTitle}</span></div>
      <button ref={minimizeRef} type="button" onClick={minimize} aria-label={text("最小化播放器", "Minimize Player")} title={text("最小化播放器", "Minimize Player")}><AppIcon name="minimize" size={16} /></button>
    </header>}

    {contextOpen ? <div className="clip-review-context">
      <strong>{text(`${review.items.length} 个片段`, `${review.items.length} Clips`)}</strong>
      <div className="clip-review-context-list">
        {review.items.map((clip, index) => <button type="button" className={index === review.index ? "is-active" : ""} onClick={() => { onMove(index); setContextOpen(false); }} key={clip.id}>
          <span>{index + 1}</span><span><strong>{clip.title}</strong><small>{clip.episodeTitle}</small></span>
        </button>)}
      </div>
    </div> : <div className="clip-review-body">
      <div className="clip-review-cover-wrap">
        {item.imageUrl ? <img src={item.imageUrl} alt="" /> : <span className="clip-review-cover"><AppIcon name="scissors" size={24} /></span>}
      </div>
      <div className="clip-review-copy"><strong>{item.title}</strong><span>{item.episodeTitle}</span><small>{item.podcastTitle}</small></div>
      <div className="clip-review-progress">
        <div className="clip-review-seek"><PlayerProgress mode="expanded" currentTime={currentTime} duration={duration} onKeyDown={event => {
    // The global episode hotkeys must not steal the independent clip slider.
    if (event.target instanceof HTMLInputElement && event.target.type === "range" && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)) event.stopPropagation();
  }} onSeek={onSeek} ariaLabel={text("片段播放进度", "Clip progress")} /></div>
        <div className="clip-review-time"><span>{clock(currentTime)}</span><span>-{clock(Math.max(0, duration - currentTime))}</span></div>
      </div>
      <div className="clip-review-controls">
        <button ref={settingsTriggerRef} type="button" aria-haspopup="dialog" aria-expanded={settingsOpen} onClick={settings.open} aria-label={text("播放设置", "Playback Settings")} title={text("播放设置", "Playback Settings")}><AppIcon name="settings" size={20} /></button>
        <button type="button" disabled={review.index === 0} onClick={() => onMove(review.index - 1)} aria-label={text("上一个片段", "Previous Clip")} title={text("上一个片段", "Previous Clip")}><AppIcon name="chevron-left" size={24} /></button>
        <button type="button" className="clip-review-play" onClick={onTogglePlay} aria-label={playing ? text("暂停片段", "Pause Clip") : text("播放片段", "Play Clip")} title={text("播放或暂停片段", "Play or pause Clip")}><AppIcon name={playing ? "pause" : "play"} size={20} fill="currentColor" /></button>
        <button type="button" disabled={review.index === review.items.length - 1} onClick={() => onMove(review.index + 1)} aria-label={text("下一个片段", "Next Clip")} title={text("下一个片段", "Next Clip")}><AppIcon name="chevron-right" size={24} /></button>
        <button type="button" onClick={() => setContextOpen(true)} aria-label={text("片段播放列表", "Clip Playback Context")} title={text("片段播放列表", "Clip Playback Context")}><AppIcon name="list-music" size={20} /></button>
      </div>
      <div className="clip-review-autoplay"><span>{text("自动播放下一段", "Autoplay Next")}</span><button type="button" role="switch" aria-checked={review.autoplayNext} onClick={onToggleAutoplay}><span /></button></div>
    </div>}

    <footer className="clip-review-footer"><span>{review.index + 1} of {review.items.length}</span><button type="button" onClick={onEnd}><AppIcon name="x" size={16} />{text("结束片段复习", "End Clip Review")}</button></footer>

  </section>

    <PlayerSettingsDialog variant="clip" presence={settings.state} label={text("播放设置", "Playback Settings")} rate={rate} volume={volume} text={text} onClose={closeSettings} onRateChange={onRateChange} onVolumeChange={onVolumeChange} />

  </>;
}
