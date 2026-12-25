"use client";
import { useEffect, useRef, useState } from "react";

export type SettingsSection = "general" | "account" | "connections" | "developer" | "members";
const sections = new Set(["general", "account", "connections", "developer", "members"]);

/** Where the open section lives in the URL. Web keeps `?section=` in the document search; the iOS HashRouter keeps it
 * in the hash route. Section state, timing, focus and inert handling stay in the shared hook. */
export type SettingsLocation = {
  read: () => string | null;
  /** Browser back/forward; the listener must run for traversals, not for this hook's own pushes. */
  subscribe: (onTraverse: () => void) => () => void;
  push: (section: SettingsSection) => void;
  exitToIndex: (viaBack: boolean) => void;
};

export const browserSettingsLocation: SettingsLocation = {
  read: () => new URLSearchParams(window.location.search).get("section"),
  subscribe: (onTraverse) => {
    window.addEventListener("popstate", onTraverse);
    return () => window.removeEventListener("popstate", onTraverse);
  },
  push: (section) => {
    const url = new URL(window.location.href);
    url.searchParams.set("section", section);
    // Let Next's native-history integration preserve its routing metadata.
    // Copying __NA from history.state bypasses that integration and leaves a stale tree.
    window.history.pushState({}, "", url);
  },
  exitToIndex: (viaBack) => {
    if (viaBack) window.history.back();
    else window.history.replaceState({}, "", "/dashboard/settings");
  },
};

export function useSettingsSection(location: SettingsLocation = browserSettingsLocation) {
  const [section, setSection] = useState<SettingsSection>("general");
  const [sectionExplicit, setExplicit] = useState(false);
  const [closing, setClosing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const enteredFromIndex = useRef(false);
  useEffect(() => {
    if (!sectionExplicit) return;
    const media = window.matchMedia("(max-width: 900px)");
    const prior = new Map<HTMLElement, boolean>();
    const update = () => {
      document.querySelectorAll<HTMLElement>(".mobile-nav,.global-player,.topbar,.settings-mobile-index").forEach(element => {
        if (!prior.has(element)) prior.set(element, element.inert);
        element.inert = media.matches || prior.get(element)!;
      });
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true, subtree: true });
    media.addEventListener("change", update);
    return () => { observer.disconnect(); media.removeEventListener("change", update); prior.forEach((value, element) => { element.inert = value; }); };
  }, [sectionExplicit]);
  useEffect(() => {
    let mounted = true;
    function read(traversal = false) {
      if (!mounted) return;
      if (timer.current) { clearTimeout(timer.current); timer.current = null; }
      const value = location.read();
      const valid = Boolean(value && sections.has(value));
      if (traversal) enteredFromIndex.current = false;
      setSection(valid ? value as SettingsSection : "general");
      setExplicit(valid);
      setClosing(false);
    }
    queueMicrotask(() => read());
    const unsubscribe = location.subscribe(() => read(true));
    return () => { mounted = false; unsubscribe(); if (timer.current) clearTimeout(timer.current); };
  }, [location]);
  function selectSection(next: SettingsSection) {
    if (sectionExplicit && next === section) return;
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    setClosing(false);
    enteredFromIndex.current = !sectionExplicit;
    setSection(next);
    setExplicit(true);
    location.push(next);
    window.requestAnimationFrame(() => document.querySelector(".settings-section-scroll")?.scrollTo(0, 0));
  }
  function closeSection() {
    if (timer.current) return;
    setClosing(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      location.exitToIndex(enteredFromIndex.current);
      setClosing(false);
      setExplicit(false);
      setSection("general");
      window.requestAnimationFrame(() => document.querySelector<HTMLAnchorElement>(`.settings-mobile-index a[href="?section=${section}"]`)?.focus({ preventScroll: true }));
    }, window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 200);
  }
  return { section, sectionExplicit, closing, selectSection, closeSection };
}
