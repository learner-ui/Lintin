"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";

const KEY = "pnlabLibraryReturn";
export type LibrarySelection = { view: string; filter: string; query: string; queryDraft: string; visibleCount: number };
type ReturnPoint = { url: string; selection: LibrarySelection; y: number; toolbarX: number; href: string; offset: number };

type LibraryScrollTarget = Window | HTMLElement;
const webRouteURL = (url: URL) => url;

function getLibraryScrollTarget(): LibraryScrollTarget {
  return document.querySelector<HTMLElement>(".library-scrollarea") || window;
}

function getScrollTop(target: LibraryScrollTarget) {
  return target instanceof Window ? target.scrollY : target.scrollTop;
}

/** Store on the source history entry, never on a global 'last library' key. */
export function useLibraryReturnPosition(
  selection: LibrarySelection,
  restoreSelection: (value: LibrarySelection) => void,
  loading: boolean,
  routeURL: (url: URL) => URL = webRouteURL,
) {
  const pending = useRef<ReturnPoint | null>(null);
  const [initialized, setInitialized] = useState(false);

  const captureHref = useCallback((href: string) => {
    if (!/^\/dashboard\/episodes\/\d+$/.test(href)) return;
    const target = getLibraryScrollTarget();
    const anchor = Array.from(document.querySelectorAll<HTMLAnchorElement>(".library-episode-main")).find(item => routeURL(new URL(item.href)).pathname === href);
    const current = routeURL(new URL(location.href));
    const point: ReturnPoint = {
      url: current.pathname + current.search,
      selection,
      y: getScrollTop(target),
      toolbarX: document.querySelector<HTMLElement>(".episodes-status-toolbar .library-status-tabs")?.scrollLeft || 0,
      href,
      offset: anchor?.getBoundingClientRect().top ?? 0,
    };
    history.replaceState({ ...history.state, [KEY]: point }, "");
  }, [selection, routeURL]);
  useEffect(() => {
    const point = window.history.state?.[KEY] as ReturnPoint | undefined;
    const frame = requestAnimationFrame(() => {
      const current = routeURL(new URL(location.href));
      if (point?.url === current.pathname + current.search && Number.isFinite(point.y)) {
        pending.current = point;
        restoreSelection(point.selection);
        const next = { ...history.state };
        delete next[KEY];
        history.replaceState(next, "");
      }
      setInitialized(true);
    });
    return () => cancelAnimationFrame(frame);
  }, [restoreSelection, routeURL]);

  useEffect(() => {
    const point = pending.current;
    if (!initialized || loading || !point || selection.visibleCount !== point.selection.visibleCount || selection.view !== point.selection.view) return;
    let stopped = false;
    let frame = 0;
    const target = getLibraryScrollTarget();
    const stop = () => { stopped = true; pending.current = null; observer.disconnect(); cancelAnimationFrame(frame); };
    const restore = () => {
      if (stopped) return;
      const anchor = Array.from(document.querySelectorAll<HTMLAnchorElement>(".library-episode-main")).find(link => routeURL(new URL(link.href)).pathname === point.href);
      const y = anchor ? getScrollTop(target) + anchor.getBoundingClientRect().top - point.offset : point.y;
      target.scrollTo({ top: Math.max(0, y), behavior: "auto" });
      const rail = document.querySelector<HTMLElement>(".episodes-status-toolbar .library-status-tabs");
      if (rail) rail.scrollLeft = point.toolbarX;
    };
    const observer = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(restore); });
    observer.observe(document.body);
    if (target instanceof HTMLElement) observer.observe(target);
    frame = requestAnimationFrame(restore);
    const timeout = window.setTimeout(stop, 2000);
    window.addEventListener("wheel", stop, { passive: true });
    window.addEventListener("touchstart", stop, { passive: true });
    window.addEventListener("pointerdown", stop, { passive: true });
    window.addEventListener("keydown", stop);
    return () => {
      stopped = true;
      observer.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(timeout);
      window.removeEventListener("wheel", stop);
      window.removeEventListener("touchstart", stop);
      window.removeEventListener("pointerdown", stop);
      window.removeEventListener("keydown", stop);
    };
  }, [initialized, loading, selection.view, selection.visibleCount, routeURL]);

  useEffect(() => {
    const handleExternalNavigation = (event: Event) => {
      const detail = (event as CustomEvent<{ href?: string }>).detail;
      if (detail?.href) captureHref(detail.href);
    };
    window.addEventListener("pnlab:library-return-capture", handleExternalNavigation);
    return () => window.removeEventListener("pnlab:library-return-capture", handleExternalNavigation);
  }, [captureHref]);

  return (event: MouseEvent<HTMLElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element).closest<HTMLAnchorElement>("a[href]");
    if (!link || link.target === "_blank" || link.origin !== location.origin) return;
    const path = routeURL(new URL(link.href)).pathname;
    if (!/^\/dashboard\/episodes\/\d+$/.test(path)) return;
    captureHref(path);
  };
}
