import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { applyPendingAudioSeek, audioEpisodeId, audioEpisodePosition, loadLocalEpisodeAudio, prepareLocalEpisodeAudio, releaseLocalAudioForVideo, resumeAudioAt, seekLocalAudio, toggleLocalAudio } from "../features/player/local-audio-adapter.ts";
// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { createNextYouTubeCommand } from "../features/player/youtube-command-dispatch.ts";
// @ts-expect-error Node's type-stripping loader requires the explicit TypeScript extension.
import { resolveEpisodePlaybackStart } from "../features/player/player-playback-start.ts";
// @ts-expect-error Node type stripping needs the explicit extension.
import { requiresSameOriginPlayback } from "../features/player/playback-source.ts";

type FakeAudio = {
  currentTime: number;
  duration: number;
  paused: boolean;
  src: string;
  autoplay?: boolean;
  preload?: string;
  playbackRate?: number;
  defaultPlaybackRate?: number;
  calls: string[];
  play: () => Promise<void>;
  pause: () => void;
  load: () => void;
  removeAttribute: (name: string) => void;
};

function fakeAudio(overrides: Partial<FakeAudio> = {}): FakeAudio {
  const audio: FakeAudio = {
    currentTime: 0,
    duration: 120,
    paused: true,
    src: "",
    calls: [],
    play: async () => {
      audio.calls.push("play");
      audio.paused = false;
    },
    pause: () => {
      audio.calls.push("pause");
      audio.paused = true;
    },
    load: () => audio.calls.push("load"),
    removeAttribute: (name) => {
      audio.calls.push("remove:" + name);
      if (name === "src") audio.src = "";
    },
    ...overrides,
  };
  return audio;
}

test("loads a local episode through the supplied same-origin source", async () => {
  const audio = fakeAudio();
  loadLocalEpisodeAudio(audio, 42, 18, (id) => "/api/episodes/" + id + "/audio", () => {
    throw new Error("play should not reject");
  });
  await Promise.resolve();
  assert.equal(audio.src, "/api/episodes/42/audio");
  assert.equal(audio.currentTime, 18);
  assert.deepEqual(audio.calls, ["load", "play"]);
  assert.equal(audio.autoplay, true);
  assert.equal(audio.preload, "auto");
});

test("prepares restored local history without starting playback", () => {
  const audio = fakeAudio();
  prepareLocalEpisodeAudio(audio, 42, 18, (id) => "/api/episodes/" + id + "/audio");
  assert.equal(audio.src, "/api/episodes/42/audio");
  assert.equal(audio.currentTime, 18);
  assert.equal(audio.paused, true);
  assert.deepEqual(audio.calls, ["load"]);
  assert.equal(audio.autoplay, false);
  assert.equal(audio.preload, "metadata");
});

test("Apple mobile playback uses the Range relay independently of volume fallback", () => {
  for (const agent of ["iPhone Safari", "iPhone CriOS", "iPhone MicroMessenger", "iPad Safari"]) {
    assert.equal(requiresSameOriginPlayback(false, agent, "iPhone", 1), true);
  }
  assert.equal(requiresSameOriginPlayback(false, "Macintosh Safari", "MacIntel", 5), true);
  assert.equal(requiresSameOriginPlayback(false, "Macintosh Safari", "MacIntel", 0), false);
  assert.equal(requiresSameOriginPlayback(false, "Android Chrome", "Linux", 5), false);
  assert.equal(requiresSameOriginPlayback(true, "desktop", "Linux", 0), true);
});

test("changing tracks explicitly loads before play, while same-source resume does not reload", async () => {
  const audio = fakeAudio();
  loadLocalEpisodeAudio(audio, 1, 0, id => `/audio/${id}`, () => {});
  loadLocalEpisodeAudio(audio, 2, 0, id => `/audio/${id}`, () => {});
  assert.deepEqual(audio.calls, ["load", "play", "load", "play"]);
  assert.equal(audio.autoplay, true);
  audio.calls.length = 0;
  loadLocalEpisodeAudio(audio, 2, 35, id => `/audio/${id}`, () => {});
  assert.deepEqual(audio.calls, ["play"]);
  audio.paused = false;
  toggleLocalAudio(audio, () => {}, () => {});
  assert.equal(audio.autoplay, false);
  releaseLocalAudioForVideo(audio);
  assert.equal(audio.autoplay, false);
});

