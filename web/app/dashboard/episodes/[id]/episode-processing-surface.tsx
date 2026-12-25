"use client";
import { AppIcon } from "../../../../components/AppIcon";
import { ProcessingOrbit } from "../../../../components/ProcessingOrbit";

export type EpisodeProgressPresentation = {
  running: boolean;
  label: string;
  message: string;
  progress: number | null;
  progressText: string;
};

type Props = {
  progress?: EpisodeProgressPresentation;
  completing?: boolean;
  message: string;
  actionLabel: string;
  onAction: (trigger: HTMLButtonElement) => void;
  disabled?: boolean;
  text: (zh: string, en: string) => string;
};

/** Original Episode processing UI; progress=null means no measurable percentage is available. */
export function EpisodeProcessingSurface({ progress, completing, message, actionLabel, onAction, disabled, text }: Props) {
  return <section className={progress ? "episode-unprocessed-cta is-processing" : "episode-unprocessed-cta"} aria-label={text("处理状态", "Processing status")}>
    {progress ? <EpisodeProgressSurface {...progress} /> : completing ? <>
      <p role="status">{message}</p>
      <button type="button" onClick={event => onAction(event.currentTarget)}>{actionLabel}</button>
    </> : <>
      <AppIcon className="episode-unprocessed-icon" name="circle-slash" size={32} />
      <p>{message}</p>
      <button type="button" disabled={disabled} onClick={event => onAction(event.currentTarget)}><AppIcon name="bot" size={16} />{actionLabel}</button>
    </>}
  </section>;
}

function EpisodeProgressSurface({ running, label, message, progress, progressText }: EpisodeProgressPresentation) {
  return <div className={`episode-unprocessed-progress ${running ? "is-running" : "is-pending"}`}>
    <ProcessingOrbit className="episode-ai-loading" />
    <div className="episode-unprocessed-progress-copy">
      <p role="status">{message}</p>
      {running && progress !== null ? <>
        <p className="episode-unprocessed-progress-value">{progressText}</p>
        <div className="episode-unprocessed-progress-track" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} aria-valuetext={progressText}>
          <span style={{ transform: `translateX(-${100 - progress}%)` }} />
        </div>
      </> : null}
    </div>
  </div>;
}
