"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";

// The route owns eligibility; the persistent player consumes it without a
// duplicate detail request. Route identity prevents an old page affecting a new one.
let active: { episodeId: number; ready: boolean | undefined } | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const notify = () => { for (const listener of listeners) listener(); };
const serverSnapshot = () => undefined;

export function usePublishWorkspaceAvailability(episodeId: number, ready: boolean | undefined) {
  useLayoutEffect(() => {
    const entry = { episodeId, ready };
    active = entry;
    notify();
    return () => {
      if (active !== entry) return;
      active = null;
      notify();
    };
  }, [episodeId, ready]);
}

export function useWorkspaceAvailability(episodeId: number) {
  return useSyncExternalStore(subscribe, () => active?.episodeId === episodeId ? active.ready : undefined, serverSnapshot);
}
