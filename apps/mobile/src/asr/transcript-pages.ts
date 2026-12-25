import type { ASRClient } from './asr-client.ts';
import type { TranscriptSegment, TranscriptSummary } from './asr-contract.ts';

/** One immutable transcript generation. Only visible native pages enter the bounded JS cache. */
export class TranscriptPages {
  private pages = new Map<number, TranscriptSegment[]>();
  private pending = new Map<number, AbortController>();
  private failed = new Set<number>();
  private wanted = new Set<number>();
  private listeners = new Set<() => void>();
  private version = 0;
  private active = false;
  readonly pageSize = 100;
  readonly maxPages = 8;

  readonly transcript: TranscriptSummary;
  private client: Pick<ASRClient, 'page'>;

  constructor(transcript: TranscriptSummary, client: Pick<ASRClient, 'page'>) {
    this.transcript = transcript;
    this.client = client;
  }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.version;
  connect() { this.active = true; this.fetchWanted(); }
  disconnect() {
    this.active = false;
    for (const controller of this.pending.values()) controller.abort();
    this.pending.clear();
  }
  segment(index: number) { return this.pages.get(Math.floor(index / this.pageSize) * this.pageSize)?.[index % this.pageSize]; }
  hasError(index: number) { return this.failed.has(Math.floor(index / this.pageSize) * this.pageSize); }
  get cachedSegments() { return [...this.pages.values()].reduce((count, page) => count + page.length, 0); }

  show(first: number, last: number) {
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 0 || last < first
      || last >= this.transcript.segmentCount || last - first > 500) throw new Error('无效的逐字稿阅读范围。');
    // Include the previous segment so speaker headings remain correct at page boundaries.
    this.wanted = new Set<number>();
    for (let offset = Math.floor(Math.max(0, first - 1) / this.pageSize) * this.pageSize;
      offset <= last; offset += this.pageSize) this.wanted.add(offset);
    for (const [offset, controller] of this.pending) {
      if (!this.wanted.has(offset)) { controller.abort(); this.pending.delete(offset); }
    }
    for (const offset of this.failed) if (!this.wanted.has(offset)) this.failed.delete(offset);
    for (const offset of this.wanted) {
      const existing = this.pages.get(offset);
      if (existing) { this.pages.delete(offset); this.pages.set(offset, existing); }
    }
    this.fetchWanted();
  }
  retry() { this.failed.clear(); this.fetchWanted(); this.publish(); }
  private publish() { this.version++; for (const listener of this.listeners) listener(); }
  private fetchWanted() {
    if (!this.active) return;
    for (const offset of this.wanted) {
      if (this.pages.has(offset) || this.pending.has(offset) || this.failed.has(offset)) continue;
      const controller = new AbortController(); this.pending.set(offset, controller);
      void this.client.page(this.transcript, offset, controller.signal, this.pageSize).then(page => {
        if (!this.active || controller.signal.aborted || this.pending.get(offset) !== controller) return;
        this.pages.set(offset, page);
        while (this.pages.size > this.maxPages) {
          const oldest = [...this.pages.keys()].find(key => !this.wanted.has(key));
          if (oldest == null) break;
          this.pages.delete(oldest);
        }
      }).catch(() => {
        if (this.active && !controller.signal.aborted && this.pending.get(offset) === controller) this.failed.add(offset);
      }).finally(() => {
        if (this.pending.get(offset) !== controller) return;
        this.pending.delete(offset);
        if (this.active && !controller.signal.aborted) this.publish();
      });
    }
  }
}
