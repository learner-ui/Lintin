import { createContext, useCallback, useContext, useSyncExternalStore } from "react";

/** Web/local keep their existing keys; hosted device readers supply a stable account namespace. */
export const TranscriptPreferenceScope = createContext("");

const eventName = "lintin-transcript-offset";
function subscribe(notify: () => void) {
  window.addEventListener(eventName, notify);
  window.addEventListener("storage", notify);
  window.addEventListener("hashchange", notify);
  window.addEventListener("popstate", notify);
  return () => { window.removeEventListener(eventName, notify); window.removeEventListener("storage", notify); window.removeEventListener("hashchange", notify); window.removeEventListener("popstate", notify); };
}
export function validatedTranscriptOffset(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) && Math.abs(number) <= 600 ? number : 0;
}

function preferenceKey(scope: string) {
  // iOS uses HashRouter; Web and offline use normal paths. All aliases of an
  // episode must share one preference, while different episodes stay isolated.
  const route = window.location.hash.startsWith("#/") ? window.location.hash.slice(1).split("?")[0] : window.location.pathname;
  const episode = route.match(/\/dashboard\/(?:episodes|downloads)\/([^/]+)/)?.[1];
  return `lintin:transcript-offset:${scope ? `${scope}:` : ""}${episode ? `episode:${episode}` : route}`;
}

/** Per-episode reading preference, shared by the page and side-panel readers. */
export function useTranscriptOffset() {
  const scope = useContext(TranscriptPreferenceScope);
  const snapshot = useCallback(() => {
    try { return validatedTranscriptOffset(localStorage.getItem(preferenceKey(scope))); }
    catch { return 0; } // Storage may be unavailable; show the unshifted source clock.
  }, [scope]);
  const offset = useSyncExternalStore(subscribe, snapshot, () => 0);
  const setOffset = useCallback((value: number) => {
    localStorage.setItem(preferenceKey(scope), String(validatedTranscriptOffset(value)));
    window.dispatchEvent(new Event(eventName));
  }, [scope]);
  return { offset, setOffset };
}
