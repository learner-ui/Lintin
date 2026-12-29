import { useCallback, useEffect, useRef, useState } from "react";
import type { PlayerEpisode } from "./player-types";
import {
  clearPlayerQueue,
  fetchPlayerQueue,
  persistQueueOrder,
  removePlayerQueueEpisode,
  saveQueueAsList,
  type PlayerApiRequest,
} from "./player-queue-api";

type PlayerText = (zh: string, en: string) => string;

// A new array on every guest tick invalidates togglePlay and rebinds the global shortcuts.
const EMPTY_QUEUE: PlayerEpisode[] = [];
Object.freeze(EMPTY_QUEUE);

type UsePlayerQueueOptions = {
  current: PlayerEpisode | null;
  request: PlayerApiRequest;
  text: PlayerText;
  readOnly?: boolean;
  /** Guests browse without a session; the server queue stays unfetched. */
  enabled?: boolean;
  authorize?: () => boolean;
};

/** Owns queue loading and queue mutations while the provider keeps media state. */
export function usePlayerQueue({ current, request, readOnly = false, enabled = true, authorize }: UsePlayerQueueOptions) {
  const [queue, setQueue] = useState<PlayerEpisode[]>([]);
  const [queueError, setQueueError] = useState("");
  const pendingSelection = useRef<Promise<unknown>>(Promise.resolve());
  const revision = useRef(0);
  const pendingOperations = useRef(0);
  const operationVersion = useRef(0);
  const isQueueIdle = useCallback(() => pendingOperations.current === 0, []);
  const queueVersion = useCallback(() => operationVersion.current, []);
  const runQueueOperation = useCallback(<T,>(operation: () => Promise<T>): Promise<T> => {
    pendingOperations.current++;
    operationVersion.current++;
    const result = pendingSelection.current.then(operation).finally(() => { pendingOperations.current--; });
    pendingSelection.current = result.catch(() => undefined);
    return result;
  }, []);

  const refreshQueue = useCallback(async () => {
    if (!enabled) return;
    const version = ++revision.current;
    try {
      const result = await fetchPlayerQueue(request);
      if (version === revision.current) { setQueue(result); setQueueError(""); }
      return result;
    } catch (error) {
      if (version === revision.current) setQueueError(error instanceof Error ? error.message : "Could not load queue");
    }
  }, [request, enabled]);

  const addToQueue = useCallback((episodeId: number, position: "next" | "end") => runQueueOperation(async () => {
    if (readOnly) { authorize?.(); throw new Error("登录后才能管理队列。"); }
    await request(`/api/episodes/${episodeId}/state`, { method: "PUT",
      body: JSON.stringify({ queued: true, queue_action: position,
        queue_after_episode_id: position === "next" ? current?.id : undefined }) });
    await refreshQueue();
  }), [runQueueOperation, readOnly, authorize, request, current?.id, refreshQueue]);

  useEffect(() => {
    if (!enabled) return;
    const timer = window.setTimeout(() => void refreshQueue(), 0);
    return () => window.clearTimeout(timer);
  }, [refreshQueue, enabled]);

  const saveQueueAsListAction = useCallback(async (name: string) => {
    if (!name?.trim()) return;
    if (readOnly) { authorize?.(); throw new Error("登录后才能保存队列。"); }
    const items = current && !queue.some((item) => item.id === current.id) ? [current, ...queue] : queue;
    await saveQueueAsList(request, name.trim(), items);
  }, [current, queue, request, readOnly, authorize]);

  const reorderQueue = useCallback(async (items: PlayerEpisode[]) => {
    if (readOnly) { authorize?.(); throw new Error("登录后才能调整队列。"); }
    await runQueueOperation(async () => {
      await persistQueueOrder(request, items, current, queue);
      await refreshQueue();
    });
  }, [current, queue, refreshQueue, request, readOnly, authorize, runQueueOperation]);

  const clearQueue = useCallback(async () => {
    if (readOnly) { authorize?.(); throw new Error("登录后才能管理队列。"); }
    await runQueueOperation(async () => {
      await clearPlayerQueue(request, queue);
      await refreshQueue();
    });
  }, [queue, refreshQueue, request, readOnly, authorize, runQueueOperation]);

  const removeQueueEpisode = useCallback(async (episode: PlayerEpisode) => {
    if (readOnly) { authorize?.(); throw new Error("登录后才能管理队列。"); }
    return runQueueOperation(async () => {
      const version = ++revision.current;
      await removePlayerQueueEpisode(request, episode.id);
      const remaining = await fetchPlayerQueue(request);
      if (version === revision.current) { setQueue(remaining); setQueueError(""); }
      return remaining;
    });
  }, [request, readOnly, authorize, runQueueOperation]);

  // Disabled reads stay unfetched and empty; mutations are already blocked by readOnly.
  return {
    clearQueue,
    queue: enabled ? queue : EMPTY_QUEUE,
    queueError: enabled ? queueError : "",
    runQueueOperation,
    isQueueIdle,
    queueVersion,
    addToQueue,
    refreshQueue,
    reorderQueue,
    removeQueueEpisode,
    saveQueueAsList: saveQueueAsListAction,
  };
}
