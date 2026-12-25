"use client";

import { api } from "../../../lib/api";
import { OpmlImportFailure, useOpmlImportBatch, type ImportFeed, type OpmlImportPort } from "./use-opml-import-batch";

export type { ImportFeed } from "./use-opml-import-batch";
type ImportJob = { status: string; result_podcast_id?: number; error_message?: string };

/** Web: metadata preview, a server import job polled until it settles, and the podcast notification state. */
const webOpmlImport: OpmlImportPort = {
  preview: (url, signal) => api<{title: string; image_url: string | null}>("/api/podcasts/import-preview", {
    method: "POST", body: JSON.stringify({url}), signal,
  }),
  async run(feed: ImportFeed, queued, signal) {
    const job = feed.jobId ? {job_id: feed.jobId} : await api<{job_id: string}>("/api/podcasts/import", {
      method: "POST", body: JSON.stringify({url: feed.url, visibility: feed.visibility, limit: 20}), signal,
    });
    queued(job.job_id);
    let state: ImportJob;
    do {
      await new Promise<void>(resolve => {
        const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
        const timer = setTimeout(done, 900);
        signal.addEventListener("abort", done, {once: true});
        if (signal.aborted) done();
      });
      signal.throwIfAborted();
      state = await api<ImportJob>(`/api/jobs/${job.job_id}`, {signal});
    } while (!["SUCCEEDED", "FAILED", "STALE"].includes(state.status));
    if (state.status !== "SUCCEEDED") throw new OpmlImportFailure(state.error_message || "Import failed");
    return {podcastId: state.result_podcast_id};
  },
  enableNotifications: async (podcastId, signal) => {
    await api(`/api/podcasts/${podcastId}/state`, {method: "PUT", body: JSON.stringify({notifications_enabled: true}), signal});
  },
};

export function useOpmlImport() {
  return useOpmlImportBatch(webOpmlImport);
}
