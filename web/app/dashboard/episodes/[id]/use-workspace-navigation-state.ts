"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkspaceMode, WorkspaceTab } from "./episode-types";
import type { TranscriptLocateTarget } from "./transcript/transcript-types";
import { isWorkspaceMode, resolveWorkspaceLayout } from "../../../../features/workspace/workspace-layout-preference";
import { useWorkspaceLayoutPreference } from "../../../../features/workspace/use-workspace-layout-preference";

export type UseWorkspaceNavigationOptions = {
  episodeId: number;
  activeTime?: number;
  getActiveTime?: () => number;
  workspaceReady?: boolean;
  queueScrollHandoff: (mode: WorkspaceMode, explicitAnchor?: HTMLElement | null) => void;
  onBeforeTabChange?: (from: WorkspaceTab, to: WorkspaceTab) => void;
};

const VALID_TABS: WorkspaceTab[] = ["summary", "mindmap", "transcript", "clips", "keywords", "highlights", "shownotes"];

function finiteNonNegative(value: string | null) {
  const parsed = value === null ? Number.NaN : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : Number.NaN;
}

export type WorkspaceNavigationRoute = {
  searchParams: Pick<URLSearchParams, "get">;
  readURL: () => URL;
  router: { replace: (href: string, options: { scroll: false }) => void };
  locateRequestKey?: string;
};

