import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node strip-types needs the source extension.
import { libraryDurationLabel, libraryPlaybackStatus } from "../app/dashboard/episodes/library-episode-status.ts";

test("Library duration is compact in every locale and rejects invalid metadata", () => {
  assert.equal(libraryDurationLabel(848), "14m");
  assert.equal(libraryDurationLabel(8858), "2h27m");
  assert.equal(libraryDurationLabel(3600), "1h0m");
  assert.equal(libraryDurationLabel(12), "1m");
  for (const value of [undefined, null, 0, -1, NaN, Infinity]) assert.equal(libraryDurationLabel(value), "--");
});

test("missing, invalid and zero positions never imply listening completion", () => {
  for (const position of [undefined, 0, -1, NaN, Infinity]) {
    assert.deepEqual(libraryPlaybackStatus({ duration_seconds: 100, play_position_seconds: position }), { started: false, finished: false, progress: 0 });
  }
});
test("saved progress and completed listening are distinct", () => {
  assert.deepEqual(libraryPlaybackStatus({ duration_seconds: 100, play_position_seconds: 25 }), { started: true, finished: false, progress: .25 });
  assert.deepEqual(libraryPlaybackStatus({ duration_seconds: 100, play_position_seconds: 101 }), { started: true, finished: true, progress: 1 });
  for (const duration of [undefined, 0, -1, Infinity, NaN]) {
    assert.deepEqual(libraryPlaybackStatus({ duration_seconds: duration, play_position_seconds: 25 }), { started: true, finished: false, progress: 0 });
  }
});
test("live playback overrides saved time, including replay from zero", () => {
  const episode = { duration_seconds: 100, play_position_seconds: 100 };
  assert.deepEqual(libraryPlaybackStatus(episode, { position: 0, duration: 120 }), { started: false, finished: false, progress: 0 });
  assert.equal(libraryPlaybackStatus(episode, { position: 60, duration: 120 }).progress, .5);
  assert.equal(libraryPlaybackStatus(episode, { position: 60, duration: NaN }).progress, .6);
});
