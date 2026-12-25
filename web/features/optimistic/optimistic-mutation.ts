export type OptimisticTransaction = {
  id: number;
  signal: AbortSignal;
  isLatest: () => boolean;
  commitServer: <T>(value: T, currentCommitted: T) => T;
  finish: () => void;
};

/**
 * Coordinates optimistic UI mutations without disabling controls during RTT:
 * - Every user toggle dispatches immediately and receives its own AbortSignal.
 * - Out-of-order older responses cannot overwrite a newer optimistic toggle.
 * - Server successes advance the last confirmed baseline in request order so
 *   that if the latest request fails, rollback always restores server truth.
 */
export function createOptimisticSequencer() {
  let latestSeq = 0;
  let committedSeq = 0;
  const controllers = new Set<AbortController>();

  return {
    begin(): {
      id: number;
      signal: AbortSignal;
      isLatest: () => boolean;
      shouldAdvanceCommitted: () => boolean;
      markCommitted: () => void;
      finish: () => void;
    } {
      const id = ++latestSeq;
      const controller = new AbortController();
      controllers.add(controller);
      return {
        id,
        signal: controller.signal,
        isLatest: () => id === latestSeq && !controller.signal.aborted,
        shouldAdvanceCommitted: () => !controller.signal.aborted && id >= committedSeq,
        markCommitted: () => { if (id > committedSeq) committedSeq = id; },
        finish: () => { controllers.delete(controller); },
      };
    },
    abortAll() {
      ++latestSeq;
      committedSeq = latestSeq;
      for (const controller of controllers) controller.abort();
      controllers.clear();
    },
  };
}
