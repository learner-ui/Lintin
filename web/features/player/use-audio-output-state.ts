import { useEffect, useState, type RefObject } from "react";

/** Now Playing must follow decoded playback, not a pending HTMLMediaElement.play(). */
export function useAudioOutputState(ref: RefObject<HTMLAudioElement | null>): boolean {
  const [active, setActive] = useState(false);
  useEffect(() => {
    const audio = ref.current;
    if (!audio) return;
    const playing = () => setActive(true);
    const waiting = () => setActive(false);
    audio.addEventListener("playing", playing);
    for (const event of ["waiting", "pause", "ended", "emptied"]) audio.addEventListener(event, waiting);
    return () => {
      audio.removeEventListener("playing", playing);
      for (const event of ["waiting", "pause", "ended", "emptied"]) audio.removeEventListener(event, waiting);
    };
  }, [ref]);
  return active;
}
