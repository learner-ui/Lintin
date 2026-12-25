import { useCallback, useEffect, useRef, useState } from "react";
import { useRequireMember } from "../../../../features/accounts/member-action";
import { api } from "../../../../lib/api";

/** Hosted mode: unlock an episode someone else already processed (ADR 0001 §7). */
export function useEpisodeUnlock(episodeId: number, onError: (message: string) => void, fallback: string, onUnlocked: () => Promise<unknown>) {
  const requireMember = useRequireMember();
  const [unlocking, setUnlocking] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, [episodeId]);
  const unlock = useCallback(async () => {
    // Single flight: a second click lands before React re-renders the disabled button.
    if (!requireMember() || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setUnlocking(true);
    try {
      const result = await api<{ credits?: unknown }>(`/api/episodes/${episodeId}/unlock`, { method: "POST", signal: controller.signal });
      if (controller.signal.aborted) return;
      window.dispatchEvent(new CustomEvent("pnlab:credits-updated", { detail: result }));
      // Keep the page, player and scroll owners mounted while loading the newly
      // authorized content. The server still owns unlock billing and visibility.
      await onUnlocked();
    } catch (reason) {
      if (!controller.signal.aborted) onError(reason instanceof Error ? reason.message : fallback);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setUnlocking(false);
      }
    }
  }, [episodeId, fallback, onError, onUnlocked, requireMember]);
  return { unlocking, unlock };
}