export function useWorkspaceNavigationState({
  episodeId,
  activeTime: initialActiveTime,
  getActiveTime,
  workspaceReady,
  queueScrollHandoff,
  onBeforeTabChange,
}: UseWorkspaceNavigationOptions, { router, searchParams, readURL, locateRequestKey }: WorkspaceNavigationRoute) {
  const requestedTime = finiteNonNegative(searchParams.get("t"));
  const requestedLocate = finiteNonNegative(searchParams.get("locate"));
  const requestedTab = searchParams.get("tab") as WorkspaceTab | null;
  const requestedLayout = searchParams.get("layout") as WorkspaceMode | null;
  const routeWorkspaceMode = isWorkspaceMode(requestedLayout) ? requestedLayout : null;
  const [tab, setTab] = useState<WorkspaceTab>(requestedTab && VALID_TABS.includes(requestedTab) ? requestedTab : "summary");
  const { preference, desktop, setMode: setWorkspaceMode } = useWorkspaceLayoutPreference();
  const [workspaceModeOverride, setWorkspaceModeOverride] = useState<WorkspaceMode | null>(null);
  const activeWorkspaceMode = resolveWorkspaceLayout(workspaceModeOverride ?? routeWorkspaceMode, preference, desktop, workspaceReady);
  const [panesReversed, setPanesReversed] = useState(false);
  const [transcriptLocateTarget, setTranscriptLocateTarget] = useState<TranscriptLocateTarget | null>(null);
  const transcriptLocateRequestIdRef = useRef(0);
  const [lastContentTab, setLastContentTab] = useState<Exclude<WorkspaceTab, "transcript">>("summary");
  const effectiveWorkspaceTab = activeWorkspaceMode === "transcript" && tab === "transcript" ? lastContentTab : tab;

  useEffect(() => {
    if (routeWorkspaceMode) setWorkspaceMode(routeWorkspaceMode);
  }, [routeWorkspaceMode, setWorkspaceMode]);

  const requestTranscriptLocate = useCallback((seconds: number) => {
    transcriptLocateRequestIdRef.current += 1;
    setTranscriptLocateTarget({ seconds, requestId: transcriptLocateRequestIdRef.current });
  }, []);

  const consumeTranscriptLocate = useCallback((requestId: number) => {
    setTranscriptLocateTarget((current) => current?.requestId === requestId ? null : current);
  }, []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setWorkspaceModeOverride(null));
    return () => window.cancelAnimationFrame(frame);
  }, [routeWorkspaceMode]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      // Missing/invalid tab means Summary, including Back and fast URL changes.
      // Ignoring it lets an older scheduled tab survive the current route.
      setTab(requestedTab && VALID_TABS.includes(requestedTab) ? requestedTab : "summary");
    });
    return () => window.cancelAnimationFrame(frame);
  }, [episodeId, requestedTab]);

  useEffect(() => {
    if (!Number.isFinite(requestedLocate) || requestedLocate < 0) return;
    const frame = window.requestAnimationFrame(() => requestTranscriptLocate(requestedLocate));
    return () => window.cancelAnimationFrame(frame);
  }, [episodeId, requestedLocate, requestTranscriptLocate, locateRequestKey]);

  useEffect(() => {
    if (activeWorkspaceMode !== "transcript" || tab !== "transcript" || requestedTab !== "transcript") return;
    const nextTab = lastContentTab;
    const url = readURL();
    if (nextTab === "summary") url.searchParams.delete("tab");
    else url.searchParams.set("tab", nextTab);
    url.searchParams.set("layout", activeWorkspaceMode);
    router.replace(`${url.pathname}${url.search}`, { scroll: false });
  }, [activeWorkspaceMode, lastContentTab, requestedTab, router, tab, readURL]);

  const selectWorkspaceTab = useCallback((value: WorkspaceTab) => {
    // Capture the outgoing tab's scroll before the new content commits; the
    // memory owner applies the reference's restore rule after it renders.
    onBeforeTabChange?.(effectiveWorkspaceTab, value);
    setTab(value);
    if (value !== "transcript") setLastContentTab(value);
    const url = readURL();
    if (value === "clips") {
      url.searchParams.set("tab", value);
      const activeTime = getActiveTime ? getActiveTime() : initialActiveTime;
      if (!url.searchParams.has("t") && activeTime != null && Number.isFinite(activeTime) && activeTime >= 0) {
        url.searchParams.set("t", String(Math.floor(activeTime)));
      }
    } else {
      if (value === "summary") url.searchParams.delete("tab");
      else url.searchParams.set("tab", value);
      url.searchParams.delete("t");
      url.searchParams.delete("from");
    }
    // Tab changes must not reset the page: the reference keeps (and restores)
    // the scroller across tabs. Without `scroll: false` the App Router jumps
    // to the top after every tab switch and fights the per-tab memory.
    router.replace(`${url.pathname}${url.search}`, { scroll: false });
  }, [effectiveWorkspaceTab, getActiveTime, initialActiveTime, onBeforeTabChange, router, readURL]);

  const selectWorkspaceMode = useCallback((value: WorkspaceMode, explicitAnchor?: HTMLElement | null) => {
    if (value !== activeWorkspaceMode) queueScrollHandoff(value, explicitAnchor);
    setWorkspaceModeOverride(value);
    setWorkspaceMode(value);
    const url = readURL();
    if (value === "transcript" && tab === "transcript") {
      setTab(lastContentTab);
      if (lastContentTab === "summary") url.searchParams.delete("tab");
      else url.searchParams.set("tab", lastContentTab);
    }
    if (value === "content") url.searchParams.delete("layout");
    else url.searchParams.set("layout", value);
    router.replace(`${url.pathname}${url.search}`, { scroll: false });
  }, [activeWorkspaceMode, lastContentTab, queueScrollHandoff, router, setWorkspaceMode, tab, readURL]);

  const closeSplitWorkspace = useCallback(() => {
    queueScrollHandoff("content");
    setWorkspaceModeOverride("content");
    setWorkspaceMode("content");
    setTranscriptLocateTarget(null);
    if (tab === "transcript") setTab(lastContentTab);
    const url = readURL();
    url.searchParams.delete("layout");
    router.replace(`${url.pathname}${url.search}`, { scroll: false });
  }, [lastContentTab, queueScrollHandoff, router, setWorkspaceMode, tab, readURL]);

  const togglePanesReversed = useCallback(() => setPanesReversed((value) => !value), []);

  return {
    activeWorkspaceMode,
    closeSplitWorkspace,
    consumeTranscriptLocate,
    effectiveWorkspaceTab,
    lastContentTab,
    panesReversed,
    requestedTime,
    requestTranscriptLocate,
    routeWorkspaceMode,
    selectWorkspaceMode,
    selectWorkspaceTab,
    togglePanesReversed,
    transcriptLocateTarget,
  };
}
