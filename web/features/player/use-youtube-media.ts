import { useCallback, useEffect, useRef, useState } from "react";
import { createNextYouTubeCommand } from "./youtube-command-dispatch";
import type { PlayerMediaCommand } from "./player-types";

/** Owns the command stream and visibility state consumed by the YouTube surface. */
export const YOUTUBE_VIDEO_VISIBILITY_KEY = "shengzhi-youtube-video-visible";

export function useYouTubeMedia() {
  const mediaCommandIdRef = useRef(0);
  const [mediaCommand, setMediaCommand] = useState<PlayerMediaCommand | null>(null);
  const [videoVisible, setVideoVisible] = useState(() => {
    if (typeof window === "undefined") return true;
    return window.localStorage.getItem(YOUTUBE_VIDEO_VISIBILITY_KEY) !== "false";
  });

  useEffect(() => {
    window.localStorage.setItem(YOUTUBE_VIDEO_VISIBILITY_KEY, String(videoVisible));
  }, [videoVisible]);

  const dispatchMediaCommand = useCallback((action: PlayerMediaCommand["action"], seconds?: number) => {
    const command = createNextYouTubeCommand(mediaCommandIdRef.current, action, seconds);
    mediaCommandIdRef.current = command.id;
    setMediaCommand(command);
  }, []);

  const showVideo = useCallback(() => setVideoVisible(true), []);
  const toggleVideo = useCallback(() => setVideoVisible((value) => !value), []);

  return {
    dispatchMediaCommand,
    mediaCommand,
    showVideo,
    toggleVideo,
    videoVisible,
  };
}
