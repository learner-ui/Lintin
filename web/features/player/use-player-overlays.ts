import { useCallback, useEffect, useRef, useState } from "react";
import { useTimedPresence } from "../../components/use-timed-presence";

export type PlayerSettingsPresence = "unmounted" | "open" | "closed";

export function usePlayerOverlays() {
  const compactCoverRef = useRef<HTMLButtonElement>(null);
  const compactTitleRef = useRef<HTMLButtonElement>(null);
  const compactQueueRef = useRef<HTMLButtonElement>(null);
  const collapseButtonRef = useRef<HTMLButtonElement>(null);
  const settingsTriggerRef = useRef<HTMLButtonElement>(null);
  const settingsReturnFocusRef = useRef<HTMLElement | null>(null);
  const settingsCloseTimerRef = useRef<number | null>(null);
  const drawerTriggerRef = useRef<HTMLElement | null>(null);
  const hotkeysTriggerRef = useRef<HTMLElement | null>(null);
  const expandedTriggerRef = useRef<"cover" | "title">("cover");
  const { state: queuePresence, isMounted: queueMounted, open: showQueue, close: hideQueue } = useTimedPresence(500);
  const drawer: "queue" | null = queueMounted ? "queue" : null;
  const restoreDrawerFocusRef = useRef(false);
  const [expanded, setExpanded] = useState(false);
  const [settingsPresence, setSettingsPresence] = useState<PlayerSettingsPresence>("unmounted");
  const [hotkeysOpen, setHotkeysOpen] = useState(false);

  const clearSettingsCloseTimer = useCallback(() => {
    if (settingsCloseTimerRef.current == null) return;
    window.clearTimeout(settingsCloseTimerRef.current);
    settingsCloseTimerRef.current = null;
  }, []);

  const hideSettingsImmediately = useCallback(() => {
    clearSettingsCloseTimer();
    setSettingsPresence("unmounted");
  }, [clearSettingsCloseTimer]);

  const openSettings = useCallback(() => {
    clearSettingsCloseTimer();
    settingsReturnFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    setSettingsPresence("open");
  }, [clearSettingsCloseTimer]);

  const closeSettings = useCallback(() => {
    clearSettingsCloseTimer();
    setSettingsPresence((currentPresence) => currentPresence === "unmounted" ? currentPresence : "closed");
    settingsCloseTimerRef.current = window.setTimeout(() => {
      settingsCloseTimerRef.current = null;
      setSettingsPresence("unmounted");
      const trigger = settingsReturnFocusRef.current;
      if (trigger?.isConnected && trigger !== document.body) trigger.focus();
      else settingsTriggerRef.current?.focus();
    }, 200);
  }, [clearSettingsCloseTimer]);

  useEffect(() => clearSettingsCloseTimer, [clearSettingsCloseTimer]);

  const openExpandedPlayer = useCallback((trigger: "cover" | "title") => {
    expandedTriggerRef.current = trigger;
    setExpanded(true);
    hideSettingsImmediately();
  }, [hideSettingsImmediately]);

  const collapseExpandedPlayer = useCallback(() => {
    hideSettingsImmediately();
    setExpanded(false);
    window.requestAnimationFrame(() => {
      const trigger = expandedTriggerRef.current === "title" ? compactTitleRef.current : compactCoverRef.current;
      trigger?.focus();
    });
  }, [hideSettingsImmediately]);

  const openQueueDrawer = useCallback(() => {
    drawerTriggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    hideSettingsImmediately();
    setExpanded(false);
    restoreDrawerFocusRef.current = false;
    showQueue();
  }, [hideSettingsImmediately, showQueue]);

  const closeDrawer = useCallback(() => {
    restoreDrawerFocusRef.current = true;
    hideQueue();
  }, [hideQueue]);

  useEffect(() => {
    if (queueMounted || !restoreDrawerFocusRef.current) return;
    restoreDrawerFocusRef.current = false;
    const trigger = drawerTriggerRef.current;
    if (trigger?.isConnected && trigger !== document.body) trigger.focus({ preventScroll: true });
    else compactQueueRef.current?.focus({ preventScroll: true });
  }, [queueMounted]);

  const openHotkeys = useCallback(() => {
    hotkeysTriggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setHotkeysOpen(true);
  }, []);

  const closeHotkeys = useCallback(() => {
    setHotkeysOpen(false);
    window.requestAnimationFrame(() => {
      const trigger = hotkeysTriggerRef.current;
      if (trigger?.isConnected && trigger !== document.body) trigger.focus();
    });
  }, []);

  const closeSurfacesForNavigation = useCallback(() => {
    hideSettingsImmediately();
    setExpanded(false);
    restoreDrawerFocusRef.current = false;
    hideQueue();
  }, [hideSettingsImmediately, hideQueue]);

  useEffect(() => {
    if (expanded) collapseButtonRef.current?.focus();
  }, [expanded]);

  return {
    collapseButtonRef,
    compactCoverRef,
    compactQueueRef,
    compactTitleRef,
    settingsTriggerRef,
    drawer,
    queuePresence,
    expanded,
    hotkeysOpen,
    settingsPresence,
    closeDrawer,
    closeHotkeys,
    closeSettings,
    closeSurfacesForNavigation,
    collapseExpandedPlayer,
    openExpandedPlayer,
    openHotkeys,
    openQueueDrawer,
    openSettings,
  };
}
