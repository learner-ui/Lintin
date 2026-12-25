// eslint-disable-next-line @typescript-eslint/ban-ts-comment -- Shared Web/Mobile configs differ; suppress only the Node-compatible import extension.
// @ts-ignore -- Node tests need .ts; Web and Mobile differ on allowImportingTsExtensions.
import { catalogOpenHref } from "../../../../packages/podcast-domain/src/content-search-core.ts";
// eslint-disable-next-line @typescript-eslint/ban-ts-comment -- Same Node-compatible import extension as above.
// @ts-ignore -- Node tests need .ts; Web and Mobile differ on allowImportingTsExtensions.
import { isGuideEpisode, type AskSource, type GuideEpisode } from "./ask-types.ts";

/**
 * The guide's cited episodes in first-cited order. `number` is the candidate's index in the run;
 * `label` renumbers them 1…n, since the other candidates are never shown.
 */
export function citedGuideEpisodes(answer: string, citations: AskSource[]) {
  const cited: Array<{ episode: GuideEpisode; number: number; label: number }> = [];
  const seen = new Set<number>();
  for (const match of answer.matchAll(/\[((?:\d+\s*,\s*)*\d+)\]/g)) {
    for (const number of match[1].split(",").map((value) => Number(value.trim()))) {
      const episode = citations[number - 1];
      if (seen.has(number) || !episode || !isGuideEpisode(episode)) continue;
      seen.add(number);
      cited.push({ episode, number, label: cited.length + 1 });
    }
  }
  return cited;
}

export function guideEpisodeHref(episode: GuideEpisode) {
  if (episode.episode_id != null) return `/dashboard/episodes/${episode.episode_id}`;
  return episode.apple
    ? catalogOpenHref("episode", episode.apple.collection_id, episode.apple.track_id, episode.apple.country)
    : "/dashboard/search";
}
