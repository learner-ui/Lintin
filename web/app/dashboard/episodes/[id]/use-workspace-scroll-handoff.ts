"use client";

import { useCallback, useLayoutEffect, useRef } from "react";
import type { WorkspaceMode } from "./episode-types";

type WorkspaceScrollAnchor = {
  id: string;
  top: number;
};

type WorkspaceScrollHandoff = {
  mode: WorkspaceMode;
  top: number;
  distanceFromEnd: number;
  anchorId: string | null;
  anchorTop: number | null;
};

type UseWorkspaceScrollHandoffOptions = {
  activeWorkspaceMode: WorkspaceMode;
  routeWorkspaceMode: WorkspaceMode | null;
};

export function useWorkspaceScrollHandoff({
  activeWorkspaceMode,
  routeWorkspaceMode,
}: UseWorkspaceScrollHandoffOptions) {
  const workspaceScrollHandoffRef = useRef<WorkspaceScrollHandoff | null>(null);
  const workspaceReadingAnchorIdRef = useRef<string | null>(null);

  const getScrollTargetForMode = useCallback((mode: WorkspaceMode): Window | HTMLElement => {
    if (mode === "content") return window;
    const workspace = document.querySelector<HTMLElement>(".episode-layout.is-split .episode-workspace");
    if (!workspace) return window;
    const overflowY = window.getComputedStyle(workspace).overflowY;
    return /(auto|scroll)/.test(overflowY) && workspace.scrollHeight > workspace.clientHeight + 1
      ? workspace
      : window;
  }, []);

  const getScrollTarget = useCallback(
    () => getScrollTargetForMode(activeWorkspaceMode),
    [activeWorkspaceMode, getScrollTargetForMode],
  );

  const getReadingAnchor = useCallback((explicitAnchor?: HTMLElement | null): WorkspaceScrollAnchor | null => {
    const anchors = Array.from(document.querySelectorAll<HTMLElement>("[data-workspace-scroll-anchor]"));
    if (!anchors.length) return null;
    const scrollTarget = getScrollTargetForMode(activeWorkspaceMode);
    const viewport = scrollTarget instanceof Window
      ? { top: 0, bottom: window.innerHeight }
      : scrollTarget.getBoundingClientRect();
    const isVisible = (element: HTMLElement) => {
      const bounds = element.getBoundingClientRect();
      return bounds.bottom > viewport.top + 1 && bounds.top < viewport.bottom - 1;
    };
    const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-workspace-scroll-anchor]");
    const previous = workspaceReadingAnchorIdRef.current
      ? anchors.find((element) => element.dataset.workspaceScrollAnchor === workspaceReadingAnchorIdRef.current)
      : null;
    const anchor = (explicitAnchor && isVisible(explicitAnchor) ? explicitAnchor : null)
      || (focused && isVisible(focused) ? focused : null)
      || (previous && isVisible(previous) ? previous : null)
      || anchors.filter(isVisible).sort((left, right) => (
        Math.abs(left.getBoundingClientRect().top - (viewport.top + 160))
        - Math.abs(right.getBoundingClientRect().top - (viewport.top + 160))
      ))[0];
    if (!anchor) return null;
    const anchorId = anchor.dataset.workspaceScrollAnchor;
    if (!anchorId) return null;
    workspaceReadingAnchorIdRef.current = anchorId;
    return { id: anchorId, top: anchor.getBoundingClientRect().top };
  }, [activeWorkspaceMode, getScrollTargetForMode]);

  const queueScrollHandoff = useCallback((mode: WorkspaceMode, explicitAnchor?: HTMLElement | null) => {
    const scrollTarget = getScrollTargetForMode(activeWorkspaceMode);
    const anchor = getReadingAnchor(explicitAnchor);
    const maxScrollTop = scrollTarget instanceof Window
      ? Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
      : Math.max(0, scrollTarget.scrollHeight - scrollTarget.clientHeight);
    workspaceScrollHandoffRef.current = {
      mode,
      top: scrollTarget instanceof Window ? scrollTarget.scrollY : scrollTarget.scrollTop,
      distanceFromEnd: Math.max(0, maxScrollTop - (scrollTarget instanceof Window ? scrollTarget.scrollY : scrollTarget.scrollTop)),
      anchorId: anchor?.id || null,
      anchorTop: anchor?.top ?? null,
    };
  }, [activeWorkspaceMode, getReadingAnchor, getScrollTargetForMode]);

  useLayoutEffect(() => {
    const handoff = workspaceScrollHandoffRef.current;
    if (!handoff || handoff.mode !== activeWorkspaceMode) return;
    const target = getScrollTargetForMode(activeWorkspaceMode);
    const anchoringTarget = target instanceof Window ? document.documentElement : target;
    const previousOverflowAnchor = anchoringTarget.style.overflowAnchor;
    anchoringTarget.style.overflowAnchor = "none";
    const scrollWindowImmediately = (top: number) => {
      const root = document.documentElement;
      const previousScrollBehavior = root.style.scrollBehavior;
      root.style.scrollBehavior = "auto";
      window.scrollTo({ top, behavior: "auto" });
      root.style.scrollBehavior = previousScrollBehavior;
    };
    const targetMaxScrollTop = target instanceof Window
      ? Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
      : Math.max(0, target.scrollHeight - target.clientHeight);
    const preservedTop = Math.max(0, targetMaxScrollTop - handoff.distanceFromEnd);
    if (target instanceof Window) {
      scrollWindowImmediately(preservedTop);
    } else {
      scrollWindowImmediately(0);
      target.scrollTop = preservedTop;
    }
    if (handoff.anchorId && handoff.anchorTop != null) {
      const anchor = document.querySelector<HTMLElement>(`[data-workspace-scroll-anchor="${handoff.anchorId}"]`);
      if (anchor) {
        const delta = anchor.getBoundingClientRect().top - handoff.anchorTop;
        if (target instanceof Window) scrollWindowImmediately(target.scrollY + delta);
        else target.scrollTop += delta;
      }
    }
    const routeSettled = handoff.mode === "content"
      ? routeWorkspaceMode === null || routeWorkspaceMode === "content"
      : routeWorkspaceMode === handoff.mode;
    if (routeSettled) workspaceScrollHandoffRef.current = null;
    if (!(target instanceof Window)) {
      return () => {
        anchoringTarget.style.overflowAnchor = previousOverflowAnchor;
      };
    }
    const frame = window.requestAnimationFrame(() => {
      anchoringTarget.style.overflowAnchor = previousOverflowAnchor;
    });
    return () => {
      window.cancelAnimationFrame(frame);
      anchoringTarget.style.overflowAnchor = previousOverflowAnchor;
    };
  }, [activeWorkspaceMode, getScrollTargetForMode, routeWorkspaceMode]);

  return {
    getReadingAnchor,
    getScrollTarget,
    getScrollTargetForMode,
    queueScrollHandoff,
  };
}
