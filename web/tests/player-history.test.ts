import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { fetchRecentPlayback, PLAYER_HISTORY_PATH } from "../features/player/player-history-api.ts";

test("maps the latest playback history entry and forwards cancellation", async () => {
  const controller = new AbortController();
  const requests: Array<{ path: string; signal?: AbortSignal | null }> = [];
  const recent = await fetchRecentPlayback(async <T>(path: string, init?: RequestInit): Promise<T> => {
    requests.push({ path, signal: init?.signal });
    return [{
      id: 4255,
      title: "Recent episode",
      podcast_title: "Recent podcast",
      podcast_image_url: "https://example.test/cover.jpg",
      duration_seconds: 1019,
      play_position_seconds: 439.620686,
      media: { kind: "audio", source_url: "https://example.test/episode.m4a" },
    }] as T;
  }, controller.signal);

  assert.deepEqual(requests, [{ path: PLAYER_HISTORY_PATH, signal: controller.signal }]);
  assert.deepEqual(recent, {
    episode: {
      id: 4255,
      title: "Recent episode",
      podcast_title: "Recent podcast",
      podcast_image_url: "https://example.test/cover.jpg",
      duration_seconds: 1019,
      play_position_seconds: 439.620686,
      media: { kind: "audio", source_url: "https://example.test/episode.m4a" },
    },
    positionSeconds: 439.620686,
  });
});

test("returns an honest empty state and normalizes invalid saved positions", async () => {
  const empty = await fetchRecentPlayback(async <T>(): Promise<T> => [] as T);
  assert.equal(empty, null);

  const invalid = await fetchRecentPlayback(async <T>(): Promise<T> => [{
    id: 7,
    title: "Episode",
    podcast_title: "Podcast",
    play_position_seconds: Number.NaN,
  }] as T);
  assert.equal(invalid?.positionSeconds, 0);
});
