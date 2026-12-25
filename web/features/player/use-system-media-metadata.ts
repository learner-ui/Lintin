"use client";

import { useEffect, useRef } from "react";
import { createSystemMediaMetadata, type SystemMediaSnapshot } from "./system-media-metadata";

/** Browser Now Playing artwork/title for the single global playback owner.
 * https://developer.mozilla.org/en-US/docs/Web/API/MediaSession/metadata */
export function useSystemMediaMetadata(snapshot: SystemMediaSnapshot) {
  const publisher = useRef<ReturnType<typeof createSystemMediaMetadata> | null>(null);
  const warned = useRef(false);
  useEffect(() => {
    if (!("mediaSession" in navigator) || !navigator.mediaSession || typeof MediaMetadata !== "function") return;
    const binding = createSystemMediaMetadata(navigator.mediaSession, init => new MediaMetadata(init), window.location.href);
    publisher.current = binding;
    return () => {
      publisher.current = null;
      try { binding.clear(); } catch { /* A detached browser session is already retiring. */ }
    };
  }, []);
  const { episode, clip, episodePlaying, clipPlaying, episodePending, clipPending } = snapshot;
  useEffect(() => {
    try { publisher.current?.update({ episode, clip, episodePlaying, clipPlaying, episodePending, clipPending }); }
    catch {
      // Partial browser/embedded-webview support must not stop playback. Report
      // once without exposing a private title, image URL or account information.
      if (!warned.current) { warned.current = true; console.warn("System media metadata is unavailable in this browser."); }
    }
  }, [episode, clip, episodePlaying, clipPlaying, episodePending, clipPending]);
}
