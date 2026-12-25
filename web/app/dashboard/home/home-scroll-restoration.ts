export const HOME_RETURN_POSITION_KEY = "shengzhi-home-return-position-v2";

const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", " "]);

/** Wait for Home's data, but yield permanently as soon as the user takes control. */
export function restoreHomePosition(page: HTMLElement | null, ready: boolean, browser: Window = window) {
  const noop = () => {};
  let raw: string | null;
  try {
    raw = browser.sessionStorage.getItem(HOME_RETURN_POSITION_KEY);
  } catch {
    // Scroll memory is best-effort when the browser disallows session storage.
    return noop;
  }
  if (!raw || !page) return noop;

  let frame = 0;
  let stopped = false;
  const cleanup = () => {
    stopped = true;
    browser.cancelAnimationFrame(frame);
    for (const type of ["wheel", "touchstart", "pointerdown"]) browser.removeEventListener(type, interrupt, true);
    browser.removeEventListener("keydown", onKey, true);
  };
  const consume = () => {
    try {
      // A new navigation may already have saved a newer position.
      if (browser.sessionStorage.getItem(HOME_RETURN_POSITION_KEY) === raw) {
        browser.sessionStorage.removeItem(HOME_RETURN_POSITION_KEY);
      }
    } catch {
      // Restricted storage must not block navigation or user scrolling.
    }
  };
  function interrupt() {
    cleanup();
    consume();
  }
  function onKey(event: KeyboardEvent) {
    if (SCROLL_KEYS.has(event.key)) interrupt();
  }

  for (const type of ["wheel", "touchstart", "pointerdown"]) browser.addEventListener(type, interrupt, { capture: true, passive: true });
  browser.addEventListener("keydown", onKey, true);
  // Listen even before data arrives: a slow response must not override an earlier gesture.
  if (ready) {
    frame = browser.requestAnimationFrame(() => {
      if (stopped) return;
      try {
        const saved = JSON.parse(raw) as { scrollY?: unknown; rails?: unknown } | null;
        const top = typeof saved?.scrollY === "number" && Number.isFinite(saved.scrollY) ? Math.max(0, saved.scrollY) : 0;
        const rails = saved?.rails && typeof saved.rails === "object" ? saved.rails as Record<string, unknown> : {};
        page.querySelectorAll<HTMLElement>("[data-home-rail-key]").forEach((rail) => {
          const left = rails[rail.dataset.homeRailKey || ""];
          if (typeof left === "number" && Number.isFinite(left)) rail.scrollTo({ left: Math.max(0, left), behavior: "instant" });
        });
        browser.scrollTo({ top, behavior: "instant" });
      } catch {
        // Invalid saved data is disposable; it must not strand the restore lifecycle.
      } finally {
        interrupt();
      }
    });
  }
  // Effect cleanup preserves a pending snapshot across readiness updates / StrictMode.
  return cleanup;
}