test("explicit source loading retains the selected playback speed", () => {
  const audio = fakeAudio({ playbackRate: 1.25, defaultPlaybackRate: 1 });
  audio.load = () => { audio.playbackRate = audio.defaultPlaybackRate; };
  loadLocalEpisodeAudio(audio, 1, 0, id => `/audio/${id}`, () => {});
  assert.equal(audio.playbackRate, 1.25);
  loadLocalEpisodeAudio(audio, 2, 0, id => `/audio/${id}`, () => {});
  assert.equal(audio.playbackRate, 1.25);
});

test("a failed diagnostic observer never blocks media play or hides a real rejection", async () => {
  const audio = fakeAudio(); let failures = 0;
  const observer = () => { throw new Error("diagnostic unavailable"); };
  loadLocalEpisodeAudio(audio, 1, 0, id => `/audio/${id}`, () => failures++, observer);
  await Promise.resolve(); assert.equal(audio.paused, false); assert.equal(failures, 0);
  audio.paused = true; audio.play = async () => { throw new Error("blocked"); };
  loadLocalEpisodeAudio(audio, 2, 0, id => `/audio/${id}`, () => failures++, observer);
  await Promise.resolve(); assert.equal(failures, 1);
});

test("a rejected play from the old source cannot overwrite the next episode", async () => {
  let rejectOld!: (error: Error) => void;
  let failures = 0;
  const audio = fakeAudio({ play: () => new Promise((_, reject) => { rejectOld = reject; }) });
  loadLocalEpisodeAudio(audio, 1, 0, id => `/audio/${id}`, () => failures++);
  audio.play = async () => { audio.paused = false; };
  loadLocalEpisodeAudio(audio, 2, 0, id => `/audio/${id}`, () => failures++);
  rejectOld(new Error("old source interrupted"));
  await Promise.resolve();
  assert.equal(failures, 0); assert.equal(audioEpisodeId(audio), 2);
  audio.paused = true; audio.play = async () => { throw new Error("blocked"); };
  loadLocalEpisodeAudio(audio, 2, 0, id => `/audio/${id}`, () => failures++);
  await Promise.resolve();
  assert.equal(failures, 1, "current-source failures remain visible");
});

test("metadata seek gates progress events and repeated play reuses buffered src", () => {
  let changes = 0; let source = "";
  const audio = Object.assign(fakeAudio(), { readyState: 0 });
  Object.defineProperty(audio, "src", { get: () => source, set: v => { changes++; source = v; audio.currentTime = 0; } });
  prepareLocalEpisodeAudio(audio, 42, 90, id => `/audio/${id}`);
  assert.equal(audioEpisodePosition(audio), null);
  assert.equal(audio.currentTime, 0);
  audio.readyState = 1; applyPendingAudioSeek(audio);
  assert.deepEqual(audioEpisodePosition(audio), { id: 42, seconds: 90 });
  prepareLocalEpisodeAudio(audio, 42, 95, id => `/audio/${id}`);
  assert.equal(changes, 1); assert.equal(audio.currentTime, 95);
  audio.readyState = 0;
  prepareLocalEpisodeAudio(audio, 43, 22, id => `/audio/${id}`);
  assert.equal(audioEpisodePosition(audio), null);
  audio.readyState = 1; applyPendingAudioSeek(audio);
  assert.deepEqual(audioEpisodePosition(audio), { id: 43, seconds: 22 });
});

test("releases local audio before the YouTube surface takes ownership", () => {
  const audio = fakeAudio({ src: "/api/episodes/42/audio" });
  releaseLocalAudioForVideo(audio);
  assert.equal(audio.src, "");
  assert.deepEqual(audio.calls, ["pause", "remove:src", "load"]);
});

