import assert from 'node:assert/strict';
import test from 'node:test';
import { createPlayerConnection } from '../src/player/player-connection.ts';
import { idlePlayer, type NativePlayerState } from '../src/player/player-contract.ts';

const a = '11111111-1111-4111-8111-111111111111';
const b = '22222222-2222-4222-8222-222222222222';
const snapshot = (sessionId = a, sequence = 1, position = 0): NativePlayerState => ({ ...idlePlayer, sessionId, sequence, episodeID: 1, status: 'playing', position });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function fixture() {
  const states: NativePlayerState[] = [];
  const errors: (string | null)[] = [];
  const calls: string[] = [];
  let event: (value: unknown) => void = () => undefined;
  let get = async (): Promise<unknown> => ({ state: snapshot() });
  const port = {
    capabilities: async (): Promise<unknown> => { calls.push('capabilities'); return { schemaVersion: 1, capabilities: ['player.snapshot.session-sequence.v1', 'player.settings.v1'] }; },
    addListener: async (_: 'playerStateChanged', callback: (value: unknown) => void) => {
      calls.push('subscribe'); event = callback;
      return { remove: async () => { calls.push('remove'); } };
    },
    playerState: () => { calls.push('snapshot'); return get(); },
  };
  const connection = createPlayerConnection(port, state => states.push(state), error => errors.push(error));
  return { connection, port, states, errors, calls, emit: (value: unknown) => event(value), get: (next: typeof get) => { get = next; } };
}

test('subscription precedes snapshot; newer events beat late command and read replies', async () => {
  const f = fixture(); await f.connection.start();
  assert.deepEqual(f.calls, ['capabilities', 'subscribe', 'snapshot']);
  const read = deferred<unknown>(); f.get(() => read.promise);
  const refresh = f.connection.refresh();
  const command = deferred<unknown>(); const running = f.connection.run(() => command.promise);
  f.emit(snapshot(a, 10, 40));
  read.resolve({ state: snapshot(a, 2, 1) }); command.resolve({ state: snapshot(a, 3, 2) });
  await Promise.all([refresh, running]);
  assert.equal(f.states.at(-1)?.position, 40);
  f.connection.dispose(); assert.equal(f.calls.at(-1), 'remove');
});

test('new session event requires authoritative read; old session can never return', async () => {
  const f = fixture(); await f.connection.start();
  const read = deferred<unknown>(); f.get(() => read.promise);
  f.emit(snapshot(b, 2, 5));
  assert.equal(f.states.at(-1)?.sessionId, a);
  read.resolve({ state: snapshot(b, 3, 6) }); await f.connection.refresh();
  assert.equal(f.states.at(-1)?.sessionId, b);
  f.emit(snapshot(a, 999, 999));
  await f.connection.run(async () => ({ state: snapshot(a, 1000, 1000) }));
  f.get(async () => ({ state: snapshot(a, 1001, 1001) })); await f.connection.refresh();
  assert.equal(f.states.at(-1)?.position, 6);
  f.connection.dispose();
});

test('event during initial delayed read forces a fresh read without losing its newer clock', async () => {
  const f = fixture(); const read = deferred<unknown>(); f.get(() => read.promise);
  const starting = f.connection.start();
  await new Promise(resolve => setImmediate(resolve));
  f.emit(snapshot(a, 4, 12));
  f.get(async () => ({ state: snapshot(a, 5, 13) }));
  read.resolve({ state: snapshot(a, 1, 0) }); await starting;
  assert.equal(f.states.at(-1)?.position, 13);
  assert.equal(f.calls.filter(x => x === 'snapshot').length, 2);
  f.connection.dispose();
});

test('disposed lifetimes discard late success, errors, events and commands', async () => {
  const f = fixture(); await f.connection.start();
  const command = deferred<unknown>(); const running = f.connection.run(() => command.promise);
  const read = deferred<unknown>(); f.get(() => read.promise); const refresh = f.connection.refresh();
  f.connection.dispose(); const count = f.states.length; const errors = f.errors.length;
  command.resolve({ state: snapshot(a, 9, 9) }); read.reject(new Error('late error'));
  f.emit(snapshot(a, 10, 10)); await Promise.all([running, refresh]);
  await f.connection.run(async () => { assert.fail('disposed connection issued command'); });
  assert.equal(f.states.length, count); assert.equal(f.errors.length, errors);
});

test('protocol mismatch refuses subscription; snapshot failure preserves state and explicit refresh recovers', async () => {
  const wrong = fixture(); wrong.port.capabilities = async () => ({ schemaVersion: 9 });
  await wrong.connection.start(); assert.deepEqual(wrong.calls, []); assert.match(wrong.errors[0]!, /协议不兼容/);
  const f = fixture(); await f.connection.start();
  f.get(async () => { throw new Error('offline'); }); await f.connection.refresh();
  assert.equal(f.states.at(-1)?.sequence, 1); assert.equal(f.errors.at(-1), 'offline');
  f.get(async () => ({ state: snapshot(a, 9, 50) })); await f.connection.refresh();
  assert.equal(f.states.at(-1)?.position, 50); assert.equal(f.errors.at(-1), null);
  f.connection.dispose(); wrong.connection.dispose();
});

test('async listener completion after unmount removes itself and never reads or publishes', async () => {
  const f = fixture(); const listener = deferred<{ remove(): Promise<void> }>();
  f.port.addListener = () => listener.promise;
  const started = f.connection.start(); await new Promise(resolve => setImmediate(resolve));
  f.connection.dispose(); let removed = 0;
  listener.resolve({ remove: async () => { removed++; } }); await started;
  assert.equal(removed, 1); assert.equal(f.states.length, 0);
  assert.equal(f.calls.includes('snapshot'), false);
});

test('checked actions report failure to their dialog and never claim success after disposal', async () => {
  const f = fixture(); await f.connection.start();
  await assert.rejects(f.connection.run(async () => { throw new Error('media unavailable'); }, true), /media unavailable/);
  assert.equal(f.errors.at(-1), 'media unavailable');
  await assert.rejects(f.connection.run(async () => ({ state: { ...snapshot(a, 2), status: 'failed', error: 'decode failed' } }), true), /decode failed/);
  assert.equal(f.states.at(-1)?.status, 'failed');
  f.connection.dispose();
  await assert.rejects(f.connection.run(async () => { assert.fail('disposed command'); }, true), /连接已关闭/);
});

test('retired session history stays bounded across many session rotations while blocking recent retired sessions', async () => {
  const f = fixture();
  await f.connection.start();
  for (let i = 1; i <= 40; i += 1) {
    const sid = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    f.get(async () => ({ state: snapshot(sid, i, i) }));
    await f.connection.refresh();
  }
  const latestSid = '00000000-0000-4000-8000-000000000040';
  const recentRetired = '00000000-0000-4000-8000-000000000039';
  assert.equal(f.states.at(-1)?.sessionId, latestSid);
  f.emit(snapshot(recentRetired, 999, 999));
  assert.equal(f.states.at(-1)?.sessionId, latestSid);
  f.connection.dispose();
});
