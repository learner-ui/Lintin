"use client";

import { useEffect, type RefObject } from "react";

/** Keep the selected library tab at the reference rail's 16px leading inset. */
export function useLibraryTabRailScroll(
  railRef: RefObject<HTMLElement | null>,
  activeKey: string,
) {
  useEffect(() => {
    let frame = 0;
    frame = window.requestAnimationFrame(() => {
      const rail = railRef.current;
      const active = rail?.querySelector<HTMLElement>(`[role="tab"][aria-selected="true"]`);
      if (!rail || !active) return;
      const railRect = rail.getBoundingClientRect();
      const activeLeft = active.getBoundingClientRect().left - railRect.left + rail.scrollLeft;
      rail.scrollTo({ left: Math.max(0, activeLeft - 16), behavior: "auto" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeKey, railRef]);
}
