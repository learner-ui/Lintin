"use client";

import { useEffect, useState } from "react";
import { TRANSCRIPT_SYNC_HOTKEY_EVENT } from "../player/player-hotkey-match";

export function useWorkspaceTranscriptSync() {
  const [following, setFollowing] = useState(true);
  useEffect(() => {
    // The route owns sync, so rapid keys compose and remounting the Reader
    // during tab/layout changes cannot leave a stale toggle listener behind.
    const toggle = () => setFollowing(value => !value);
    window.addEventListener(TRANSCRIPT_SYNC_HOTKEY_EVENT, toggle);
    return () => window.removeEventListener(TRANSCRIPT_SYNC_HOTKEY_EVENT, toggle);
  }, []);
  return [following, setFollowing] as const;
}
