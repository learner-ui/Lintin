"use client";

import { useMemo, useRef, useState, type KeyboardEventHandler, type PointerEvent } from "react";
import { timeLabel } from "../../packages/podcast-domain/src/time-label";

type PlayerProgressProps = {
  ariaLabel: string;
  currentTime: number;
  duration: number;
  mode: "compact" | "expanded";
  onExpand?: () => void;
  onSeek?: (seconds: number) => void;
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
};

function percent(value: number, duration: number) {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return Math.min(100, Math.max(0, (value / duration) * 100));
}

export function PlayerProgress({
  ariaLabel,
  currentTime,
  duration,
  mode,
  onExpand,
  onSeek,
  onKeyDown,
}: PlayerProgressProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const [previewTime, setPreviewTime] = useState<number | null>(null);
  const [previewVisible, setPreviewVisible] = useState(false);
  const playedPercent = useMemo(() => percent(currentTime, duration), [currentTime, duration]);
  const previewPercent = previewTime == null ? playedPercent : percent(previewTime, duration);

  function updatePreview(event: PointerEvent<HTMLElement>) {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || duration <= 0) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    setPreviewTime(ratio * duration);
    setPreviewVisible(true);
  }

  const track = (
    <div ref={trackRef} className="player-progress-track" aria-hidden="true">
      <span className="player-progress-fill" style={{ width: `${playedPercent}%` }} />
      {mode === "expanded" ? (
        <span
          className={`player-progress-preview${previewVisible && previewTime != null ? " is-visible" : ""}`}
          style={{ left: `${previewPercent}%` }}
        >
          <span>{timeLabel(previewTime ?? currentTime)}</span>
          <i />
        </span>
      ) : null}
    </div>
  );

  if (mode === "compact") {
    return (
      <button
        type="button"
        className="compact-player-progress"
        onClick={onExpand}
        aria-label={ariaLabel}
      >
        {track}
      </button>
    );
  }

  return (
    <div
      className={`expanded-player-progress${dragging ? " is-dragging" : ""}`}
      onPointerMove={updatePreview}
      onPointerLeave={() => {
        if (!dragging) setPreviewVisible(false);
      }}
    >
      {track}
      <input
        type="range"
        onKeyDown={onKeyDown}
        min="0"
        max={Math.max(1, duration)}
        step="0.1"
        value={Math.min(currentTime, Math.max(1, duration))}
        aria-label={ariaLabel}
        aria-valuetext={`${timeLabel(currentTime)} / ${timeLabel(duration)}`}
        onChange={(event) => onSeek?.(Number(event.target.value))}
        onPointerDown={(event) => {
          setDragging(true);
          updatePreview(event);
        }}
        onPointerUp={(event) => {
          updatePreview(event);
          setDragging(false);
        }}
        onPointerCancel={() => {
          setDragging(false);
          setPreviewVisible(false);
          setPreviewTime(null);
        }}
      />
    </div>
  );
}
