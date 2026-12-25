"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";

type ShareState = { enabled: boolean; path: string | null };
export function useLibraryShare(resource: "lists" | "clips", id: number | string) {
  const [share, setShare] = useState<ShareState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const controller = useRef<AbortController | null>(null);
  const pending = useRef(false);
  useEffect(() => {
    const request = new AbortController(); controller.current = request;
    api<ShareState>(`/api/${resource}/${encodeURIComponent(id)}/share`, { signal: request.signal }).then(value => { if (!request.signal.aborted) setShare(value); }).catch(reason => { if (!request.signal.aborted) setError(String(reason.message || reason)); });
    return () => request.abort();
  }, [resource, id, attempt]);
  function retry() {
    if (pending.current) return;
    controller.current?.abort();
    setError(""); setShare(null); setAttempt(value => value + 1);
  }
  async function toggle() {
    if (!share || pending.current) return;
    pending.current = true; setBusy(true); setError("");
    const signal = controller.current?.signal;
    try { const next = await api<ShareState>(`/api/${resource}/${encodeURIComponent(id)}/share`, { method: "PUT", signal, body: JSON.stringify({ enabled: !share.enabled }) }); if (!signal?.aborted) setShare(next); }
    catch (reason) { if (!signal?.aborted) setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { pending.current = false; if (!signal?.aborted) setBusy(false); }
  }
  return { share, busy, error, toggle, retry };
}
