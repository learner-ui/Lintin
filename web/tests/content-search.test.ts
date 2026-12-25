import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { mergeEpisodeSearchResults, mergePodcastSearchResults, normalizeContentSearchText, type ContentSearchBundle, type DirectoryEpisode, type DirectoryPodcast, type SearchEpisode, type SearchPodcast } from "../lib/content-search-ranking.ts";

function episode(overrides: Partial<SearchEpisode> = {}): SearchEpisode {
  return {
    id: 1,
    podcast_id: 10,
    title: "Local episode",
    published_at: "2026-08-01T00:00:00Z",
    description: "Local description",
    match_excerpt: null,
    duration_seconds: 120,
    podcast_title: "Local podcast",
    podcast_image_url: null,
    completed: 0,
    transcript_status: "missing",
    ...overrides,
  };
}

function directoryEpisode(overrides: Partial<DirectoryEpisode> = {}): DirectoryEpisode {
  return {
    track_id: "900",
    collection_id: "700",
    episode_id: null,
    podcast_id: null,
    title: "Directory episode",
    podcast_title: "Directory podcast",
    published_at: "2026-08-02T00:00:00Z",
    description: "Directory description",
    duration_seconds: 180,
    image_url: null,
    apple_url: "https://podcasts.apple.com/episode/900",
    enclosure_url: null,
    feed_url: null,
    podcast_apple_url: null,
    source_provider: "apple",
    catalog_status: "directory",
    ...overrides,
  };
}

function podcast(overrides: Partial<SearchPodcast> = {}): SearchPodcast {
  return {
    id: 1,
    title: "Local podcast",
    author: "Local author",
    description: "Local description",
    image_url: null,
    episode_count: 3,
    latest_published_at: "2026-08-01T00:00:00Z",
    ...overrides,
  };
}

function directoryPodcast(overrides: Partial<DirectoryPodcast> = {}): DirectoryPodcast {
  return {
    collection_id: "700",
    podcast_id: null,
    title: "Directory podcast",
    author: "Directory author",
    description: "Directory description",
    image_url: null,
    feed_url: null,
    apple_url: "https://podcasts.apple.com/podcast/700",
    genre: "Education",
    episode_count: 12,
    latest_published_at: null,
    ...overrides,
  };
}

function bundle(overrides: Partial<ContentSearchBundle> = {}): ContentSearchBundle {
  return {
    payload: {
      query: "",
      episodes: [],
      podcasts: [],
      transcripts: [],
      counts: { episodes: 0, podcasts: 0, transcripts: 0 },
    },
    directoryPodcasts: [],
    directoryEpisodes: [],
    directoryError: null,
    ...overrides,
  };
}

test("normalizes compatibility forms before ranking", () => {
  assert.equal(normalizeContentSearchText("  Ｐｏｄ\t  Cast  "), "pod cast");
  assert.equal(normalizeContentSearchText(null), "");
});

test("merges episodes, prefers mapped local data, and removes duplicate tracks", () => {
  const local = episode({ id: 5, title: "Exact show" });
  const result = mergeEpisodeSearchResults(bundle({
    payload: { query: "exact", episodes: [local, episode({ id: 6, title: "Other show" })], podcasts: [], transcripts: [], counts: { episodes: 2, podcasts: 0, transcripts: 0 } },
    directoryEpisodes: [
      directoryEpisode({ track_id: "501", episode_id: null, title: "Unmapped first response" }),
      directoryEpisode({ track_id: "501", episode_id: 5, title: "Apple spelling" }),
      directoryEpisode({ track_id: "502", title: "Exact show from directory" }),
    ],
  }), "exact");

  // Equally strong title matches read newest first (the Apple copy is a day newer).
  assert.deepEqual(result.map((item) => item.kind === "local" ? item.episode.id : item.episode.track_id), ["502", 5, 6]);
  assert.equal(result.filter((item) => item.kind === "local" && item.episode.id === 5).length, 1);
});

