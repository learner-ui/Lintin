"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTimedPresence } from "../../../../components/use-timed-presence";
import type { EpisodeActionNoticeState } from "./episode-action-notice-surface";

type MoreMenuFocusTarget = "first" | "last" | "next" | "previous";

export function useEpisodeWorkspaceOverlays() {
  const [notice, setNotice] = useState<EpisodeActionNoticeState | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [exportDialogKey, setExportDialogKey] = useState(0);
  const [translateDialogKey, setTranslateDialogKey] = useState(0);
  const {
    state: exportPresence,
    open: openExportPresence,
    close: closeExportPresence,
  } = useTimedPresence(200);
  const {
    state: translatePresence,
    open: openTranslatePresence,
    close: closeTranslatePresence,
  } = useTimedPresence(200);
  const {
    state: morePresence,
    isMounted: moreMounted,
    isOpen: moreOpen,
    open: openMorePresence,
    close: closeMorePresence,
  } = useTimedPresence(150);
  const listTriggerRef = useRef<HTMLButtonElement | null>(null);
  const exportTriggerRef = useRef<HTMLButtonElement | null>(null);
  const translateTriggerRef = useRef<HTMLButtonElement | null>(null);
  const moreTriggerRef = useRef<HTMLButtonElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const noticeIdRef = useRef(0);

  const dismissNotice = useCallback(() => setNotice(null), []);
  const showNotice = useCallback(
    (message: string, kind: EpisodeActionNoticeState["kind"] = "status", details?: Pick<EpisodeActionNoticeState, "description" | "clipId">) => {
      if (!message) {
        setNotice(null);
        return;
      }
      noticeIdRef.current += 1;
      setNotice({ id: noticeIdRef.current, kind, message, ...details });
    },
    [],
  );
  const notify = useCallback((message: string, details?: Pick<EpisodeActionNoticeState, "description" | "clipId">) => showNotice(message, "status", details), [showNotice]);
  const notifyError = useCallback((message: string) => showNotice(message, "error"), [showNotice]);

  const closeMoreMenu = useCallback(
    (restoreFocus = false) => {
      closeMorePresence();
      if (restoreFocus) window.requestAnimationFrame(() => moreTriggerRef.current?.focus());
    },
    [closeMorePresence],
  );
  const moveMoreMenuFocus = useCallback((target: MoreMenuFocusTarget) => {
    const items = Array.from(
      moreMenuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') || [],
    ).filter((item) => window.getComputedStyle(item).display !== "none");
    if (!items.length) return;
    const currentIndex = items.indexOf(document.activeElement as HTMLElement);
    if (target === "first") items[0].focus();
    else if (target === "last") items.at(-1)?.focus();
    else if (target === "next") items[(currentIndex + 1 + items.length) % items.length].focus();
    else items[(currentIndex - 1 + items.length) % items.length].focus();
  }, []);

  const closeExport = useCallback(() => {
    closeExportPresence();
    window.requestAnimationFrame(() => exportTriggerRef.current?.focus());
  }, [closeExportPresence]);
  const openExport = useCallback(() => {
    setExportDialogKey((current) => current + 1);
    openExportPresence();
  }, [openExportPresence]);
  const closeTranslate = useCallback(() => {
    closeTranslatePresence();
    window.requestAnimationFrame(() => translateTriggerRef.current?.focus());
  }, [closeTranslatePresence]);
  const openTranslate = useCallback(() => {
    setTranslateDialogKey((current) => current + 1);
    openTranslatePresence();
  }, [openTranslatePresence]);
  const closeTools = useCallback(() => setToolsOpen(false), []);

  useLayoutEffect(() => {
    if (!moreMounted) return;
    const fitMenu = () => {
      const menu = moreMenuRef.current, trigger = moreTriggerRef.current;
      if (!menu || !trigger) return;
      const viewport = window.visualViewport;
      let bottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight);
      // The menu scrolls within the visible space instead of focusing a tall box
      // and scrolling the page (which would immediately close the menu).
      for (const chrome of document.querySelectorAll<HTMLElement>(".mobile-nav, .global-player")) {
        const rect = chrome.getBoundingClientRect();
        if (rect.height && getComputedStyle(chrome).display !== "none" && rect.top > trigger.getBoundingClientRect().bottom) bottom = Math.min(bottom, rect.top);
      }
      menu.style.maxHeight = `${Math.max(80, bottom - trigger.getBoundingClientRect().bottom - 12)}px`;
    };
    fitMenu();
    window.visualViewport?.addEventListener("resize", fitMenu);
    window.addEventListener("resize", fitMenu);
    return () => { window.visualViewport?.removeEventListener("resize", fitMenu); window.removeEventListener("resize", fitMenu); };
  }, [moreMounted]);

  useEffect(() => {
    const closeToolsOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeTools();
    };
    window.addEventListener("keydown", closeToolsOnEscape);
    return () => window.removeEventListener("keydown", closeToolsOnEscape);
  }, [closeTools]);

  useEffect(() => {
    if (!moreOpen || !moreMounted) return;
    const frame = window.requestAnimationFrame(() => moreMenuRef.current?.focus({ preventScroll: true }));
    const closeOnOutsidePointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (moreMenuRef.current?.contains(target) || moreTriggerRef.current?.contains(target)) return;
      closeMoreMenu(true);
    };
    window.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => { window.cancelAnimationFrame(frame); window.removeEventListener("pointerdown", closeOnOutsidePointer); };
  }, [closeMoreMenu, moreMounted, moreOpen]);

  return {
    closeExport,
    closeMoreMenu,
    closeTools,
    closeTranslate,
    dismissNotice,
    exportDialogKey,
    exportPresence,
    exportTriggerRef,
    listTriggerRef,
    moreMenuRef,
    moreMounted,
    moreOpen,
    morePresence,
    moreTriggerRef,
    moveMoreMenuFocus,
    notify,
    notifyError,
    notice,
    openExport,
    openMoreMenu: openMorePresence,
    openTranslate,
    toolsOpen,
    translateDialogKey,
    translatePresence,
    translateTriggerRef,
  };
}
