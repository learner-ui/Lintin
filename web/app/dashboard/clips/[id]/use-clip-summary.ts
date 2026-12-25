"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "../../../../lib/api";
import { validateAIProviderSettingsList } from "../../../../lib/api-response-validators";
import type { AIProvider } from "../../episodes/[id]/episode-types";
import { validateClipSummaryState, type ClipSummaryState } from "./clip-summary-contract";

/** Mounted per clip. Only confirm() can submit; reads and recovery never generate. */
export function useClipSummary(clipId: string) {
  const [state, setState] = useState<ClipSummaryState | null>(null);
  const [provider, setProvider] = useState<AIProvider | null>(null);
  const [error, setError] = useState("");
  const [operationError, setOperationError] = useState("");
  const [preparing, setPreparing] = useState(false);
  const [revision, setRevision] = useState(0);
  const lifetime = useRef<AbortController | null>(null);
  const statusRequest = useRef<AbortController | null>(null);
  const pending = useRef(false), preparingRef = useRef(false);
  const url = `/api/clips/${encodeURIComponent(clipId)}/summary`;

  useEffect(() => {
    const controller = new AbortController(); lifetime.current = controller;
    return () => controller.abort();
  }, [clipId]);
  useEffect(() => {
    const controller = new AbortController();
    statusRequest.current = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read() {
      if (controller.signal.aborted) return;
      try {
        const next = await api<ClipSummaryState>(url, { signal: controller.signal }, validateClipSummaryState);
        if (controller.signal.aborted) return;
        setState(next); setError("");
        if (next.status === "RUNNING") timer = setTimeout(() => void read(), 2500);
      } catch (reason) { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason)); }
    }
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [url, revision]);

  async function prepare() {
    if (pending.current || preparingRef.current || !state || state.status === "RUNNING" || state.status === "SUCCEEDED") return;
    const signal = lifetime.current?.signal;
    preparingRef.current = true; setPreparing(true); setError(""); setOperationError("");
    try {
      const providers = await api<AIProvider[]>("/api/ai/providers", { signal }, validateAIProviderSettingsList);
      if (signal?.aborted) return;
      const selected = providers.find(item => item.is_active && item.enabled && item.has_api_key && item.model);
      if (!selected) throw new Error("NO_ACTIVE_PROVIDER");
      setProvider(selected);
    } catch (reason) { if (!signal?.aborted) setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { preparingRef.current = false; if (!signal?.aborted) setPreparing(false); }
  }
  function confirm() {
    if (!provider || pending.current) return;
    const signal = lifetime.current?.signal;
    statusRequest.current?.abort();
    pending.current = true; setError(""); setOperationError(""); setState({ status: "RUNNING", summary: null });
    // Keep the request with this clip, not the closing confirmation dialog.
    void api<ClipSummaryState>(url, { method: "POST", signal, body: JSON.stringify({
      confirmed: true, provider_id: provider.id, request_id: crypto.randomUUID(),
    }) }, validateClipSummaryState).then(next => {
      if (!signal?.aborted) {
        setState(next);
        if (next.status === "RUNNING") setRevision(value => value + 1);
      }
    }).catch(reason => {
      // A lost response can still have succeeded. Reconcile through GET only.
      if (!signal?.aborted) { setOperationError(reason instanceof Error ? reason.message : String(reason)); setRevision(value => value + 1); }
    }).finally(() => { pending.current = false; });
  }
  return { state, error, operationError, provider, preparing, prepare, confirm, cancel: () => setProvider(null), retryRead: () => setRevision(value => value + 1) };
}