test("keeps unrelated local and directory episodes and ranks title matches over descriptions", () => {
  const result = mergeEpisodeSearchResults(bundle({
    payload: {
      query: "signal",
      episodes: [
        episode({ id: 11, title: "Recent episode", description: "signal appears here", published_at: "2026-08-30T00:00:00Z" }),
        episode({ id: 12, title: "Signal report", description: "Older", published_at: "2026-07-01T00:00:00Z" }),
      ],
      podcasts: [],
      transcripts: [],
      counts: { episodes: 2, podcasts: 0, transcripts: 0 },
    },
    directoryEpisodes: [directoryEpisode({ track_id: "601", title: "Signal from Apple" })],
  }), "signal");

  // Both titles start with the query, so the newer Apple episode leads; the description-only
  // match comes last even though it is the newest episode.
  assert.deepEqual(result.map((item) => item.kind === "local" ? item.episode.id : item.episode.track_id), ["601", 12, 11]);
});

test("an episode matches through its own title or notes, never its show name, newest first", () => {
  const result = mergeEpisodeSearchResults(bundle({
    payload: {
      query: "资讯",
      episodes: [
        // Show name and description mention the query, the title does not.
        episode({ id: 41, title: "1026 国考报名结束", podcast_title: "资讯早7点", description: "今日资讯", published_at: "2026-10-26T00:00:00Z" }),
        // Title contains it, and so do the show name and description: summing used to put this first.
        episode({ id: 42, title: "芳疗等5条资讯", podcast_title: "DrMom全球芳疗资讯", description: "全球芳疗资讯", published_at: "2026-09-23T00:00:00Z" }),
        episode({ id: 43, title: "节目说明里才有", podcast_title: "别的节目", description: "资讯", published_at: "2026-10-27T00:00:00Z" }),
      ],
      podcasts: [],
      transcripts: [],
      counts: { episodes: 3, podcasts: 0, transcripts: 0 },
    },
    directoryEpisodes: [
      directoryEpisode({ track_id: "117", title: "资讯｜欧莱雅Q3业绩再涨7.7%", podcast_title: "美妆内行人", description: "本期主播", published_at: "2026-10-26T00:00:00Z" }),
      directoryEpisode({ track_id: "116", title: "资讯｜LVMH三季度中国业绩遇冷", podcast_title: "美妆内行人", description: "本期主播", published_at: "2026-10-19T00:00:00Z" }),
    ],
  }), "资讯");

  // 41 mentions the query only in its show name and notes, so it ranks with the notes-only 43.
  assert.deepEqual(result.map((item) => item.kind === "local" ? item.episode.id : item.episode.track_id), ["117", "116", 42, 43, 41]);
});

test("drops directory episodes that only belong to a show with that name", () => {
  const result = mergeEpisodeSearchResults(bundle({
    payload: { query: "美妆内行人", episodes: [], podcasts: [], transcripts: [], counts: { episodes: 0, podcasts: 0, transcripts: 0 } },
    directoryEpisodes: [
      directoryEpisode({ track_id: "117", title: "资讯｜欧莱雅Q3业绩再涨7.7%", podcast_title: "美妆内行人", description: "本期主播" }),
      directoryEpisode({ track_id: "118", title: "对谈", podcast_title: "美妆内行人", description: "欢迎收听美妆内行人" }),
    ],
  }), "美妆内行人");

  assert.deepEqual(result.map((item) => item.kind === "local" ? item.episode.id : item.episode.track_id), ["118"]);
});

test("merges podcasts by mapped identity and preserves directory-only results", () => {
  const result = mergePodcastSearchResults(bundle({
    payload: {
      query: "history",
      episodes: [],
      podcasts: [podcast({ id: 20, title: "History Lab" }), podcast({ id: 21, title: "Another show" })],
      transcripts: [],
      counts: { episodes: 0, podcasts: 2, transcripts: 0 },
    },
    directoryPodcasts: [
      directoryPodcast({ collection_id: "20", podcast_id: 20, title: "History Lab (Apple)" }),
      directoryPodcast({ collection_id: "20", podcast_id: null, title: "Duplicate collection" }),
      directoryPodcast({ collection_id: "22", title: "History archive" }),
    ],
  }), "history");

  assert.deepEqual(result.map((item) => item.kind === "local" ? item.podcast.id : item.podcast.collection_id), [20, "22", 21]);
  assert.equal(result.filter((item) => item.kind === "local" && item.podcast.id === 20).length, 1);
});

