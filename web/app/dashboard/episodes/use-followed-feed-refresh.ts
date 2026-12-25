import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../../lib/api";
import { pollDelay, refreshFollowedFeeds, type FeedRefreshJob } from "./followed-feed-refresh";

const delay = pollDelay(800);

/** The Library refresh button: re-read the user's followed RSS feeds in a background job,
 * then reload the list (iOS does the same through `refreshSubscriptions`). */
export function useFollowedFeedRefresh(reload: () => Promise<unknown>, text: (zh: string, en: string) => string) {
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState("");
  const active = useRef<AbortController | null>(null);
  const latestReload = useRef(reload);
  useEffect(() => { latestReload.current = reload; });
  useEffect(() => () => { active.current?.abort(); active.current = null; }, []);

  const refresh = useCallback(async () => {
    // Single flight: a second tap lands before React re-renders the disabled button.
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setSyncing(true);
    setMessage("");
    try {
      await refreshFollowedFeeds({
        request: (path, init) => api<FeedRefreshJob>(path, init),
        delay,
        signal: controller.signal,
        failure: text("关注的播客暂时无法更新，已保留现有节目。", "Followed podcasts could not be updated; existing episodes are kept."),
      });
    } catch (reason) {
      if (controller.signal.aborted || (reason instanceof Error && reason.name === "AbortError")) return;
      setMessage(reason instanceof Error ? reason.message : text("资料库暂时无法刷新，请重试。", "Could not refresh the library."));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setSyncing(false);
        // Even a failed feed pass leaves the list worth re-reading (other feeds may have changed).
        void latestReload.current();
      }
    }
  }, [text]);

  return { syncing, message, refresh };
}
