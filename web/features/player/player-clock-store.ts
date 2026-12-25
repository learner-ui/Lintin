export type PlayerClockStore = {
  getTime: () => number;
  setTime: (seconds: number) => void;
  subscribe: (listener: () => void) => () => void;
};

/** Isolates high-frequency playback clock ticks from stable player controls. */
export function createPlayerClockStore(initialSeconds = 0): PlayerClockStore {
  let current = initialSeconds;
  const listeners = new Set<() => void>();
  return {
    getTime: () => current,
    setTime(seconds: number) {
      if (Object.is(current, seconds)) return;
      current = seconds;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
