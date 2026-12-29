import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import type { PlayerEpisode } from "./player-types";
import { isHotkeyEditingTarget, matchPlayerHotkey, TRANSCRIPT_SYNC_HOTKEY_EVENT } from "./player-hotkey-match";

type PlayerHotkeysOptions = {
  router: { push: (href: string, options: { scroll: false }) => void };
  current: PlayerEpisode | null;
  getCurrentTime: () => number;
  drawer: "queue" | null;
  expanded: boolean;
  hotkeysOpen: boolean;
  settingsMounted: boolean;
  closeDrawer: () => void;
  closeHotkeys: () => void;
  collapseExpandedPlayer: () => void;
  openHotkeys: () => void;
  seek: (seconds: number) => void;
  setRate: Dispatch<SetStateAction<number>>;
  togglePlay: () => void;
};

export function usePlayerHotkeys({
  router,
  current,
  getCurrentTime,
  drawer,
  expanded,
  hotkeysOpen,
  settingsMounted,
  closeDrawer,
  closeHotkeys,
  collapseExpandedPlayer,
  openHotkeys,
  seek,
  setRate,
  togglePlay,
}: PlayerHotkeysOptions): void {
  const keyboardNavigation = useRef(false);
  useEffect(() => {
    const onPointerDown = () => { keyboardNavigation.current = false; };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === "Tab") keyboardNavigation.current = true;
      if (event.key === "Escape") {
        if (hotkeysOpen) {
          event.preventDefault();
          closeHotkeys();
          return;
        }
        if (drawer) {
          event.preventDefault();
          closeDrawer();
          return;
        }
        if (settingsMounted) return;
        if (expanded) {
          event.preventDefault();
          collapseExpandedPlayer();
          return;
        }
      }
      const target = event.target instanceof Element ? event.target : null;
      if (isHotkeyEditingTarget(target)) return;
      if (hotkeysOpen || drawer || settingsMounted || document.querySelector('dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"], [role="menu"]')) return;
      const action = matchPlayerHotkey(event);
      // Enter/Space are not application shortcuts. Do not let a button left
      // focused by a pointer click turn them into a second playback shortcut.
      const accidentalActivation = !event.ctrlKey && !event.metaKey && !event.altKey && ["Enter", " "].includes(event.key);
      const active = document.activeElement;
      const controlFocused = active instanceof HTMLElement && active.matches('button, a, input[type="range"], [role="button"], [role="tab"]');
      if (controlFocused && keyboardNavigation.current && (accidentalActivation
        || (active.matches('input[type="range"]') && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)))) return;
      // Preserve explicit Tab navigation and dialog focus, but never convert a
      // leftover pointer focus into keyboard outlines or range-key seeking.
      if (controlFocused && !["Tab", "Escape"].includes(event.key)) {
        if (active.matches('input[type="range"]') && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)) event.preventDefault();
        active.blur();
      }
      if (!action && !accidentalActivation) return;
      event.preventDefault();
      const currentTime = getCurrentTime();
      if (action === "play") togglePlay();
      if (action === "back") seek(currentTime - 10);
      if (action === "forward") seek(currentTime + 10);
      if (action === "help") openHotkeys();
      if (action === "clip" && current) router.push("/dashboard/episodes/" + current.id + "?tab=clips&t=" + Math.floor(currentTime), { scroll: false });
      if (action === "slower") setRate(value => Math.max(.5, value - .25));
      if (action === "faster") setRate(value => Math.min(3.5, value + .25));
      if (action === "sync") window.dispatchEvent(new Event(TRANSCRIPT_SYNC_HOTKEY_EVENT));
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [closeDrawer, closeHotkeys, collapseExpandedPlayer, current, drawer, expanded, getCurrentTime, hotkeysOpen, openHotkeys, router, seek, setRate, settingsMounted, togglePlay]);
}
