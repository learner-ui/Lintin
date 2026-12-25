"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

export type DashboardChromeContextKind = "ask" | "podcast" | "text";

export type DashboardChromeContext = {
  imageUrl?: string;
  kind?: DashboardChromeContextKind;
  label: string;
};

export type DashboardScrollChromeState = {
  context?: DashboardChromeContext;
  contextVisible: boolean;
  goTopVisible: boolean;
  registered: boolean;
  scrimHeight: number;
  toolbarDocked: boolean;
};

type ScrollTarget = Window | HTMLElement;

/** Resolve the dashboard's route-scoped scroll owner after the shell mounts. */
export function getDashboardScrollTarget(selector = ".library-scrollarea") {
  if (typeof document === "undefined") return null;
  return document.querySelector<HTMLElement>(selector);
}

type DashboardScrollChromeController = {
  register: (token: symbol, target: ScrollTarget, context?: DashboardChromeContext) => void;
  publish: (token: symbol, state: Omit<DashboardScrollChromeState, "registered">, target: ScrollTarget) => void;
  unregister: (token: symbol) => void;
  scrollToTop: () => void;
  state: DashboardScrollChromeState;
};

type DashboardScrollChromeOptions = {
  context?: DashboardChromeContext;
  /** On phone indexes, reveal context when the title reaches the sticky header. */
  contextRevealAtChrome?: boolean;
  enabled?: boolean;
  getScrollTarget?: () => ScrollTarget | null;
  goTopInclusive?: boolean;
  goTopThreshold?: number;
  onContextVisibilityChange?: (visible: boolean) => void;
  secondaryStickyAnchorRef?: RefObject<HTMLElement | null>;
  stickyAnchorRef?: RefObject<HTMLElement | null>;
  titleAnchorRef?: RefObject<HTMLElement | null>;
};

const INITIAL_STATE: DashboardScrollChromeState = {
  contextVisible: false,
  goTopVisible: false,
  registered: false,
  scrimHeight: 0,
  toolbarDocked: false,
};

const DashboardScrollChromeContext = createContext<DashboardScrollChromeController | null>(null);

function targetScrollTop(target: ScrollTarget) {
  return target instanceof Window ? target.scrollY : target.scrollTop;
}

function headerHeight() {
  const header = document.querySelector<HTMLElement>(".dashboard-topbar");
  const measured = header ? Number.parseFloat(window.getComputedStyle(header).height) : Number.NaN;
  if (Number.isFinite(measured) && measured > 0) return measured;
  return window.matchMedia("(max-width: 639px)").matches ? 40 : 48;
}

function stickyAnchorDocked(element: HTMLElement | null, scrollOrigin: number) {
  if (!element) return false;
  const stickyTop = Number.parseFloat(window.getComputedStyle(element).top);
  return Number.isFinite(stickyTop) && element.getBoundingClientRect().top <= scrollOrigin + stickyTop + 0.5;
}

function samePublishedState(
  left: Omit<DashboardScrollChromeState, "registered"> | null,
  right: Omit<DashboardScrollChromeState, "registered">,
) {
  if (!left) return false;
  return left.context === right.context
    && left.contextVisible === right.contextVisible
    && left.goTopVisible === right.goTopVisible
    && left.scrimHeight === right.scrimHeight
    && left.toolbarDocked === right.toolbarDocked;
}

