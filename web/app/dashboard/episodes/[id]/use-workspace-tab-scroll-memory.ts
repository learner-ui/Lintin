"use client";

import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import type { WorkspaceTab } from "./episode-types";
import {
  applyScrollTopImmediately,
  measureStickyThreshold,
  readMaxScrollTop,
  readScrollTop,
  resolveTabScrollTarget,
  type ScrollOwner,
} from "./workspace-tab-scroll";

type PendingTabSwitch = {
  to: WorkspaceTab;
  current: number;
};

type UseWorkspaceTabScrollMemoryOptions = {
  effectiveWorkspaceTab: WorkspaceTab;
  getScrollTarget: () => ScrollOwner;
  stickyNavRef: RefObject<HTMLElement | null>;
  contentReady?: boolean;
};

/**
 * Remembers where each workspace tab was left and restores it on return using
 * the reference's rule (see workspace-tab-scroll.ts). The outgoing position
 * has to be captured in the click handler, before React commits the new tab:
 * a shorter tab (Summary 3463px -> Mindmap 852px) clamps the scroller the
 * moment its DOM lands, so a layout effect would already read the clamped
 * value. Only user/programmatic `selectWorkspaceTab` calls record memory; a
 * URL-driven tab change leaves the browser's own restoration alone.
 */
export function useWorkspaceTabScrollMemory({
  effectiveWorkspaceTab,
  getScrollTarget,
  stickyNavRef,
  contentReady = true,
}: UseWorkspaceTabScrollMemoryOptions) {
  const memoryRef = useRef(new Map<WorkspaceTab, number>());
  const pendingRef = useRef<PendingTabSwitch | null>(null);

  const rememberTabScroll = useCallback((from: WorkspaceTab, to: WorkspaceTab) => {
    if (from === to) return;
    const current = readScrollTop(getScrollTarget());
    memoryRef.current.set(from, current);
    pendingRef.current = { to, current };
  }, [getScrollTarget]);

  useLayoutEffect(() => {
    const pending = pendingRef.current;
    if (!pending) return;
    if (!contentReady && pending.to === effectiveWorkspaceTab) return;
    pendingRef.current = null;
    if (pending.to !== effectiveWorkspaceTab) return;
    const nav = stickyNavRef.current;
    const target = getScrollTarget();
    const threshold = nav ? measureStickyThreshold(nav, target) : null;
    if (threshold == null) return;
    const anchoringTarget = target instanceof Window ? document.documentElement : target;
    const previousOverflowAnchor = anchoringTarget.style.overflowAnchor;
    anchoringTarget.style.overflowAnchor = "none";
    applyScrollTopImmediately(target, resolveTabScrollTarget({
      current: pending.current,
      saved: memoryRef.current.get(effectiveWorkspaceTab),
      threshold,
      maxScrollTop: readMaxScrollTop(target),
    }));
    const frame = window.requestAnimationFrame(() => {
      anchoringTarget.style.overflowAnchor = previousOverflowAnchor;
    });
    return () => {
      window.cancelAnimationFrame(frame);
      anchoringTarget.style.overflowAnchor = previousOverflowAnchor;
    };
  }, [effectiveWorkspaceTab, getScrollTarget, stickyNavRef, contentReady]);

  return { rememberTabScroll };
}
