export function processingPollDelayMs(elapsedMs: number): number {
  if (elapsedMs < 30_000) return 1500;
  if (elapsedMs < 90_000) return 3000;
  return 5000;
}

export function adaptiveProcessingPollDelayMs(
  elapsedMs: number,
  pendingPolls: number,
  status?: string,
): number {
  if (status === "PENDING") {
    if (pendingPolls <= 1) return 250;
    if (pendingPolls === 2) return 500;
  }
  return processingPollDelayMs(elapsedMs);
}

export type VisibilitySource = {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener: (type: "visibilitychange", listener: () => void) => void;
  removeEventListener: (type: "visibilitychange", listener: () => void) => void;
};

/** Runs a timeout-chained job poll that pauses while hidden, resumes immediately when visible, and gently backs off. */
export function startVisibilityAwarePoll(options: {
  step: () => Promise<boolean>;
  aborted: () => boolean;
  getDelayMs?: (elapsedMs: number) => number;
  doc?: VisibilitySource | null;
  now?: () => number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
}): () => void {
  const {
    step,
    aborted,
    getDelayMs = processingPollDelayMs,
    doc = typeof document !== "undefined" ? document : null,
    now = Date.now,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
  } = options;
  const startedAt = now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = false;
  let finished = false;
  const isHidden = () => doc?.visibilityState === "hidden";

  const run = async () => {
    if (finished || aborted() || inFlight || isHidden()) return;
    inFlight = true;
    let again = false;
    try {
      again = await step();
    } finally {
      inFlight = false;
      if (!again) {
        finished = true;
      } else if (!aborted() && !isHidden()) {
        timer = setTimer(() => void run(), getDelayMs(Math.max(0, now() - startedAt)));
      }
    }
  };

  const handleVisibilityChange = () => {
    if (finished || aborted()) return;
    if (timer !== undefined) {
      clearTimer(timer);
      timer = undefined;
    }
    if (!isHidden() && !inFlight) void run();
  };

  doc?.addEventListener("visibilitychange", handleVisibilityChange);
  if (!isHidden()) void run();

  return () => {
    finished = true;
    if (timer !== undefined) clearTimer(timer);
    doc?.removeEventListener("visibilitychange", handleVisibilityChange);
  };
}
