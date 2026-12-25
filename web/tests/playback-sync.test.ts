import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error Node strips TypeScript without resolving extensionless imports.
import { PlaybackSync, type PlaybackState } from "../features/player/playback-sync.ts";
import type { PlayerApiRequest } from "../features/player/player-types";

function fixture() {
  const disk = new Map<string, string>();
  const storage = { getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => { disk.set(k, v); }, removeItem: (k: string) => { disk.delete(k); } };
  let state: PlaybackState = { episode_id: 1, play_position_seconds: 50,
    playback_revision: 1, playback_write_id: "initial", playback_finished: 0 };
  let offline = false; let loseResponse = false; let beforePut: (() => void) | undefined;
  const writes: Record<string, unknown>[] = [];
  const request = (async (_: string, init?: RequestInit) => {
    if (offline) throw new Error("offline");
    if (init?.method === "PUT") {
      const body = JSON.parse(init.body as string);
      assert.equal(body.expected_playback_revision, state.playback_revision);
      writes.push(body);
      beforePut?.();
      state = { ...state, play_position_seconds: body.play_position_seconds,
        playback_revision: state.playback_revision + 1, playback_write_id: body.playback_write_id };
      if (loseResponse) { loseResponse = false; throw new Error("lost acknowledgement"); }
    }
    return { ...state };
  }) as PlayerApiRequest;
  return { disk, storage, request, writes, state: () => state, setState: (s: Partial<PlaybackState>) => { state = { ...state, ...s }; },
    offline: (v: boolean) => { offline = v; }, loseResponse: () => { loseResponse = true; }, beforePut: (f: () => void) => { beforePut = f; } };
}

test("serial checkpoint coalescing preserves progress while a save is in flight", async () => {
  const f = fixture(); const sync = new PlaybackSync(f.request, "a", f.storage);
  sync.accept(f.state()); sync.checkpoint(1, 60);
  f.beforePut(() => sync.checkpoint(1, 65));
  await sync.flush();
  f.beforePut(() => {});
  await sync.flush();
  assert.equal(f.state().play_position_seconds, 65);
  assert.equal(f.writes.length, 2);
  assert.equal(f.disk.size, 0);
});

test("network failure survives reload and retries only the same account journal", async () => {
  const f = fixture(); const sync = new PlaybackSync(f.request, "a", f.storage);
  sync.accept(f.state()); sync.checkpoint(1, 88); f.offline(true);
  await assert.rejects(sync.flush());
  assert.equal(f.disk.size, 1); f.offline(false);
  await new PlaybackSync(f.request, "b", f.storage).flush();
  assert.equal(f.writes.length, 0);
  await new PlaybackSync(f.request, "a", f.storage).restore(1);
  assert.equal(f.state().play_position_seconds, 88);
  assert.equal(f.disk.size, 0);
});

test("lost acknowledgement does not duplicate writes after reload", async () => {
  const f = fixture(); const sync = new PlaybackSync(f.request, "a", f.storage);
  sync.accept(f.state()); sync.checkpoint(1, 99); f.loseResponse();
  await assert.rejects(sync.flush());
  const restored = await new PlaybackSync(f.request, "a", f.storage).restore(1);
  assert.equal(restored.play_position_seconds, 99);
  assert.equal(f.writes.length, 1);
  assert.equal(f.disk.size, 0);
});

test("later dirty checkpoint rebases a lost acknowledgement without losing its time", async () => {
  const f = fixture(); const sync = new PlaybackSync(f.request, "a", f.storage);
  sync.accept(f.state()); sync.checkpoint(1, 99);
  f.beforePut(() => sync.checkpoint(1, 105)); f.loseResponse();
  await assert.rejects(sync.flush()); f.beforePut(() => {});
  await new PlaybackSync(f.request, "a", f.storage).restore(1);
  assert.equal(f.state().play_position_seconds, 105);
});

test("a newer foreign revision defeats a stale zero checkpoint", async () => {
  const f = fixture(); const notices: string[] = [];
  const sync = new PlaybackSync(f.request, "a", f.storage, m => notices.push(m));
  sync.accept(f.state()); sync.checkpoint(1, 0);
  f.setState({ playback_revision: 3, playback_write_id: "other-browser", play_position_seconds: 300 });
  await sync.flush(); sync.checkpoint(1, 2); await sync.flush();
  assert.equal(f.writes.length, 0);
  assert.equal(f.state().play_position_seconds, 300);
  assert.equal(f.disk.size, 0);
  assert.ok(notices.some(m => m.includes("其他窗口")));
});

test("restored history and invalid times cannot write until playback is claimed", async () => {
  const f = fixture(); const sync = new PlaybackSync(f.request, "a", f.storage);
  await sync.restore(1); sync.checkpoint(1, 0); await sync.flush();
  sync.accept(f.state());
  for (const time of [NaN, Infinity, -1]) sync.checkpoint(1, time);
  await sync.flush(); assert.equal(f.writes.length, 0);
});

test("prepared next reads cannot write progress; provisional handoff suppresses checkpoints until confirmed", async () => {
  const f = fixture(); f.setState({ episode_id: 2, account_scope: "a", queued: 1 });
  const sync = new PlaybackSync(f.request, "a", f.storage);
  const next = await sync.previewNext(2, new AbortController().signal);
  sync.checkpoint(2, 55); await sync.flush(); assert.equal(f.writes.length, 0);
  sync.accept(next); sync.beginProvisional(2);
  assert.equal(sync.consumePreparedStart(2), true);
  sync.checkpoint(2, 57); await sync.flush(); assert.equal(f.writes.length, 0);
  sync.endProvisional(2); sync.checkpoint(2, 58); await sync.flush();
  assert.equal(f.writes.length, 1); assert.equal(f.state().play_position_seconds, 58);
});

test("next preparation rejects a different account without claiming it", async () => {
  const f = fixture(); f.setState({ account_scope: "other" });
  const sync = new PlaybackSync(f.request, "a", f.storage);
  await assert.rejects(sync.previewNext(1, new AbortController().signal));
  assert.equal(f.writes.length, 0);
});

test("an item removed from the queue cannot be prepared for immediate handoff", async () => {
  const f = fixture(); f.setState({ account_scope: "a", queued: 0 });
  const sync = new PlaybackSync(f.request, "a", f.storage);
  await assert.rejects(sync.previewNext(1, new AbortController().signal), /队列/);
  assert.equal(f.writes.length, 0);
});