export function DashboardScrollChromeProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<DashboardScrollChromeState>(INITIAL_STATE);
  const activeTokenRef = useRef<symbol | null>(null);
  const scrollTargetRef = useRef<ScrollTarget | null>(null);

  const register = useCallback((token: symbol, target: ScrollTarget, context?: DashboardChromeContext) => {
    activeTokenRef.current = token;
    scrollTargetRef.current = target;
    setState({ ...INITIAL_STATE, context, registered: true });
  }, []);

  const publish = useCallback((
    token: symbol,
    nextState: Omit<DashboardScrollChromeState, "registered">,
    target: ScrollTarget,
  ) => {
    if (activeTokenRef.current !== token) return;
    scrollTargetRef.current = target;
    setState((current) => {
      const next = { ...nextState, registered: true };
      return current.registered
        && current.context === next.context
        && current.contextVisible === next.contextVisible
        && current.goTopVisible === next.goTopVisible
        && current.scrimHeight === next.scrimHeight
        && current.toolbarDocked === next.toolbarDocked
        ? current
        : next;
    });
  }, []);

  const unregister = useCallback((token: symbol) => {
    if (activeTokenRef.current !== token) return;
    activeTokenRef.current = null;
    scrollTargetRef.current = null;
    setState(INITIAL_STATE);
  }, []);

  const scrollToTop = useCallback(() => {
    (scrollTargetRef.current || window).scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  const value = useMemo(() => ({ publish, register, scrollToTop, state, unregister }), [publish, register, scrollToTop, state, unregister]);
  return <DashboardScrollChromeContext.Provider value={value}>{children}</DashboardScrollChromeContext.Provider>;
}

export function useDashboardScrollChromeController() {
  const controller = useContext(DashboardScrollChromeContext);
  if (!controller) throw new Error("Dashboard scroll chrome must be used inside DashboardScrollChromeProvider.");
  return controller;
}

/**
 * Publishes scroll-responsive page chrome from real geometry. Go Top, compact
 * context, sticky docking, and Scrim height remain independent state tracks.
 */
export function useDashboardScrollChrome({
  context,
  contextRevealAtChrome = false,
  enabled = true,
  getScrollTarget,
  goTopInclusive = false,
  goTopThreshold = 60,
  onContextVisibilityChange,
  secondaryStickyAnchorRef,
  stickyAnchorRef,
  titleAnchorRef,
}: DashboardScrollChromeOptions) {
  const { publish: publishChrome, register, unregister } = useDashboardScrollChromeController();
  const tokenRef = useRef(Symbol("dashboard-scroll-chrome"));
  const lastPublishedRef = useRef<Omit<DashboardScrollChromeState, "registered"> | null>(null);
  const lastContextVisibleRef = useRef(false);
  const visibilityCallbackRef = useRef(onContextVisibilityChange);

  useEffect(() => {
    visibilityCallbackRef.current = onContextVisibilityChange;
  }, [onContextVisibilityChange]);

  useEffect(() => {
    if (!enabled) return;
    const target = getScrollTarget?.() || window;
    const token = tokenRef.current;
    let animationFrame = 0;
    register(token, target, context);

    const publish = () => {
      animationFrame = 0;
      const currentTarget = getScrollTarget?.() || target;
      const scrollTop = targetScrollTop(currentTarget);
      const chromeHeight = headerHeight();
      // Sticky offsets belong to the scrollport, which starts below the iOS safe area.
      const scrollOrigin = currentTarget instanceof Window
        ? 0
        : currentTarget.getBoundingClientRect().top + currentTarget.clientTop;
      const revealAtMobileChrome = contextRevealAtChrome
        && window.matchMedia("(max-width: 639px)").matches;
      const contextVisible = revealAtMobileChrome
        ? Boolean(
          context
          && titleAnchorRef?.current
          && titleAnchorRef.current.getBoundingClientRect().bottom < scrollOrigin + chromeHeight,
        )
        : Boolean(context && titleAnchorRef?.current && titleAnchorRef.current.getBoundingClientRect().bottom < scrollOrigin);
      const stickyRefs = [stickyAnchorRef, secondaryStickyAnchorRef].filter((ref): ref is RefObject<HTMLElement | null> => Boolean(ref));
      const stickyElements = stickyRefs.map((ref) => ref.current).filter((element): element is HTMLElement => Boolean(element));
      const toolbarDocked = stickyRefs.length > 0
        && stickyElements.length === stickyRefs.length
        && stickyElements.every((element) => stickyAnchorDocked(element, scrollOrigin));
      const dockedHeight = toolbarDocked
        ? chromeHeight + stickyElements.reduce((height, element) => height + element.getBoundingClientRect().height, 0)
        : 0;
      const nextState = {
        context,
        contextVisible,
        goTopVisible: goTopInclusive ? scrollTop >= goTopThreshold : scrollTop > goTopThreshold,
        scrimHeight: dockedHeight || (contextVisible ? chromeHeight : 0),
        toolbarDocked,
      };
      if (!samePublishedState(lastPublishedRef.current, nextState)) {
        lastPublishedRef.current = nextState;
        publishChrome(token, nextState, currentTarget);
      }
      if (lastContextVisibleRef.current !== contextVisible) {
        lastContextVisibleRef.current = contextVisible;
        visibilityCallbackRef.current?.(contextVisible);
      }
    };

    const schedulePublish = () => {
      if (!animationFrame) animationFrame = window.requestAnimationFrame(publish);
    };

    publish();
    target.addEventListener("scroll", schedulePublish, { passive: true });
    window.addEventListener("resize", schedulePublish);
    return () => {
      if (animationFrame) window.cancelAnimationFrame(animationFrame);
      target.removeEventListener("scroll", schedulePublish);
      window.removeEventListener("resize", schedulePublish);
      lastPublishedRef.current = null;
      lastContextVisibleRef.current = false;
      unregister(token);
    };
  }, [
    context,
    contextRevealAtChrome,
    enabled,
    getScrollTarget,
    goTopInclusive,
    goTopThreshold,
    publishChrome,
    register,
    secondaryStickyAnchorRef,
    stickyAnchorRef,
    titleAnchorRef,
    unregister,
  ]);
}
