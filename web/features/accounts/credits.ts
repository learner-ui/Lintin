/** The balance returned by `/api/user/credits` and the daily check-in. */
export type CreditBalance = {
  user_id: number;
  balance: number;
  total_earned: number;
  total_spent: number;
  last_checkin_date: string | null;
  checked_in_today: boolean;
};

export type CreditTransaction = {
  id: number;
  user_id: number;
  amount: number;
  action_type: string;
  title: string;
  reference_id: string | null;
  balance_after: number;
  expires_at: string | null;
  created_at: string;
};

/** Detail of the window `pnlab:credits-updated` event; mirrors the check-in response. */
export type CreditsUpdate = {
  credits?: CreditBalance;
  recent_transactions?: CreditTransaction[];
  checkin_dates?: string[];
};

export const SHELL_CREDITS_STALE_MS = 30_000;

export function creditsUpdate(event: Event): CreditsUpdate | null {
  return event instanceof CustomEvent ? (event.detail as CreditsUpdate | null) : null;
}

/** Best effort: on a network or HTTP error callers keep the balance they already show. */
export async function fetchCredits(signal?: AbortSignal): Promise<CreditsUpdate | null> {
  try {
    const response = await fetch("/api/user/credits", { signal });
    return response.ok ? ((await response.json()) as CreditsUpdate) : null;
  } catch {
    return null;
  }
}

/** Coordinates Shell credit reads with a fresh AbortController per request and a scoped staleness guard. */
export function createShellCreditsStore(staleMs = SHELL_CREDITS_STALE_MS, now = Date.now) {
  let cache: { scope: string; value: CreditBalance | null; loadedAt: number } | null = null;
  let activeController: AbortController | null = null;
  let generation = 0;

  return {
    readFresh(scope: string): { hit: true; value: CreditBalance | null } | { hit: false } {
      if (cache && cache.scope === scope && now() - cache.loadedAt < staleMs) {
        return { hit: true, value: cache.value };
      }
      return { hit: false };
    },
    write(scope: string, value: CreditBalance | null) {
      ++generation;
      activeController?.abort();
      activeController = null;
      cache = { scope, value, loadedAt: now() };
    },
    invalidate() {
      cache = null;
    },
    abortInFlight() {
      activeController?.abort();
      activeController = null;
    },
    async load(
      scope: string,
      fetcher: (signal: AbortSignal) => Promise<CreditBalance | null>,
      onResolved: (value: CreditBalance | null) => void,
      force = false,
    ): Promise<void> {
      if (!force) {
        const cached = this.readFresh(scope);
        if (cached.hit) {
          onResolved(cached.value);
          return;
        }
      }
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;
      const version = ++generation;
      try {
        const value = await fetcher(controller.signal);
        if (controller.signal.aborted || version !== generation) return;
        cache = { scope, value, loadedAt: now() };
        onResolved(value);
      } catch {
        // Best effort: callers keep their displayed balance on network/abort errors.
      } finally {
        if (activeController === controller) activeController = null;
      }
    },
  };
}
