import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { citedGuideEpisodes, guideEpisodeHref } from "../app/dashboard/ask/ask-guide-episodes.ts";
// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { isGuideAnswer, type GuideEpisode } from "../app/dashboard/ask/ask-types.ts";

function episode(overrides: Partial<GuideEpisode> = {}): GuideEpisode {
  return { kind: "episode", episode_id: 7, episode_title: "怎样睡个好觉", podcast_title: "睡眠研究所", start_seconds: 0,
    text: "聊睡眠", source_layer: "shownotes", apple: null, ...overrides };
}

test("recommendations follow the answer's first citations, once each, skipping bad numbers", () => {
  const citations = [episode(), episode({ episode_id: 8 }), episode({ episode_id: 9 })];
  const cited = citedGuideEpisodes("先听这期 [3]，再听 [1]。[3] 也讲到了。[9] [0]", citations);
  assert.deepEqual(cited.map(({ number, episode }) => [number, episode.episode_id]), [[3, 9], [1, 7]]);
  assert.deepEqual(citedGuideEpisodes("没有找到合适的节目。", citations), []);
});

test("cited episodes are relabelled 1…n because the uncited candidates are never shown", () => {
  const citations = Array.from({ length: 22 }, (_, index) => episode({ episode_id: index + 1 }));
  const cited = citedGuideEpisodes("先听 [15]，再听 [22, 2]，还有 [15]。", citations);
  assert.deepEqual(cited.map(({ number, label }) => [number, label]), [[15, 1], [22, 2], [2, 3]]);
});

test("transcript quotes are never turned into recommendation cards", () => {
  const quote = { episode_id: 7, episode_title: "x", podcast_title: "y", start_seconds: 12, text: "原文" };
  assert.deepEqual(citedGuideEpisodes("[1]", [quote]), []);
});

test("a local episode opens its page; an Apple-only one opens through the catalog", () => {
  assert.equal(guideEpisodeHref(episode()), "/dashboard/episodes/7");
  assert.equal(
    guideEpisodeHref(episode({ episode_id: null, apple: { track_id: "a2", collection_id: "9", country: "cn" } })),
    "/dashboard/catalog/open?kind=episode&collection_id=9&country=cn&track_id=a2",
  );
});

test("guide answers are recognised live and when replayed from a run", () => {
  assert.ok(isGuideAnswer("ai-podcast-guide") && isGuideAnswer("out-of-scope"));
  assert.ok(isGuideAnswer("saved", "library-guide-answer-v1"));
  assert.ok(!isGuideAnswer("ai-grounded-retrieval", "grounded-ai-v1") && !isGuideAnswer(null));
});
