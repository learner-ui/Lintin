"use client";

import Avatar from "boring-avatars";
import { AppIcon } from "../../../../../components/AppIcon";
import { useLanguage } from "../../../../../components/LanguageProvider";
import { timeLabel } from "../../../../../../packages/podcast-domain/src/time-label";
import { SPEAKER_AVATAR_COLORS } from "./transcript-speakers";

export function transcriptTimeLabel(value: number) {
  const label = timeLabel(value);
  return label.split(":").length === 2 ? label.padStart(5, "0") : label;
}

/** Shared product UI; callers own playback and source identity. */
export function TranscriptTurnHeader({ startsSpeakerTurn, speaker, speakerLabel, startSeconds, onPlay }: {
  startsSpeakerTurn: boolean; speaker?: string | null; speakerLabel: string; startSeconds: number; onPlay: () => void;
}) {
  const { text } = useLanguage();
  return <header className={`transcript-turn-header${startsSpeakerTurn ? " has-speaker" : ""}`}>
    {!startsSpeakerTurn ? <i className="transcript-turn-time-line" aria-hidden="true" /> : null}
    <button className="transcript-turn-time" onClick={onPlay} aria-label={text(`从 ${transcriptTimeLabel(startSeconds)} 播放`, `Play from ${transcriptTimeLabel(startSeconds)}`)}>
      <span className="transcript-turn-time-label"><AppIcon name="play" size={12} />{transcriptTimeLabel(startSeconds)}</span>
    </button>
    {startsSpeakerTurn ? <div className="transcript-speaker-heading" data-transcript-speaker={speaker || ""}><span className="transcript-speaker-avatar" aria-hidden="true"><Avatar name={speakerLabel} variant="beam" size={40} colors={SPEAKER_AVATAR_COLORS} /></span><strong className="transcript-speaker-name">{speakerLabel}</strong></div> : null}
  </header>;
}
