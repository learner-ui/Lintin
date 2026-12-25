// @ts-ignore -- Node's strip-types tests require .ts; Web and mobile bundlers resolve it.
import { coverSource } from "./cover-source.ts";

/** Episode metadata uses the same compact units in every interface language. */
export function durationLabel(value?: number | null): string {
  if (!Number.isFinite(value) || Number(value) <= 0) return "--";
  const minutes = Math.max(1, Math.floor(Math.round(Number(value)) / 60));
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h${minutes % 60}m` : `${minutes}m`;
}

export function episodeCoverUrl(episode: { episode_image_url?: string | null; podcast_image_url?: string | null }): string | undefined {
  return coverSource(episode.episode_image_url || episode.podcast_image_url);
}
