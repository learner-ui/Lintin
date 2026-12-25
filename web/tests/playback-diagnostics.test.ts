import test from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Node type stripping needs the explicit extension.
import { playbackDiagnostic, tracePlaybackTransition, type PlaybackDiagnostic } from "../features/player/playback-diagnostics.ts";

function audio() {
  return Object.assign(new EventTarget(), { src: "https://audio.example/secret-title?token=secret-token&stream=1",
    currentTime: 0, duration: NaN, paused: true, readyState: 0, networkState: 2, error: null }) as unknown as HTMLAudioElement;
}
const output = () => ({ contextState: "interrupted", sessionType: "playback", sessionState: "inactive" });

test("diagnostics serialize only bounded operational values, never URLs or error messages", () => {
  const event = playbackDiagnostic(audio(), output(), "attempt", "play_rejected", 300,
    "hidden", "Mozilla iPhone OS 27_0 like Mac OS X MicroMessenger private-agent", "rejected", "NotAllowedError");
  assert.equal(event.browser, "wechat"); assert.equal(event.ios_major, 27);
  assert.equal(event.source_kind, "relay"); assert.equal(event.duration_seconds, null);
  assert.equal(event.error_name, "NotAllowedError");
  assert.doesNotMatch(JSON.stringify(event), /secret|audio\.example|private-agent/);
  const unknown = playbackDiagnostic(audio(), { ...output(), contextState: "untrusted text" }, "attempt", "ended", Infinity,
    "prerender", "test", "not_called", "sensitive message");
  assert.equal(unknown.error_name, "Other"); assert.equal(unknown.context_state, "unknown");
  assert.equal(unknown.elapsed_ms, 0);
});

test("a transition distinguishes pending play, first progress and foreground, and disposes listeners", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const document = Object.assign(new EventTarget(), { visibilityState: "hidden" });
  Object.defineProperty(globalThis, "document", { value: document, configurable: true });
  Object.defineProperty(globalThis, "navigator", { value: { userAgent: "Safari iPhone OS 27_0" }, configurable: true });
  t.after(() => {
    if (oldDocument) Object.defineProperty(globalThis, "document", oldDocument); else Reflect.deleteProperty(globalThis, "document");
    if (oldNavigator) Object.defineProperty(globalThis, "navigator", oldNavigator); else Reflect.deleteProperty(globalThis, "navigator");
  });
  const media = audio(), events: PlaybackDiagnostic[] = [];
  const trace = tracePlaybackTransition(media, "attempt", output, e => events.push(e));
  trace.mark("advance_ready"); trace.playResult("pending");
  t.mock.timers.tick(5000);
  assert.equal(events.at(-1)?.play_result, "pending");
  assert.equal(events.at(-1)?.visibility, "hidden");
  Object.assign(media, { paused: false, currentTime: 219, readyState: 1 });
  media.dispatchEvent(new Event("timeupdate"));
  assert.equal(events.some(e => e.phase === "first_progress"), false, "a restored seek target is not audible progress");
  document.visibilityState = "visible"; document.dispatchEvent(new Event("visibilitychange"));
  trace.playResult("fulfilled");
  Object.assign(media, { paused: false, currentTime: 220, readyState: 4 });
  for (let i = 0; i < 20; i++) media.dispatchEvent(new Event("timeupdate"));
  assert.deepEqual(events.map(e => e.phase), ["ended", "advance_ready", "play_requested", "after_5s", "foreground", "play_resolved", "first_progress"]);
  trace.dispose(); const length = events.length;
  media.dispatchEvent(new Event("playing")); trace.mark("error"); t.mock.timers.tick(10000);
  assert.equal(events.length, length);
});
