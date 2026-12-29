import { useSyncExternalStore } from 'react';
import { idlePlayer, type NativeClipReview, type NativePlayerState } from './player-contract.ts';

export type MobilePlayerClockSnapshot = {
  episodeID: number | null;
  position: number;
  duration: number | null;
  status: NativePlayerState['status'];
  clipPosition: number;
  clipDuration: number | null;
  clipStatus: NativePlayerState['status'] | null;
};

export type MobilePlayerClockStore = {
  getSnapshot: () => MobilePlayerClockSnapshot;
  getPosition: () => number;
  getClipPosition: () => number;
  update: (state: NativePlayerState) => void;
  subscribe: (listener: () => void) => () => void;
};

const NOOP_SUBSCRIBE = () => () => undefined;

function toClockSnapshot(state: NativePlayerState): MobilePlayerClockSnapshot {
  return {
    episodeID: state.episodeID,
    position: state.position,
    duration: state.duration,
    status: state.status,
    clipPosition: state.clipReview?.position ?? 0,
    clipDuration: state.clipReview?.duration ?? null,
    clipStatus: state.clipReview?.status ?? null,
  };
}

function sameClockSnapshot(a: MobilePlayerClockSnapshot, b: MobilePlayerClockSnapshot): boolean {
  return a.episodeID === b.episodeID
    && Object.is(a.position, b.position)
    && Object.is(a.duration, b.duration)
    && a.status === b.status
    && Object.is(a.clipPosition, b.clipPosition)
    && Object.is(a.clipDuration, b.clipDuration)
    && a.clipStatus === b.clipStatus;
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function hasClipReviewStructureChanged(
  prev: NativeClipReview | null,
  next: NativeClipReview | null,
): boolean {
  if (prev === next) return false;
  if (!prev || !next) return true;
  return prev.clipID !== next.clipID
    || prev.index !== next.index
    || prev.autoplayNext !== next.autoplayNext
    || prev.status !== next.status
    || !Object.is(prev.duration, next.duration)
    || prev.error !== next.error
    || !sameStringArray(prev.clipIDs, next.clipIDs);
}

/**
 * Returns true ONLY when a non-clock structural field of `NativePlayerState` changed.
 * High-frequency `position`, `clipReview.position`, and steady `sequence >= 1` ticks
 * return false so structural React contexts (`MobilePlaybackContext`) do 0 re-renders/sec.
 */
export function hasStructuralPlayerStateChanged(
  prev: NativePlayerState,
  next: NativePlayerState,
): boolean {
  if (prev === next) return false;
  return prev.schemaVersion !== next.schemaVersion
    || prev.sessionId !== next.sessionId
    || (prev.sequence === 0) !== (next.sequence === 0)
    || prev.episodeID !== next.episodeID
    || prev.title !== next.title
    || prev.status !== next.status
    || !Object.is(prev.duration, next.duration)
    || !Object.is(prev.rate, next.rate)
    || !Object.is(prev.volume, next.volume)
    || prev.error !== next.error
    || prev.hasPrevious !== next.hasPrevious
    || prev.hasNext !== next.hasNext
    || prev.youtubeVideoID !== next.youtubeVideoID
    || hasClipReviewStructureChanged(prev.clipReview, next.clipReview);
}

export function createMobilePlayerClockStore(initial: NativePlayerState = idlePlayer): MobilePlayerClockStore {
  let current = toClockSnapshot(initial);
  const listeners = new Set<() => void>();

  return {
    getSnapshot: () => current,
    getPosition: () => current.position,
    getClipPosition: () => current.clipPosition,
    update(state: NativePlayerState) {
      const next = toClockSnapshot(state);
      if (sameClockSnapshot(current, next)) return;
      current = next;
      listeners.forEach(listener => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function useMobilePlayerPosition(clock: MobilePlayerClockStore, enabled = true): number {
  return useSyncExternalStore(
    enabled ? clock.subscribe : NOOP_SUBSCRIBE,
    () => (enabled ? clock.getPosition() : 0),
    () => 0,
  );
}

export function useMobileClipReviewPosition(clock: MobilePlayerClockStore, enabled = true): number {
  return useSyncExternalStore(
    enabled ? clock.subscribe : NOOP_SUBSCRIBE,
    () => (enabled ? clock.getClipPosition() : 0),
    () => 0,
  );
}

/** Read the whole-second cursor without subscribing or borrowing another episode's time. */
export function readMobileEpisodeSecond(clock: MobilePlayerClockStore, episodeID: number): number {
  const snapshot = clock.getSnapshot();
  return snapshot.episodeID === episodeID ? Math.floor(snapshot.position) : 0;
}

/**
 * Subscribes to the clock ONLY when `isCurrent` is true, and quantizes to integer seconds (`<= 1Hz`)
 * so row/header progress bars never re-render at 4Hz and non-active rows do 0 re-renders.
 */
export function useMobileQuantizedEpisodePosition(
  clock: MobilePlayerClockStore,
  episodeID: number,
  isCurrent: boolean,
): number {
  return useSyncExternalStore(
    isCurrent ? clock.subscribe : NOOP_SUBSCRIBE,
    () => isCurrent ? readMobileEpisodeSecond(clock, episodeID) : 0,
    () => 0,
  );
}
