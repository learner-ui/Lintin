"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../../lib/api";
import type { NamedList } from "../episodes/[id]/episode-types";

import type { LibraryClip } from "./library-clip-types";
export type { LibraryClip } from "./library-clip-types";

export function useLibraryClips() {
  const [clips, setClips] = useState<LibraryClip[]>([]);
  const [lists, setLists] = useState<NamedList[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const readRequest = useRef<AbortController | null>(null);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  const pending = useRef(false);

  const refresh = useCallback(() => {
    readRequest.current?.abort();
    const request = new AbortController(); readRequest.current = request;
    return Promise.resolve().then(() => {
      if (request.signal.aborted) return null;
      setRefreshing(true);
      return api<LibraryClip[]>("/api/clips?limit=500", { signal: request.signal });
    })
      .then((data) => { if (!request.signal.aborted && data) { setClips(data); setError(""); } })
      .catch((reason: Error) => { if (!request.signal.aborted) setError(reason.message); })
      .finally(() => { if (!request.signal.aborted) { setLoading(false); setRefreshing(false); } });
  }, []);
  useEffect(() => {
    const lifetime = new AbortController(); controller.current = lifetime;
    void refresh();
    return () => { lifetime.abort(); readRequest.current?.abort(); };
  }, [refresh]);

  const loadLists = useCallback(async () => {
    const signal = controller.current?.signal;
    const result = await api<NamedList[]>("/api/lists", { signal });
    if (!signal?.aborted) setLists(result);
  }, []);

  const mutate = useCallback(async (clip: LibraryClip, list: NamedList | null | undefined, operationSignal?: AbortSignal) => {
    if (pending.current) throw new Error("An operation is already in progress");
    pending.current = true;
    const signal = operationSignal && controller.current ? AbortSignal.any([operationSignal, controller.current.signal]) : operationSignal || controller.current?.signal;
    try {
      const removing = list === undefined;
      const path = removing ? `/api/clips/${clip.id}` : list ? `/api/lists/${list.id}/clips/${clip.id}` : `/api/clips/${clip.id}/list`;
      await api(path, { method: list ? "PUT" : "DELETE", signal });
      if (!signal?.aborted) {
        readRequest.current?.abort(); setRefreshing(false);
        setClips((items) => removing ? items.filter((item) => item.id !== clip.id) : items.map((item) => item.id === clip.id ? { ...item, list_id: list?.id ?? null, list_name: list?.name ?? null } : item));
      }
    } finally { pending.current = false; }
  }, []);

  return { clips, lists, loading, refreshing, refresh, error, loadLists, mutate };
}
