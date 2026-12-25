"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type TimedPresenceState = "unmounted" | "open" | "closed";

export function useTimedPresence(exitDurationMs: number) {
  const [state, setState] = useState<TimedPresenceState>("unmounted");
  const stateRef = useRef<TimedPresenceState>("unmounted");
  const closeTimerRef = useRef<number | null>(null);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current === null) return;
    window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  }, []);

  const updateState = useCallback((nextState: TimedPresenceState) => {
    stateRef.current = nextState;
    setState(nextState);
  }, []);

  const open = useCallback(() => {
    clearCloseTimer();
    updateState("open");
  }, [clearCloseTimer, updateState]);

  const close = useCallback(() => {
    if (stateRef.current === "unmounted" || stateRef.current === "closed") return;
    clearCloseTimer();
    updateState("closed");
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      updateState("unmounted");
    }, exitDurationMs);
  }, [clearCloseTimer, exitDurationMs, updateState]);

  useEffect(() => clearCloseTimer, [clearCloseTimer]);

  return {
    state,
    isMounted: state !== "unmounted",
    isOpen: state === "open",
    open,
    close,
  };
}
