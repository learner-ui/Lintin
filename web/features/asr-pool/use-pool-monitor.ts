"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { loadPoolSnapshot, type PoolSnapshot } from "./monitor";

export function usePoolMonitor() {
  const [snapshot, setSnapshot] = useState<PoolSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setError("");
    try {
      const next = await loadPoolSnapshot(controller.signal);
      if (!controller.signal.aborted) setSnapshot(next);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "ASR 服务暂时不可用。");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);
  useEffect(() => {
    const frame = requestAnimationFrame(() => void refresh());
    return () => { cancelAnimationFrame(frame); pending.current?.abort(); };
  }, [refresh]);
  return { snapshot, loading, error, refresh };
}
