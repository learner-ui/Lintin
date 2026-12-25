/**
 * Per-tab scroll memory for the episode workspace, modelled on the reference.
 *
 * Measured on Podwise (1440x560 so the page scrolls; tab bar sticks once the
 * scroller has moved S = 205px):
 *
 *   T1  Mindmap@250 -> Summary(no memory)   => 205   (min(current, S))
 *   T1  Summary@205 -> Mindmap(saved 250)   => 250   (exact restore)
 *   T2  Summary@500 -> Mindmap(saved 100)   => 205   (max(saved, S): header stays collapsed)
 *   T2  Mindmap@205 -> Summary(saved 500)   => 500
 *   T3  Mindmap@0   -> Summary(saved 500)   => 500   (current below S: exact restore)
 *   X1  Mindmap@50  -> Summary(saved 0)     => 50    (saved 0 counts as no memory)
 *   X1  Summary@30  -> Mindmap(saved 50)    => 50
 *   X2  Mindmap@240 -> Summary(saved 30)    => 205
 *   C2  Mindmap@180 -> Summary(never seen)  => 180   (min(current, S))
 *
 * One rule explains every row: a tab remembers where it was left; returning
 * restores that position, except that once the header has collapsed (current
 * scroll >= S) a switch never un-collapses it, so the target is clamped up to
 * S; a tab with no memory opens at the top of its content while keeping the
 * header as collapsed as it already was.
 */

export type TabScrollTargetInput = {
  /** Scroll position of the shared scroller at the moment the tab was switched. */
  current: number;
  /** Position remembered for the incoming tab; 0 or undefined means no memory. */
  saved: number | undefined;
  /** Scroll position at which the sticky tab bar becomes stuck. */
  threshold: number;
  /** Largest reachable scroll position of the scroller after the new tab rendered. */
  maxScrollTop: number;
};

export function resolveTabScrollTarget({ current, saved, threshold, maxScrollTop }: TabScrollTargetInput): number {
  const clamp = (value: number) => Math.min(Math.max(0, value), Math.max(0, maxScrollTop));
  if (!saved || saved <= 0) return clamp(Math.min(current, threshold));
  return clamp(current >= threshold ? Math.max(saved, threshold) : saved);
}

export type ScrollOwner = Window | HTMLElement;

export function readScrollTop(target: ScrollOwner): number {
  return target instanceof Window ? target.scrollY : target.scrollTop;
}

export function readMaxScrollTop(target: ScrollOwner): number {
  return target instanceof Window
    ? Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
    : Math.max(0, target.scrollHeight - target.clientHeight);
}

/**
 * The scroll position at which `nav` (position: sticky) becomes stuck. Derived
 * from the in-flow element right after it rather than from `nav` itself: a
 * stuck sticky box reports its stuck rect, and Chrome's `offsetTop` also drifts
 * once stuck (measured 301 -> 306 -> 331 while scrolling), whereas the
 * following section keeps its normal-flow position. Verified against a binary
 * search of the real stuck point on the local page: formula 205, actual 204.3.
 */
export function measureStickyThreshold(nav: HTMLElement, target: ScrollOwner): number | null {
  const content = nav.nextElementSibling as HTMLElement | null;
  if (!content) return null;
  const navStyle = window.getComputedStyle(nav);
  const stickyTop = Number.parseFloat(navStyle.top);
  if (!Number.isFinite(stickyTop)) return null;
  const marginBetween = (Number.parseFloat(navStyle.marginBottom) || 0)
    + (Number.parseFloat(window.getComputedStyle(content).marginTop) || 0);
  const scrollerTop = target instanceof Window ? 0 : target.getBoundingClientRect().top;
  const contentTop = content.getBoundingClientRect().top - scrollerTop + readScrollTop(target);
  const navStaticTop = contentTop - marginBetween - nav.getBoundingClientRect().height;
  return Math.max(0, navStaticTop - stickyTop);
}

export function applyScrollTopImmediately(target: ScrollOwner, top: number): void {
  if (target instanceof Window) {
    const root = document.documentElement;
    const previousScrollBehavior = root.style.scrollBehavior;
    root.style.scrollBehavior = "auto";
    window.scrollTo({ top, behavior: "auto" });
    root.style.scrollBehavior = previousScrollBehavior;
    return;
  }
  target.scrollTop = top;
}
