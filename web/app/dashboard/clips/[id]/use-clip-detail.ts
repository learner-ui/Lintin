"use client";

import type { ListDraft } from "../../lists/list-editor";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../../../lib/api";
import type { NamedList } from "../../episodes/[id]/episode-types";
import type { ClipSummary } from "./clip-summary-contract";
import type { ClipDetailData } from "./clip-detail-types";
export type { ClipDetailData } from "./clip-detail-types";

export function useClipDetail(clipId: string) {
  const [clip, setClip] = useState<ClipDetailData | null>(null);
  const [error, setError] = useState("");
  const [lists, setLists] = useState<NamedList[]>([]);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const request = useRef<AbortController | null>(null);
  const pending = useRef(false);
  const setSummary = useCallback((summary: ClipSummary | null) => {
    setClip(value => value?.id === clipId && value.summary !== summary ? { ...value, summary } : value);
  }, [clipId]);
  useEffect(() => {
    const controller = new AbortController(); request.current = controller;
    api<ClipDetailData>(`/api/clips/${encodeURIComponent(clipId)}`, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) { setClip(value); setError(""); } })
      .catch((reason: Error) => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [clipId, revision]);
  const loadLists = useCallback(async () => {
    const signal = request.current?.signal;
    const next = await api<NamedList[]>("/api/lists", { signal });
    if (!signal?.aborted) setLists(next);
  }, []);
  async function assign(list: NamedList | null) {
    if (pending.current) return;
    pending.current = true; setBusy(true);
    const signal = request.current?.signal;
    try {
      await api(list ? `/api/lists/${list.id}/clips/${clipId}` : `/api/clips/${clipId}/list`, { method: list ? "PUT" : "DELETE", signal });
      if (!signal?.aborted) setClip(value => value ? { ...value, list_id: list?.id ?? null, list_name: list?.name ?? null } : value);
    } finally { pending.current = false; if (!signal?.aborted) setBusy(false); }
  }
  async function createList(draft: ListDraft, signal: AbortSignal) {
    const list = await api<NamedList>("/api/lists", { method: "POST", signal, body: JSON.stringify(draft) });
    if (!signal?.aborted) setLists(items => [list, ...items]);
    return list;
  }
  async function remove(signal: AbortSignal) {
    await api(`/api/clips/${encodeURIComponent(clipId)}`, { method: "DELETE", signal });
  }
  return { clip: clip?.id === clipId ? clip : null, error, lists, busy, remove, loadLists, assign, createList, setSummary, retry: () => setRevision(value => value + 1) };
}