test("popular shows lead among title matches, but an exact title still comes first", () => {
  const result = mergePodcastSearchResults(bundle({
    payload: {
      query: "拿铁",
      episodes: [],
      podcasts: [
        podcast({ id: 51, title: "拿铁味道", latest_published_at: "2026-10-27T00:00:00Z" }),
        podcast({ id: 52, title: "半拿铁 | 商业沉浮录", popularity: 220000 }),
        podcast({ id: 53, title: "拿铁", popularity: 10 }),
      ],
      transcripts: [],
      counts: { episodes: 0, podcasts: 3, transcripts: 0 },
    },
    directoryPodcasts: [
      directoryPodcast({ collection_id: "61", title: "柠檬拿铁", popularity: 90000 }),
      directoryPodcast({ collection_id: "62", title: "咖啡馆", author: "拿铁先生", popularity: 990000 }),
      directoryPodcast({ collection_id: "63", title: "喝杯拿铁今日美式" }),
    ],
  }), "拿铁");

  // Exact title, then title matches by plays (unlisted ones by the old order), then the
  // author-only match however popular it is.
  assert.deepEqual(
    result.map((item) => item.kind === "local" ? item.podcast.id : item.podcast.collection_id),
    [53, 52, "61", 51, "63", "62"],
  );
});

test("uses recency and source order only after relevance ties", () => {
  const result = mergePodcastSearchResults(bundle({
    payload: {
      query: "unmatched",
      episodes: [],
      podcasts: [
        podcast({ id: 31, title: "Same title", latest_published_at: "2026-08-03T00:00:00Z" }),
        podcast({ id: 32, title: "Same title", latest_published_at: "2026-08-02T00:00:00Z" }),
      ],
      transcripts: [],
      counts: { episodes: 0, podcasts: 2, transcripts: 0 },
    },
  }), "same title");

  assert.deepEqual(result.map((item) => item.kind === "local" ? item.podcast.id : item.podcast.collection_id), [31, 32]);
});

// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { catalogOpenHref, createContentSearch } from "../../packages/podcast-domain/src/content-search-core.ts";

test("the shared search core reports local progress, fills regional gaps and caches only complete results", async () => {
  const calls: string[] = [];
  let now = 0;
  const payload = { query: "q", episodes: [], podcasts: [], transcripts: [], counts: { episodes: 0, podcasts: 0, transcripts: 0 } };
  const podcast = (collection_id: string, feed_url: string | null = null) => ({ collection_id, title: collection_id, feed_url });
  let failRegional = false;
  const prepare = createContentSearch({
    async local(query: string) { calls.push(`local:${query}`); return payload; },
    async directory(query: string, expand: boolean) {
      calls.push(`directory:${query}:${expand}`);
      if (expand && failRegional) throw new Error("regional down");
      return expand
        ? { podcasts: [podcast("1"), podcast("2", "https://a/f"), podcast("3")], episodes: [], errors: [] }
        : { podcasts: [podcast("1", "https://a/f"), podcast("4")], episodes: [], errors: [] };
    },
  }, () => now);
  const progress: number[] = [];
  const bundle = await prepare("  hello   world ", { onProgress: value => progress.push(value.directoryPodcasts.length) });
  assert.deepEqual(calls, ["local:hello world", "directory:hello world:false", "directory:hello world:true"]);
  assert.deepEqual(progress, [0, 2]);
  assert.deepEqual(bundle.directoryPodcasts.map((item: { collection_id: string }) => item.collection_id), ["1", "4", "3"]);
  await prepare("HELLO world");
  assert.equal(calls.length, 3, "a complete result is cached for the same normalized query");
  now = 61_000; failRegional = true;
  const partial = await prepare("hello world");
  assert.equal(partial.directoryError, "regional down");
  await prepare("hello world");
  assert.equal(calls.filter(call => call.startsWith("local")).length, 3, "an incomplete result is never cached");
  assert.equal(catalogOpenHref("episode", "12", "34", "hk"), "/dashboard/catalog/open?kind=episode&collection_id=12&country=hk&track_id=34");
});
