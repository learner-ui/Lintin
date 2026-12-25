/** Pure, deterministic ranking and de-duplication for global content search. */

export type SearchEpisode = {
  id: number;
  podcast_id: number;
  title: string;
  published_at?: string | null;
  description?: string | null;
  match_excerpt?: string | null;
  duration_seconds?: number | null;
  podcast_title: string;
  podcast_image_url?: string | null;
  completed: number;
  transcript_status: string;
};

export type SearchPodcast = {
  id: number;
  title: string;
  author?: string | null;
  description?: string | null;
  image_url?: string | null;
  episode_count: number;
  latest_published_at?: string | null;
  /** Average plays per episode from the public xyzrank list; null when not listed. */
  popularity?: number | null;
};

export type DirectoryPodcast = {
  country?: string;
  source_storefronts?: string[];
  collection_id: string;
  podcast_id?: number | null;
  title: string;
  author?: string | null;
  description?: string | null;
  image_url?: string | null;
  feed_url?: string | null;
  apple_url?: string | null;
  genre?: string | null;
  episode_count?: number | null;
  latest_published_at?: string | null;
  popularity?: number | null;
};

export type DirectoryEpisode = {
  country?: string;
  source_storefronts?: string[];
  track_id: string;
  collection_id: string;
  episode_id?: number | null;
  podcast_id?: number | null;
  title: string;
  podcast_title: string;
  published_at?: string | null;
  description?: string | null;
  duration_seconds?: number | null;
  image_url?: string | null;
  apple_url?: string | null;
  enclosure_url?: string | null;
  feed_url?: string | null;
  podcast_apple_url?: string | null;
  source_provider: "apple";
  catalog_status: "directory";
};

export type SearchPayload = {
  query: string;
  episodes: SearchEpisode[];
  podcasts: SearchPodcast[];
  transcripts: Array<{
    episode_id: number;
    episode_title: string;
    podcast_title: string;
    start_seconds: number;
    end_seconds: number;
    text: string;
  }>;
  counts: { episodes: number; podcasts: number; transcripts: number };
};

export type ContentSearchBundle = {
  payload: SearchPayload;
  directoryPodcasts: DirectoryPodcast[];
  directoryEpisodes: DirectoryEpisode[];
  directoryError: string | null;
};

export type EpisodeSearchResult =
  | { kind: "local"; episode: SearchEpisode }
  | { kind: "directory"; episode: DirectoryEpisode };

export type PodcastSearchResult =
  | { kind: "local"; podcast: SearchPodcast }
  | { kind: "directory"; podcast: DirectoryPodcast };

