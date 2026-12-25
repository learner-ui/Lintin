import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node type stripping needs the explicit extension.
import { MediaVolume } from "../features/player/media-volume.ts";

test("normal browsers change real media volume without a Web Audio graph", async () => {
  const audio = { volume: 1 } as HTMLMediaElement;
  const control = new MediaVolume([audio], () => { throw new Error("unneeded graph"); });
  await control.set(0.25);
  assert.equal(audio.volume, 0.25);
  assert.equal(control.needsGain, false);
});

test("ordinary and automatic playback select a playback audio session without touching volume", async () => {
  const audio = { volume: 1 } as HTMLMediaElement;
  let type = "auto", writes = 0;
  const session = { get type() { return type; }, set type(next: string) { writes++; type = next; } };
  const control = new MediaVolume([audio], () => { throw Error("must not create a graph"); }, session);
  assert.equal(session.type, "auto");
  await control.resume();
  assert.equal(session.type, "playback");
  assert.equal(writes, 1, "next tracks keep the existing native session configuration");
  await control.resume();
  assert.equal(session.type, "playback");
  assert.equal(audio.volume, 1);
  assert.equal(writes, 1, "repeated preparation does not reconfigure the native session");
  control.dispose(); assert.equal(session.type, "auto");
});

test("an unsupported AudioSession setter does not stop normal playback preparation", async () => {
  const session = { get type() { return "auto"; }, set type(_value: string) { throw Error("unsupported"); } };
  const control = new MediaVolume([{ volume: 1 } as HTMLMediaElement], undefined, session);
  await control.resume();
  control.dispose();
});

test("iOS ignored volume uses one graph, resumes under the gesture and applies actual gain", async () => {
  const audio = { get volume() { return 1; }, set volume(_v: number) { /* iOS */ } } as HTMLMediaElement;
  let value = 1, sources = 0, resumes = 0;
  const context = { state: "suspended", currentTime: 0, destination: {},
    createGain: () => ({ connect() {}, gain: { setTargetAtTime(v: number) { value = v; } } }),
    createMediaElementSource: () => { sources++; return { connect() {} }; },
    async resume() { resumes++; this.state = "running"; }, async close() {},
  };
  const session = { type: "auto" };
  const control = new MediaVolume([audio], () => context as unknown as AudioContext, session);
  assert.equal(control.needsGain, true);
  await control.set(0.25);
  assert.equal(session.type, "playback");
  assert.equal(value, 0.25); assert.equal(audio.volume, 1);
  await control.set(0);
  assert.equal(value, 0); assert.equal(sources, 1); assert.equal(resumes, 1);
  context.state = "suspended";
  await control.resume(); assert.equal(resumes, 2);
  control.dispose(); assert.equal(session.type, "auto");
});