test("cold restore waits for seekable data and decoder confirmation instead of acknowledging zero", () => {
  let length = 0;
  const audio = Object.assign(fakeAudio({ duration: 600 }), { readyState: 1, seeking: false,
    seekable: { get length() { return length; }, start: () => 0, end: () => 600 } });
  prepareLocalEpisodeAudio(audio, 42, 180, id => `/audio/${id}`);
  applyPendingAudioSeek(audio);
  assert.equal(audio.currentTime, 0);
  assert.equal(audioEpisodePosition(audio), null);
  length = 1;
  applyPendingAudioSeek(audio);
  assert.equal(audio.currentTime, 180);
  assert.equal(audioEpisodePosition(audio), null, "assignment is not decoder acknowledgement");
  audio.currentTime = 0; // Mobile decoder rejected the first premature seek.
  applyPendingAudioSeek(audio, true);
  assert.equal(audio.currentTime, 180);
  assert.equal(audioEpisodePosition(audio), null);
  applyPendingAudioSeek(audio, true);
  assert.deepEqual(audioEpisodePosition(audio), { id: 42, seconds: 180 });
  resumeAudioAt(audio, 270);
  assert.equal(audioEpisodePosition(audio), null);
  applyPendingAudioSeek(audio, true);
  assert.deepEqual(audioEpisodePosition(audio), { id: 42, seconds: 270 });
  resumeAudioAt(audio, 330, true);
  audio.seeking = true;
  assert.deepEqual(audioEpisodePosition(audio), { id: 42, seconds: 330 }, "manual scrub survives immediate pause/pagehide before seeked");
});

test("a new source never seeks against the previous source's metadata", () => {
  const audio = Object.assign(fakeAudio({ duration: 10 }), { readyState: 4, seeking: false,
    seekable: { length: 1, start: () => 0, end: (): number => 10 } });
  prepareLocalEpisodeAudio(audio, 43, 180, id => `/audio/${id}`);
  assert.equal(audio.currentTime, 0);
  assert.equal(audioEpisodePosition(audio), null);
  audio.duration = 600;
  audio.seekable.end = () => 600;
  applyPendingAudioSeek(audio);
  assert.equal(audio.currentTime, 180);
  applyPendingAudioSeek(audio, true);
  assert.equal(audioEpisodePosition(audio)?.seconds, 180);
});

test("a settled no-op seek does not rewind playback repeatedly when WebKit omits seeked", () => {
  const audio = Object.assign(fakeAudio({ duration: 600 }), { readyState: 4, seeking: false,
    seekable: { length: 1, start: () => 0, end: () => 600 } });
  prepareLocalEpisodeAudio(audio, 42, 180, id => `/audio/${id}`);
  applyPendingAudioSeek(audio);
  assert.equal(audioEpisodePosition(audio), null);
  audio.currentTime = 180.1;
  applyPendingAudioSeek(audio);
  assert.equal(audioEpisodePosition(audio)?.seconds, 180.1);
  prepareLocalEpisodeAudio(audio, 42, 180.1, id => `/audio/${id}`);
  audio.currentTime = 181;
  applyPendingAudioSeek(audio);
  assert.equal(audioEpisodePosition(audio)?.seconds, 181);
});

test("clamps local seeks to non-negative finite media bounds", () => {
  const audio = fakeAudio({ duration: 30 });
  assert.equal(seekLocalAudio(audio, -5), 0);
  assert.equal(seekLocalAudio(audio, 80), 30);
  audio.duration = Number.NaN;
  assert.equal(seekLocalAudio(audio, 12), 12);
});

test("restarts an episode whose persisted position is at or past its known end", () => {
  assert.equal(resolveEpisodePlaybackStart(678.569002, 678), 0);
  assert.equal(resolveEpisodePlaybackStart(678, 678), 0);
  assert.equal(resolveEpisodePlaybackStart(677.9, 678), 677.9);
  assert.equal(resolveEpisodePlaybackStart(42, null), 42);
  assert.equal(resolveEpisodePlaybackStart(-1, 678), 0);
  assert.equal(resolveEpisodePlaybackStart(Number.NaN, 678), 0);
});

test("pauses competing media before starting local audio and reports rejection", async () => {
  const events: string[] = [];
  const audio = fakeAudio({
    play: async () => {
      events.push("play");
      throw new Error("blocked");
    },
  });
  toggleLocalAudio(audio, () => events.push("pause-other"), () => events.push("rejected"));
  await Promise.resolve();
  assert.deepEqual(events, ["pause-other", "play", "rejected"]);
});

test("creates monotonic YouTube commands without changing the command contract", () => {
  assert.deepEqual(createNextYouTubeCommand(4, "play", 12), { id: 5, action: "play", seconds: 12 });
  assert.deepEqual(createNextYouTubeCommand(5, "pause"), { id: 6, action: "pause", seconds: undefined });
  assert.deepEqual(createNextYouTubeCommand(6, "seek", 0), { id: 7, action: "seek", seconds: 0 });
});