/** Normalize user-entered text consistently across local and directory results. */
export function normalizeContentSearchText(value: string | null | undefined): string {
  return (value || "").normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

/** 3 exact, 2 starts with the query, 1 contains it, 0 no match. */
function matchTier(value: string | null | undefined, query: string): number {
  const normalized = normalizeContentSearchText(value);
  if (!normalized || !query) return 0;
  if (normalized === query) return 3;
  if (normalized.startsWith(query)) return 2;
  return normalized.includes(query) ? 1 : 0;
}

/**
 * Fields are ranked in order, never summed: how well the title matches decides first, and
 * the show name, author or body text only order results whose earlier fields did not match.
 * Summing let an episode that merely names the query in its show and description outrank
 * one whose title starts with it.
 */
function contentRelevance(query: string, fields: Array<string | null | undefined>, body: Array<string | null | undefined> = []): number {
  const normalizedQuery = normalizeContentSearchText(query);
  for (const [position, field] of fields.entries()) {
    const tier = matchTier(field, normalizedQuery);
    if (tier) return (fields.length - position) * 10 + tier;
  }
  return body.some((field) => matchTier(field, normalizedQuery)) ? 1 : 0;
}

function recency(value?: string | null): number {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

type Candidate = { score: number; sourcePriority: number; published: number; index: number };

/**
 * Podcasts: an exact title match leads; among other title matches (and likewise among
 * author or description matches) the more popular show comes first, so a well-known
 * "半拿铁" is not buried under an obscure show whose name merely starts with "拿铁".
 */
function podcastMatchGroup(score: number): number {
  const field = Math.floor(score / 10);
  return field * 2 + (field > 0 && score % 10 === 3 ? 1 : 0);
}

function comparePodcasts(left: Candidate & { plays: number }, right: Candidate & { plays: number }): number {
  return podcastMatchGroup(right.score) - podcastMatchGroup(left.score)
    || right.plays - left.plays
    || right.score - left.score
    || right.sourcePriority - left.sourcePriority
    || right.published - left.published
    || left.index - right.index;
}

/** Equally relevant episodes read newest first, whether or not they are already local. */
function compareEpisodes(left: Candidate, right: Candidate): number {
  return right.score - left.score
    || right.published - left.published
    || right.sourcePriority - left.sourcePriority
    || left.index - right.index;
}

/** Merge local and Apple episode hits without burying exact local matches. */
export function mergeEpisodeSearchResults(
  bundle: ContentSearchBundle,
  query: string,
): EpisodeSearchResult[] {
  const localById = new Map(bundle.payload.episodes.map((episode) => [episode.id, episode]));
  const seenLocalIds = new Set<number>();
  const directoryByTrack = new Map<string, DirectoryEpisode>();
  for (const episode of bundle.directoryEpisodes) {
    const existing = directoryByTrack.get(episode.track_id);
    if (!existing || (existing.episode_id == null && episode.episode_id != null)) {
      directoryByTrack.set(episode.track_id, episode);
    }
  }
  const candidates: Array<{
    result: EpisodeSearchResult;
    score: number;
    sourcePriority: number;
    published: number;
    index: number;
  }> = [];
  let index = 0;
  for (const episode of directoryByTrack.values()) {
    const local = episode.episode_id != null ? localById.get(episode.episode_id) : undefined;
    if (local && seenLocalIds.has(local.id)) continue;
    if (local) seenLocalIds.add(local.id);
    const result: EpisodeSearchResult = local
      ? { kind: "local", episode: local }
      : { kind: "directory", episode };
    candidates.push({
      result,
      score: contentRelevance(query, [local?.title || episode.title], [local?.description || episode.description]),
      sourcePriority: local ? 1 : 0,
      published: recency(local?.published_at || episode.published_at),
      index: index++,
    });
  }
  for (const episode of bundle.payload.episodes) {
    if (seenLocalIds.has(episode.id)) continue;
    seenLocalIds.add(episode.id);
    candidates.push({
      result: { kind: "local", episode },
      score: contentRelevance(query, [episode.title], [episode.description]),
      sourcePriority: 1,
      published: recency(episode.published_at),
      index: index++,
    });
  }
  // Like the reference search, an episode is a result only through its own title or show
  // notes. The local API already matched those; a directory hit that merely belongs to a
  // show with that name is left out.
  return candidates
    .filter((candidate) => candidate.result.kind === "local" || candidate.score > 0)
    .sort(compareEpisodes)
    .map((candidate) => candidate.result);
}

/** Merge local and Apple podcast hits and remove identity duplicates. */
export function mergePodcastSearchResults(
  bundle: ContentSearchBundle,
  query: string,
): PodcastSearchResult[] {
  const localById = new Map(bundle.payload.podcasts.map((podcast) => [podcast.id, podcast]));
  const seenLocalIds = new Set<number>();
  const directoryByCollection = new Map<string, DirectoryPodcast>();
  for (const podcast of bundle.directoryPodcasts) {
    const existing = directoryByCollection.get(podcast.collection_id);
    if (!existing || (existing.podcast_id == null && podcast.podcast_id != null)) {
      directoryByCollection.set(podcast.collection_id, podcast);
    }
  }
  const candidates: Array<Candidate & { result: PodcastSearchResult; plays: number }> = [];
  let index = 0;
  for (const podcast of directoryByCollection.values()) {
    const local = podcast.podcast_id != null ? localById.get(podcast.podcast_id) : undefined;
    if (local && seenLocalIds.has(local.id)) continue;
    if (local) seenLocalIds.add(local.id);
    const result: PodcastSearchResult = local
      ? { kind: "local", podcast: local }
      : { kind: "directory", podcast };
    candidates.push({
      result,
      score: contentRelevance(
        query,
        [local?.title || podcast.title, local?.author || podcast.author],
        [local?.description || podcast.description],
      ),
      sourcePriority: local ? 1 : 0,
      published: recency(local?.latest_published_at || podcast.latest_published_at),
      plays: local?.popularity ?? podcast.popularity ?? 0,
      index: index++,
    });
  }
  for (const podcast of bundle.payload.podcasts) {
    if (seenLocalIds.has(podcast.id)) continue;
    seenLocalIds.add(podcast.id);
    candidates.push({
      result: { kind: "local", podcast },
      score: contentRelevance(query, [podcast.title, podcast.author], [podcast.description]),
      sourcePriority: 1,
      published: recency(podcast.latest_published_at),
      plays: podcast.popularity ?? 0,
      index: index++,
    });
  }
  candidates.sort(comparePodcasts);
  return candidates.map((candidate) => candidate.result);
}
