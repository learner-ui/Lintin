"use client";
import { useRouter, useSearchParams } from "./workspace-navigation-route";
import { useCallback, useEffect, useRef, useState } from "react";
import { isWorkspaceMode, resolveWorkspaceLayout } from "../../../../web/features/workspace/workspace-layout-preference";
import { useWorkspaceLayoutPreference } from "../../../../web/features/workspace/use-workspace-layout-preference";
const VALID_TABS = ["summary", "mindmap", "transcript", "clips", "keywords", "highlights", "shownotes"];
function finiteNonNegative(value) {
    const parsed = value === null ? Number.NaN : Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : Number.NaN;
}
export function useWorkspaceNavigation({ episodeId, activeTime, workspaceReady, queueScrollHandoff, onBeforeTabChange, }) {
    const router = useRouter();
    const searchParams = useSearchParams();
    const requestedTime = finiteNonNegative(searchParams.get("t"));
    const requestedLocate = finiteNonNegative(searchParams.get("locate"));
    const requestedTab = searchParams.get("tab");
    const requestedLayout = searchParams.get("layout");
    const routeWorkspaceMode = isWorkspaceMode(requestedLayout) ? requestedLayout : null;
    const [tab, setTab] = useState(requestedTab && VALID_TABS.includes(requestedTab) ? requestedTab : "summary");
    const { preference, desktop, setMode: setWorkspaceMode } = useWorkspaceLayoutPreference();
    const [workspaceModeOverride, setWorkspaceModeOverride] = useState(null);
    const activeWorkspaceMode = resolveWorkspaceLayout(workspaceModeOverride ?? routeWorkspaceMode, preference, desktop, workspaceReady);
    const [panesReversed, setPanesReversed] = useState(false);
    const [transcriptLocateTarget, setTranscriptLocateTarget] = useState(null);
    const transcriptLocateRequestIdRef = useRef(0);
    const [lastContentTab, setLastContentTab] = useState("summary");
    const effectiveWorkspaceTab = activeWorkspaceMode === "transcript" && tab === "transcript" ? lastContentTab : tab;
    useEffect(() => {
        if (routeWorkspaceMode)
            setWorkspaceMode(routeWorkspaceMode);
    }, [routeWorkspaceMode, setWorkspaceMode]);
    const requestTranscriptLocate = useCallback((seconds) => {
        transcriptLocateRequestIdRef.current += 1;
        setTranscriptLocateTarget({ seconds, requestId: transcriptLocateRequestIdRef.current });
    }, []);
    const consumeTranscriptLocate = useCallback((requestId) => {
        setTranscriptLocateTarget((current) => current?.requestId === requestId ? null : current);
    }, []);
    useEffect(() => {
        const frame = window.requestAnimationFrame(() => setWorkspaceModeOverride(null));
        return () => window.cancelAnimationFrame(frame);
    }, [routeWorkspaceMode]);
    useEffect(() => {
        const frame = window.requestAnimationFrame(() => {
            if (requestedTab && VALID_TABS.includes(requestedTab))
                setTab(requestedTab);
        });
        return () => window.cancelAnimationFrame(frame);
    }, [episodeId, requestedTab]);
    useEffect(() => {
        if (!Number.isFinite(requestedLocate) || requestedLocate < 0)
            return;
        const frame = window.requestAnimationFrame(() => requestTranscriptLocate(requestedLocate));
        return () => window.cancelAnimationFrame(frame);
    }, [episodeId, requestedLocate, requestTranscriptLocate]);
    useEffect(() => {
        if (activeWorkspaceMode !== "transcript" || tab !== "transcript" || requestedTab !== "transcript")
            return;
        const nextTab = lastContentTab;
        const url = new URL(window.location.href);
        if (nextTab === "summary")
            url.searchParams.delete("tab");
        else
            url.searchParams.set("tab", nextTab);
        url.searchParams.set("layout", activeWorkspaceMode);
        router.replace(`${url.pathname}${url.search}`, { scroll: false });
    }, [activeWorkspaceMode, lastContentTab, requestedTab, router, tab]);
    const selectWorkspaceTab = useCallback((value) => {
        // Capture the outgoing tab's scroll before the new content commits; the
        // memory owner applies the reference's restore rule after it renders.
        onBeforeTabChange?.(effectiveWorkspaceTab, value);
        setTab(value);
        if (value !== "transcript")
            setLastContentTab(value);
        const url = new URL(window.location.href);
        if (value === "clips") {
            url.searchParams.set("tab", value);
            if (!url.searchParams.has("t") && Number.isFinite(activeTime) && activeTime >= 0) {
                url.searchParams.set("t", String(Math.floor(activeTime)));
            }
        }
        else {
            if (value === "summary")
                url.searchParams.delete("tab");
            else
                url.searchParams.set("tab", value);
            url.searchParams.delete("t");
            url.searchParams.delete("from");
        }
        // Tab changes must not reset the page: the reference keeps (and restores)
        // the scroller across tabs. Without `scroll: false` the App Router jumps
        // to the top after every tab switch and fights the per-tab memory.
        router.replace(`${url.pathname}${url.search}`, { scroll: false });
    }, [activeTime, effectiveWorkspaceTab, onBeforeTabChange, router]);
    const selectWorkspaceMode = useCallback((value, explicitAnchor) => {
        if (value !== activeWorkspaceMode)
            queueScrollHandoff(value, explicitAnchor);
        setWorkspaceModeOverride(value);
        setWorkspaceMode(value);
        const url = new URL(window.location.href);
        if (value === "transcript" && tab === "transcript") {
            setTab(lastContentTab);
            if (lastContentTab === "summary")
                url.searchParams.delete("tab");
            else
                url.searchParams.set("tab", lastContentTab);
        }
        if (value === "content")
            url.searchParams.delete("layout");
        else
            url.searchParams.set("layout", value);
        router.replace(`${url.pathname}${url.search}`, { scroll: false });
    }, [activeWorkspaceMode, lastContentTab, queueScrollHandoff, router, setWorkspaceMode, tab]);
    const closeSplitWorkspace = useCallback(() => {
        queueScrollHandoff("content");
        setWorkspaceModeOverride("content");
        setWorkspaceMode("content");
        setTranscriptLocateTarget(null);
        if (tab === "transcript")
            setTab(lastContentTab);
        const url = new URL(window.location.href);
        url.searchParams.delete("layout");
        router.replace(`${url.pathname}${url.search}`, { scroll: false });
    }, [lastContentTab, queueScrollHandoff, router, setWorkspaceMode, tab]);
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
