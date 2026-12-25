type PlaybackFacts = {
  duration_seconds?: number | null;
  play_position_seconds?: number;
};

/** Read/completed is deliberately not an input: reading does not prove listening. */
export function libraryPlaybackStatus(episode: PlaybackFacts, live?: { position: number; duration: number }) {
  const positive = (value: number | null | undefined) => Number.isFinite(value) && Number(value) > 0 ? Number(value) : 0;
  const duration = positive(live?.duration) || positive(episode.duration_seconds);
  const position = positive(live ? live.position : episode.play_position_seconds);
  const progress = duration ? Math.min(1, position / duration) : 0;
  return { progress, started: position > 0, finished: duration > 0 && progress === 1 };
}
