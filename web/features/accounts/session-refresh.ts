import type { SessionState } from "./session";

/** One session request across focus, visibility and API expiry hints. A network
 * error is not a signed-out identity and must never tear down the app shell. */
export class SessionRefresh {
  private pending: Promise<void> | null = null;
  private controller: AbortController | null = null;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;
  private checkedAt = -Infinity;
  private closed = false;
  private recheck = false;
  private load: (signal: AbortSignal) => Promise<SessionState>;
  private commit: (state: SessionState) => void;
  private report: (error: unknown) => void;

  constructor(
    load: (signal: AbortSignal) => Promise<SessionState>,
    commit: (state: SessionState) => void,
    report: (error: unknown) => void,
  ) { this.load = load; this.commit = commit; this.report = report; }

  refresh(force = false): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.pending) {
      if (force) this.recheck = true;
      return this.pending;
    }
    if (!force && Date.now() - this.checkedAt < 30_000) return Promise.resolve();
    clearTimeout(this.retry);
    const controller = new AbortController();
    this.controller = controller;
    this.pending = this.load(controller.signal).then(state => {
      if (controller.signal.aborted || this.closed) return;
      this.checkedAt = Date.now();
      this.failures = 0;
      this.commit(state);
    }).catch(error => {
      if (controller.signal.aborted || this.closed) return;
      this.report(error);
      // Retry the identity read, never the page navigation. After two retries,
      // a later focus/online event or explicit refresh can try again.
      if (++this.failures <= 2) this.retry = setTimeout(() => { void this.refresh(true); }, this.failures * 1000);
    }).finally(() => {
      this.pending = null;
      if (this.recheck && !this.closed) {
        this.recheck = false;
        void this.refresh(true);
      }
    });
    return this.pending;
  }

  dispose() {
    this.closed = true;
    clearTimeout(this.retry);
    this.controller?.abort();
  }
}

export function sameSession(left: SessionState, right: SessionState): boolean {
  if (left.status !== right.status) return false;
  if (left.status !== "signed-in" || right.status !== "signed-in") return true;
  return JSON.stringify(left.user) === JSON.stringify(right.user);
}
