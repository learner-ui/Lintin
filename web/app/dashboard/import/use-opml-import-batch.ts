"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { importSourceUrl, parseOpml, type OpmlFeed } from "../../../lib/import-source";

export type ImportFeed = OpmlFeed & {
  status: "validating" | "ready" | "invalid" | "importing" | "success" | "failed";
  image_url?: string | null; error?: string; jobId?: string; podcastId?: number;
};

/** Platform I/O for one OPML batch: Web calls `/api` (import job + polling), iOS the native importer. */
export type OpmlImportPort = {
  /** Read-only metadata preview; never imports, downloads audio or runs ASR/AI. */
  preview(url: string, signal: AbortSignal): Promise<{ title: string; image_url: string | null }>;
  /** Submit (or resume `feed.jobId`) and wait. `queued` records the resumable job before waiting. Reject with
   * `OpmlImportFailure` for a definite failure; any other rejection leaves the feed importing and resumable. */
  run(feed: ImportFeed, queued: (jobId: string) => void, signal: AbortSignal): Promise<{ podcastId?: number }>;
  enableNotifications(podcastId: number, signal: AbortSignal): Promise<void>;
};

/** The import itself finished unsuccessfully (not a transport interruption). */
export class OpmlImportFailure extends Error {}

/** One page-owned batch; closing the preview keeps validation/import alive. */
export function useOpmlImportBatch(port: OpmlImportPort) {
  const [feeds, setFeeds] = useState<ImportFeed[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const controller = useRef<AbortController | null>(null);
  const running = useRef(false);
  const mounted = useRef(true);
  const generation = useRef(0);

  useEffect(() => {
    mounted.current = true;
    try {
      const source = sessionStorage.getItem("shengzhi-opml-draft");
      if (source) {
        const parsed: unknown = JSON.parse(source);
        if (Array.isArray(parsed) && parsed.length <= 500 && parsed.every(feed => feed && typeof feed.url === "string" && importSourceUrl(feed.url) && typeof feed.title === "string" && typeof feed.selected === "boolean" && ["public", "private"].includes(feed.visibility) && ["ready", "invalid", "success", "failed", "importing"].includes(feed.status))) {
          queueMicrotask(() => { if (mounted.current) {setFeeds(parsed); setSaved(source);} });
        }
      }
    } catch { /* Session storage is optional; a blocked draft never triggers imports. */ }
    return () => { mounted.current = false; controller.current?.abort(); };
  }, []);

  const update = useCallback((url: string, patch: Partial<ImportFeed>) => {
    if (mounted.current) setFeeds(current => current.map(feed => feed.url === url ? { ...feed, ...patch } : feed));
  }, []);

  async function choose(file: File) {
    const version = ++generation.current;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setError("");
    try {
      if (file.size > 2_000_000) throw new Error("OPML_FILE_TOO_LARGE");
      const source = await file.text();
      if (!mounted.current || version !== generation.current) return;
      const next = parseOpml(source, new DOMParser()).map(feed => ({ ...feed, status: "validating" as const }));
      setFeeds(next);
      setOpen(true);
      let index = 0;
      // Bounded parallel metadata reads, never audio/ASR/AI or import writes.
      await Promise.all(Array.from({ length: Math.min(3, next.length) }, async () => {
        while (index < next.length && !abort.signal.aborted) {
          const feed = next[index++];
          try {
            const preview = await port.preview(feed.url, abort.signal);
            if (!abort.signal.aborted) update(feed.url, { ...preview, status: "ready" });
          } catch (reason) {
            if (!abort.signal.aborted) update(feed.url, { status: "invalid", selected: false, error: reason instanceof Error ? reason.message : "Preview failed" });
          }
        }
      }));
    } catch (reason) {
      if (mounted.current && version === generation.current) setError(reason instanceof Error ? reason.message : "OPML_INVALID");
    }
  }

  async function start() {
    if (running.current) return;
    const selected = feeds.filter(feed => feed.selected && (feed.status === "ready" || (feed.status === "importing" && feed.jobId)));
    if (!selected.length) return;
    // A saved pre-submit draft must never replay jobs after a refresh.
    try { sessionStorage.removeItem("shengzhi-opml-draft"); } catch { /* Optional draft only. */ }
    running.current = true;
    setBusy(true);
    const abort = new AbortController();
    controller.current?.abort();
    controller.current = abort;
    try {
      for (const feed of selected) {
        if (abort.signal.aborted) break;
        update(feed.url, { status: "importing", error: undefined });
        let queuedId = feed.jobId;
        try {
          const { podcastId } = await port.run(feed, jobId => { queuedId = jobId; update(feed.url, {jobId}); }, abort.signal);
          update(feed.url, {podcastId});
          if (feed.notifications && podcastId) {
            try {
              await port.enableNotifications(podcastId, abort.signal);
            } catch (reason) {
              if (!abort.signal.aborted) update(feed.url, {error: `Imported; notification setting failed: ${reason instanceof Error ? reason.message : "Unknown error"}`});
            }
          }
          update(feed.url, {status: "success"});
        } catch (reason) {
          if (!abort.signal.aborted) update(feed.url, {status: queuedId && !(reason instanceof OpmlImportFailure) ? "importing" : "failed", error: reason instanceof Error ? reason.message : "Import failed"});
        }
      }
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function cancel() {
    ++generation.current;
    controller.current?.abort();
    setOpen(false);
    // Already submitted jobs belong to the server; stopping a batch never deletes imports.
    setFeeds([]);
    try { sessionStorage.removeItem("shengzhi-opml-draft"); } catch { /* Optional draft only. */ }
  }

  function save() {
    try {
      const value = JSON.stringify(feeds);
      sessionStorage.setItem("shengzhi-opml-draft", value);
      setSaved(value);
    } catch { setError("OPML_SAVE_FAILED"); }
  }

  return { feeds, setFeeds, open, setOpen, busy, error, choose, start, cancel, update, save, dirty: JSON.stringify(feeds) !== saved };
}
