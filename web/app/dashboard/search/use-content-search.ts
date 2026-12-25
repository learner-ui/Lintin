"use client";

import { useEffect, useState } from "react";
import type { ContentSearchBundle } from "../../../../packages/podcast-domain/src/content-search-ranking";
import type { ContentSearchPrepare } from "../../../../packages/podcast-domain/src/content-search-core";

/** Platform-neutral: the caller supplies the search transport (`createContentSearch`). */
export function useContentSearch(prepareContentSearch: ContentSearchPrepare, query: string, attempt: number) {
  const [state, setState] = useState<{
    key: string; bundle: ContentSearchBundle | null; pending: boolean; error: string;
  }>({ key: "", bundle: null, pending: false, error: "" });
  const key = `${query}:${attempt}`;
  useEffect(() => {
    if (!query.trim()) return;
    const controller = new AbortController();
    const current = (bundle: ContentSearchBundle, pending: boolean) => {
      if (!controller.signal.aborted) setState({ key, bundle, pending, error: "" });
    };
    void prepareContentSearch(query, {
      signal: controller.signal,
      force: attempt > 0,
      onProgress: bundle => current(bundle, true),
    }).then(bundle => current(bundle, false)).catch(error => {
      if (!controller.signal.aborted) setState({ key, bundle: null, pending: false, error: error instanceof Error ? error.message : "Search failed" });
    });
    return () => controller.abort();
  }, [prepareContentSearch, query, attempt, key]);
  const current = state.key === key;
  return {
    bundle: current ? state.bundle : null,
    error: current ? state.error : "",
    pending: Boolean(query.trim()) && (!current || state.pending),
    loading: Boolean(query.trim()) && (!current || (!state.bundle && state.pending)),
  };
}
