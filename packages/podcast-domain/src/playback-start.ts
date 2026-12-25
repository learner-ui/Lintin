export function resolveEpisodePlaybackStart(
  startSeconds: number,
  durationSeconds?: number | null,
): number {
  const requested = Number.isFinite(startSeconds)
    ? Math.max(0, startSeconds)
    : 0;
  const knownDuration =
    typeof durationSeconds === "number" &&
    Number.isFinite(durationSeconds) &&
    durationSeconds > 0
      ? durationSeconds
      : null;

  // Persisted media clocks can be slightly longer than rounded feed metadata.
  return knownDuration !== null && requested >= knownDuration ? 0 : requested;
}
