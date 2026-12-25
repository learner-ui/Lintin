import { useEffect, useMemo, useRef, useState } from 'react';
import type { PluginListenerHandle } from '@capacitor/core';
import { requireDevice } from '../library/native-library-plugin';
import { scopedPlaybackLibrary } from './scoped-playback-library';
import { emptyQueue, latestQueue, queueOrderRequest, queueResponse, readQueue } from './queue-contract';
import { savedListResponse } from './saved-list-contract';

export function useNativeQueue(scope = 'local') {
  const library = useMemo(() => scopedPlaybackLibrary(scope), [scope]);
  const [state, setState] = useState(emptyQueue);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const active = useRef<object | null>(null);
  const pending = useRef(false);
  useEffect(() => {
    const token = {};
    active.current = token;
    let listener: PluginListenerHandle | undefined;
    const alive = () => active.current === token;
    const fail = (error: unknown) => { if (alive()) setError(error instanceof Error ? error.message : '队列读取失败。'); };
    void (async () => {
      requireDevice();
      listener = await library.addListener('queueChanged', value => {
        if (!alive()) return;
        try { const next = readQueue(value); setState(previous => latestQueue(previous, next)); setReady(true); setError(null); }
        catch (error) { fail(error); }
      });
      if (!alive()) { await listener.remove(); return; }
      const initial = queueResponse(await library.queueState());
      if (alive()) { setState(previous => latestQueue(previous, initial)); setReady(true); }
    })().catch(fail);
    return () => {
      if (alive()) active.current = null;
      void listener?.remove().catch(() => { /* Bridge teardown owns any remaining native listener. */ });
    };
  }, [attempt, library]);

  async function command(action: 'next' | 'end' | 'remove', episodeID: number) {
    if (pending.current || !ready) return;
    pending.current = true; setBusy(true); setError(null);
    const token = active.current;
    try {
      requireDevice();
      const next = queueResponse(await library.queueCommand({ action, episodeID }));
      if (active.current === token) setState(previous => latestQueue(previous, next));
    } catch (error) {
      if (active.current === token) setError(error instanceof Error ? error.message : '队列更新失败。');
    } finally {
      pending.current = false;
      if (active.current === token) setBusy(false);
    }
  }
  async function mutate(operation: () => Promise<unknown>, requiresReady = true) {
    if (pending.current || (requiresReady && !ready) || !active.current) throw new Error('队列尚未就绪，请稍后重试。');
    const token = active.current;
    pending.current = true; setBusy(true); setError(null);
    try {
      requireDevice();
      const next = queueResponse(await operation());
      if (active.current === token) { setState(previous => latestQueue(previous, next)); setReady(true); }
    } catch (error) {
      if (active.current === token) setError(error instanceof Error ? error.message : '队列更新失败。');
      // The shared drawer must retain its error state rather than report false success.
      throw error;
    } finally {
      pending.current = false;
      if (active.current === token) setBusy(false);
    }
  }
  function reorder(episodeIDs: number[]) {
    const request = queueOrderRequest(state, episodeIDs);
    return mutate(() => library.reorderQueue(request));
  }
  const clear = () => mutate(() => library.clearQueue({ expectedRevision: state.revision }));
  const remove = (episodeID: number) => mutate(() => library.queueCommand({ action: 'remove', episodeID, expectedRevision: state.revision }));
  async function save(name: string) {
    if (pending.current || !ready || !active.current) throw new Error('队列尚未就绪，请稍后重试。');
    const token = active.current;
    pending.current = true; setBusy(true); setError(null);
    try {
      requireDevice();
      return savedListResponse(await library.saveQueueAsList({ name, expectedRevision: state.revision }));
    } catch (error) {
      if (active.current === token) setError(error instanceof Error ? error.message : '列表保存失败。');
      throw error;
    } finally {
      pending.current = false;
      if (active.current === token) setBusy(false);
    }
  }
  const refresh = () => mutate(() => library.queueState(), false);
  const enqueue = (action: 'next' | 'end', episodeID: number) => mutate(() => library.queueCommand({ action, episodeID }), false);
  return { state, error, busy, ready, command, enqueue, reorder, clear, remove, save, refresh,
    retry: () => { setError(null); setAttempt(value => value + 1); },
  };
}
