import { idlePlayer, latestPlayerState, readPlayerState, requirePlayerCapability, type NativePlayerState } from './player-contract.ts';

type Listener = { remove(): Promise<void> };
export type PlayerConnectionPort = {
  capabilities(): Promise<unknown>;
  playerState(): Promise<unknown>;
  addListener(event: 'playerStateChanged', callback: (value: unknown) => void): Promise<Listener>;
};

function responseState(value: unknown) {
  if (!value || typeof value !== 'object' || !('state' in value)) throw new Error('缺少原生播放状态。');
  return readPlayerState(value.state);
}

/** One subscription lifetime. Only an explicit snapshot may establish a new native session. */
export function createPlayerConnection(port: PlayerConnectionPort, onState: (state: NativePlayerState) => void, onError: (message: string | null) => void) {
  let state = idlePlayer;
  let stopped = false;
  let ready = false;
  let listener: Listener | undefined;
  let reading: Promise<void> | undefined;
  let reread = false;
  const MAX_RETIRED_SESSIONS = 32;
  const retired = new Set<string>();
  const retireSession = (sessionId: string) => {
    retired.delete(sessionId);
    retired.add(sessionId);
    while (retired.size > MAX_RETIRED_SESSIONS) {
      const oldest = retired.values().next().value;
      if (oldest === undefined) break;
      retired.delete(oldest);
    }
  };
  const fail = (error: unknown) => { if (!stopped) onError(error instanceof Error ? error.message : '播放器连接失败。'); };
  const publish = (next: NativePlayerState) => {
    if (next !== state) { state = next; onState(state); }
  };
  const accept = (next: NativePlayerState, authoritative: boolean) => {
    if (stopped || retired.has(next.sessionId!)) return;
    if (next.sessionId === state.sessionId) publish(latestPlayerState(state, next));
    else if (authoritative) {
      if (state.sessionId) retireSession(state.sessionId);
      publish(next);
    } else void refresh();
  };
  function refresh(): Promise<void> {
    if (stopped || !ready) return Promise.resolve();
    reread = true;
    if (reading) return reading;
    reading = (async () => {
      do {
        reread = false;
        const next = responseState(await port.playerState());
        if (!stopped) accept(next, true);
      } while (reread && !stopped);
      if (!stopped) onError(null);
    })().catch(fail).finally(() => { reading = undefined; });
    return reading;
  }
  async function start() {
    try {
      requirePlayerCapability(await port.capabilities());
      if (stopped) return;
      listener = await port.addListener('playerStateChanged', value => {
        if (stopped) return;
        try { accept(readPlayerState(value), false); } catch (error) { fail(error); }
      });
      if (stopped) { await listener.remove(); return; }
      ready = true;
      await refresh();
    } catch (error) { fail(error); }
  }
  async function run(operation: () => Promise<unknown>, propagateError = false) {
    if (stopped) {
      if (propagateError) throw new Error('播放器连接已关闭。');
      return;
    }
    onError(null);
    try {
      if (!ready) throw new Error('播放器尚未连接，请稍后重试。');
      const next = responseState(await operation());
      accept(next, false);
      if (propagateError && next.status === 'failed') throw new Error(next.error ?? '播放失败，请重试。');
    } catch (error) { fail(error); if (propagateError) throw error; }
  }
  function dispose() {
    stopped = true;
    ready = false;
    // WebView teardown owns any listener whose asynchronous removal fails; never pause Native here.
    void listener?.remove().catch(() => undefined);
  }
  return { start, refresh, run, dispose };
}
