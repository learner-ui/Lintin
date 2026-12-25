"use client";

import { useBackdropDismiss } from "./use-backdrop-dismiss";

import { createPortal } from "react-dom";
import { useEffect, useRef, type CSSProperties } from "react";
import type { PlayerSettingsPresence } from "../features/player/use-player-overlays";
import { AppIcon } from "./AppIcon";
import styles from "./player-settings-error.module.css";

export type { PlayerSettingsPresence } from "../features/player/use-player-overlays";

type TextResolver = (zh: string, en: string) => string;

type PlayerSettingsDialogProps = {
  error?: string | null;
  presence: PlayerSettingsPresence;
  label?: string;
  variant?: "clip";
  rate: number;
  text: TextResolver;
  volume: number;
  onClose: () => void;
  onRateChange: (rate: number) => void;
  onVolumeChange: (volume: number) => void;
};

const RATE_PRESETS = [.5, 1, 1.5, 2, 2.5, 3, 3.5];
const VOLUME_PRESETS = [0, .25, .5, .75, 1];

function sliderStyle(value: number, min: number, max: number) {
  return { "--player-slider-fill": `${((value - min) / (max - min)) * 100}%` } as CSSProperties;
}

export function PlayerSettingsDialog({
  error,
  presence,
  label,
  variant,
  rate,
  text,
  volume,
  onClose,
  onRateChange,
  onVolumeChange,
}: PlayerSettingsDialogProps) {
  const backdropDismiss = useBackdropDismiss(onClose, presence === "open");
  const dialogRef = useRef<HTMLDivElement>(null);
  const firstPresetRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (presence === "unmounted") return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [presence]);

  useEffect(() => {
    if (presence !== "open") return;
    dialogRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = [...dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])')];
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, presence]);

  if (presence === "unmounted" || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="player-settings-layer"
      data-state={presence}
      {...backdropDismiss}
    >
      <div
        ref={dialogRef}
        className={`player-settings-dialog${variant === "clip" ? " clip-review-settings" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        aria-labelledby={label ? undefined : "player-settings-title"}
        aria-hidden={presence === "closed"}
        tabIndex={-1}
        data-state={presence}
      >
        <div className="player-settings-group">
          <div className="player-settings-heading">
            <span><AppIcon name="gauge" size={16} /><strong id="player-settings-title">{text("播放速度", "Playback Speed")}</strong></span>
            <output>{rate}x</output>
          </div>
          <div className="player-settings-presets is-rate" aria-label={text("播放速度预设", "Playback speed presets")}>
            {RATE_PRESETS.map((item, index) => (
              <button ref={index === 0 ? firstPresetRef : undefined} type="button" key={item} style={variant === "clip" ? { left: `${index / (RATE_PRESETS.length - 1) * 100}%` } : undefined} onClick={() => onRateChange(item)} aria-pressed={rate === item}>{item}x</button>
            ))}
          </div>
          <input
            className="player-settings-slider"
            style={sliderStyle(rate, .5, 3.5)}
            type="range"
            min=".5"
            max="3.5"
            step=".25"
            value={rate}
            onChange={(event) => onRateChange(Number(event.target.value))}
            aria-label={text("播放速度", "Playback speed")}
          />
        </div>

        <div className="player-settings-group">
          <div className="player-settings-heading">
            <span><AppIcon name="volume" size={16} /><strong>{text("音量", "Volume")}</strong></span>
            <output>{Math.round(volume * 100)}%</output>
          </div>
          <div className="player-settings-presets is-volume" aria-label={text("音量预设", "Volume presets")}>
            {VOLUME_PRESETS.map((item, index) => (
              <button type="button" key={item} style={variant === "clip" ? { left: `${index / (VOLUME_PRESETS.length - 1) * 100}%` } : undefined} onClick={() => onVolumeChange(item)} aria-pressed={volume === item}>{item * 100}%</button>
            ))}
          </div>
          <input
            className="player-settings-slider"
            style={sliderStyle(volume, 0, 1)}
            type="range"
            min="0"
            max="1"
            step=".01"
            value={volume}
            onChange={(event) => onVolumeChange(Number(event.target.value))}
            aria-label={text("音量", "Volume")}
          />
        </div>

        {error ? <p className={styles.error} role="alert">{error}</p> : null}
        <button type="button" className="player-settings-ok" onClick={onClose}>{text("确定", "OK")}</button>
      </div>
    </div>,
    document.body,
  );
}
