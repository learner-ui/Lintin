"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PlayerQueueAddition, PlayerQueueFeedback } from "./player-types";

export const PLAYER_QUEUE_FEEDBACK_HOLD_MS = 200;
export const PLAYER_QUEUE_FEEDBACK_EXIT_MS = 700;
export const PLAYER_QUEUE_FEEDBACK_REMOVE_MS =
  PLAYER_QUEUE_FEEDBACK_HOLD_MS + PLAYER_QUEUE_FEEDBACK_EXIT_MS + 50;

export function beginPlayerQueueFeedback(
  item: PlayerQueueAddition,
  id: number,
): PlayerQueueFeedback {
  return { ...item, id, phase: "holding" };
}

export function leavePlayerQueueFeedback(
  current: PlayerQueueFeedback | null,
  id: number,
): PlayerQueueFeedback | null {
  return current?.id === id ? { ...current, phase: "leaving" } : current;
}

export function removePlayerQueueFeedback(
  current: PlayerQueueFeedback | null,
  id: number,
): PlayerQueueFeedback | null {
  return current?.id === id ? null : current;
}

export function usePlayerQueueFeedback() {
  const [feedback, setFeedback] = useState<PlayerQueueFeedback | null>(null);
  const nextIdRef = useRef(0);
  const timersRef = useRef<number[]>([]);

  const clearTimers = useCallback(() => {
    for (const timer of timersRef.current) window.clearTimeout(timer);
    timersRef.current = [];
  }, []);

  const showQueueAddition = useCallback((item: PlayerQueueAddition) => {
    clearTimers();
    const id = ++nextIdRef.current;
    setFeedback(beginPlayerQueueFeedback(item, id));
    timersRef.current = [
      window.setTimeout(() => {
        setFeedback((current) => leavePlayerQueueFeedback(current, id));
      }, PLAYER_QUEUE_FEEDBACK_HOLD_MS),
      window.setTimeout(() => {
        setFeedback((current) => removePlayerQueueFeedback(current, id));
        timersRef.current = [];
      }, PLAYER_QUEUE_FEEDBACK_REMOVE_MS),
    ];
  }, [clearTimers]);

  useEffect(() => clearTimers, [clearTimers]);

  return { feedback, showQueueAddition };
}
