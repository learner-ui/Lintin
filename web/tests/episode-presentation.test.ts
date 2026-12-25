import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { durationLabel, episodeCoverUrl } from "../lib/episode-presentation.ts";

test("existing BBC HTTP artwork resolves over HTTPS without changing unrelated origins", () => {
  for (const path of ["p0hxqkd0.jpg", "p0pc2j9y.jpg", "p0pf58b5.jpg?size=100%2F200"]) {
    const old = `http://ichef.bbci.co.uk/images/ic/3000x3000/${path}`;
    assert.equal(episodeCoverUrl({ episode_image_url: old }), `https:${old.slice(5)}`);
    assert.equal(episodeCoverUrl({ podcast_image_url: old }), `https:${old.slice(5)}`);
  }
  for (const url of ["http://localhost/cover.jpg", "http://ichef.bbci.co.uk.evil/images/ic/a.jpg", "http://other.cdn/a?signature=abc", "https://ichef.bbci.co.uk/images/ic/a.jpg"]) {
    assert.equal(episodeCoverUrl({ episode_image_url: url }), url);
  }
});

test("metadata durations use compact units and reject invalid values", () => {
  for (const [seconds, expected] of [[848, "14m"], [8858, "2h27m"], [3600, "1h0m"], [12, "1m"], [7200, "2h0m"]] as const) assert.equal(durationLabel(seconds), expected);
  for (const value of [undefined, null, 0, -1, NaN, Infinity]) assert.equal(durationLabel(value), "--");
});

test("episode cover prefers item artwork without rewriting podcast identity", () => {
  const episode = { episode_image_url: "item.jpg", podcast_image_url: "channel.jpg" };
  assert.equal(episodeCoverUrl(episode), "item.jpg");
  assert.equal(episode.podcast_image_url, "channel.jpg");
  assert.equal(episodeCoverUrl({ ...episode, episode_image_url: null }), "channel.jpg");
  assert.equal(episodeCoverUrl({}), undefined);
});
