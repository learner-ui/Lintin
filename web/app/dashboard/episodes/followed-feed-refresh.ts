export type FeedRefreshJob = { job_id: string; status: string; error_message?: string | null };
export type FeedRefreshRequest = (path: string, init: RequestInit) => Promise<FeedRefreshJob>;

const FAILED = new Set(["FAILED", "STALE", "STOPPED", "CANCELLED"]);

/** Start (or join) the user's followed-feed refresh job and resolve once it has finished. */
export async function refreshFollowedFeeds({ request, delay, signal, failure }: {
  request: FeedRefreshRequest;
  delay: (signal: AbortSignal) => Promise<void>;
  signal: AbortSignal;
  failure: string;
}): Promise<void> {
  const job = await request("/api/podcasts/refresh", { method: "POST", signal });
  for (;;) {
    const next = await request(`/api/jobs/${job.job_id}`, { signal });
    if (next.status === "SUCCEEDED") return;
    if (FAILED.has(next.status)) throw new Error(next.error_message || failure);
    await delay(signal);
  }
}

export function pollDelay(milliseconds: number) {
  return (signal: AbortSignal) => new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(new DOMException("Cancelled", "AbortError")); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, milliseconds);
    signal.addEventListener("abort", abort, { once: true });
  });
}
