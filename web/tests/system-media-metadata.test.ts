import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node type stripping requires explicit TS extensions.
import { createSystemMediaMetadata, systemArtwork } from "../features/player/system-media-metadata.ts";

const episode = { id: 1, title: "客机租赁", podcastTitle: "声动早咖啡", imageUrl: "https://covers.example.test/episode.jpg" };
const clip = { id: "clip-a", episodeId: 2, title: "片段标题", episodeTitle: "另一集", podcastTitle: "另一个播客", imageUrl: "https://covers.example.test/clip.jpg", durationSeconds: 20 };
function setup() {
  const session = { metadata: null as MediaMetadata | null, playbackState: "none" as MediaSessionPlaybackState };
  let creates = 0;
  const publisher = createSystemMediaMetadata(session, (init: MediaMetadataInit) => {
    creates++;
    return init as MediaMetadata;
  }, "https://lintin.top/dashboard/home");
  return { session, publisher, creates: () => creates };
}

test("publishes the selected episode cover and keeps it across pause/resume", () => {
  const { session, publisher, creates } = setup();
  const state = { episode, clip: null, episodePlaying: true, clipPlaying: false };
  publisher.update(state);
  assert.equal(session.playbackState, "playing");
  assert.equal(session.metadata?.title, "客机租赁");
  assert.equal(session.metadata?.artist, "声动早咖啡");
  assert.deepEqual(session.metadata?.artwork, [{ src: episode.imageUrl }]);
  publisher.update({ ...state, episodePlaying: false });
  assert.equal(session.playbackState, "paused");
  publisher.update(state);
  assert.equal(creates(), 1, "pause/resume must not refetch the same artwork");
});

test("switching episodes replaces cover; missing artwork cannot retain the old cover", () => {
  const { session, publisher } = setup();
  publisher.update({ episode, clip: null, episodePlaying: true, clipPlaying: false });
  publisher.update({ episode: { ...episode, id: 2, title: "第二集", imageUrl: null }, clip: null, episodePlaying: false, clipPlaying: false });
  assert.equal(session.metadata?.title, "第二集");
  assert.deepEqual(session.metadata?.artwork, []);
  publisher.clear();
  assert.equal(session.metadata, null);
  assert.equal(session.playbackState, "none");
});

test("a restored paused history does not claim Now Playing from another web app", () => {
  const { session, publisher } = setup();
  const other = { title: "Another app" } as MediaMetadata;
  session.metadata = other; session.playbackState = "playing";
  publisher.update({ episode, clip: null, episodePlaying: false, clipPlaying: false });
  assert.equal(session.metadata, other); assert.equal(session.playbackState, "playing");
  publisher.update({ episode, clip: null, episodePlaying: true, clipPlaying: false });
  assert.equal(session.metadata?.title, episode.title); assert.equal(session.playbackState, "playing");
});

test("a buffering next source is not reported as decoded playback", () => {
  const { session, publisher } = setup();
  publisher.update({ episode, clip: null, episodePlaying: true, clipPlaying: false });
  const next = { ...episode, id: 2, title: "Next" };
  publisher.update({ episode: next, clip: null, episodePlaying: false, episodePending: true, clipPlaying: false });
  assert.equal(session.playbackState, "none");
  publisher.update({ episode: next, clip: null, episodePlaying: true, episodePending: false, clipPlaying: false });
  assert.equal(session.playbackState, "playing");
});

test("clip playback owns metadata, but a paused old clip cannot reclaim an episode cover", () => {
  const { session, publisher } = setup();
  publisher.update({ episode, clip, episodePlaying: false, clipPlaying: true });
  assert.equal(session.metadata?.title, clip.title);
  publisher.update({ episode, clip, episodePlaying: false, clipPlaying: false });
  assert.equal(session.metadata?.title, clip.title);
  publisher.update({ episode, clip, episodePlaying: true, clipPlaying: false });
  publisher.update({ episode, clip, episodePlaying: false, clipPlaying: false });
  assert.equal(session.metadata?.title, episode.title);
  publisher.update({ episode, clip, episodePlaying: false, clipPlaying: true });
  assert.equal(session.metadata?.title, clip.title);
  publisher.update({ episode, clip: null, episodePlaying: false, clipPlaying: false });
  assert.equal(session.metadata?.title, episode.title);
});

test("empty selection clears metadata without clearing another publisher's data", () => {
  const { session, publisher } = setup();
  publisher.update({ episode, clip: null, episodePlaying: true, clipPlaying: false });
  publisher.update({ episode: null, clip: null, episodePlaying: false, clipPlaying: false });
  assert.equal(session.metadata, null);
  const other = { title: "another media owner" } as MediaMetadata;
  session.metadata = other;
  publisher.clear();
  assert.equal(session.metadata, other);
});

test("cover URLs resolve safely without invented MIME types or sizes", () => {
  const base = "https://lintin.top/dashboard/home";
  assert.deepEqual(systemArtwork("/cover.jpg", base), [{ src: "https://lintin.top/cover.jpg" }]);
  assert.deepEqual(systemArtwork("blob:https://lintin.top/abc", base), [{ src: "blob:https://lintin.top/abc" }]);
  for (const url of [null, "", "javascript:alert(1)", "file:///private/cover.jpg", "https://user:secret@example.test/cover", "blob:https://other.test/abc"])
    assert.deepEqual(systemArtwork(url, base), []);
});

test("metadata rejection on a new selection clears the previous cover", () => {
  const session = { metadata: null as MediaMetadata | null };
  const publisher = createSystemMediaMetadata(session, (init: MediaMetadataInit) => {
    if (init.title === "unsupported") throw new Error("unsupported metadata");
    return init as MediaMetadata;
  }, "https://lintin.top/");
  publisher.update({ episode, clip: null, episodePlaying: true, clipPlaying: false });
  assert.throws(() => publisher.update({ episode: { ...episode, id: 3, title: "unsupported" }, clip: null, episodePlaying: false, clipPlaying: false }));
  assert.equal(session.metadata, null);
});
