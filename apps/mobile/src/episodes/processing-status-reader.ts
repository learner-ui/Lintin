/** Local processing-status reads only. A failed read cannot establish that a
 * provider task failed, and refreshing never starts or resubmits processing. */
export function createProcessingStatusReader<T>(deps: {
  read(signal: AbortSignal): Promise<T>;
  active(value: T): boolean;
  publish(value: T): void;
  failed(): void;
  schedule(callback: () => void, milliseconds: number): unknown;
  cancel(handle: unknown): void;
}) {
  let generation = 0, failures = 0, disposed = false;
  let controller: AbortController | null = null;
  let timer: unknown = null;
  function clear() { if (timer != null) deps.cancel(timer); timer = null; }
  function schedule(milliseconds: number) {
    clear(); timer = deps.schedule(() => { timer = null; void read(); }, milliseconds);
  }
  async function read() {
    if (disposed) return;
    const token = ++generation, next = new AbortController(); controller = next;
    try {
      const value = await deps.read(next.signal);
      if (disposed || next.signal.aborted || token !== generation) return;
      failures = 0; deps.publish(value);
      if (deps.active(value)) schedule(1000);
    } catch {
      if (disposed || next.signal.aborted || token !== generation) return;
      failures += 1; deps.failed();
      schedule(Math.min(1000 * 2 ** Math.min(failures - 1, 4), 10000));
    } finally { if (controller === next) controller = null; }
  }
  return {
    start() { if (!disposed && controller == null && timer == null) void read(); },
    refresh() { if (!disposed) { clear(); controller?.abort(); void read(); } },
    stop() { disposed = true; generation += 1; clear(); controller?.abort(); controller = null; },
  };
}
