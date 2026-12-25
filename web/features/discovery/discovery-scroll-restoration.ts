/** The app route of a URL: its path on Web, or the `#/…` route inside the iOS HashRouter bundle. */
export function routeLocation(url: { pathname: string; search: string; hash?: string }) {
  if (!url.hash?.startsWith("#/")) return { pathname: url.pathname, search: url.search };
  const route = new URL(url.hash.slice(1), "https://route.invalid");
  return { pathname: route.pathname, search: route.search };
}

/** Restore only this index/query, once ready, and yield to input even while loading. */
export function restoreDiscoveryPosition(key: string, ready: boolean, browser: Window = window) {
  let raw: string | null;
  try { raw = browser.sessionStorage.getItem(key); } catch { return () => {}; }
  if (!raw) return () => {};
  let top: number;
  try {
    const saved = JSON.parse(raw) as { source?: unknown; scrollY?: unknown };
    const route = routeLocation(browser.location);
    if (saved.source !== `${route.pathname}${route.search}` || typeof saved.scrollY !== "number" || !Number.isFinite(saved.scrollY)) throw new Error("Invalid return position");
    top = Math.max(0, saved.scrollY);
  } catch {
    try { browser.sessionStorage.removeItem(key); } catch { /* Optional session memory. */ }
    return () => {};
  }
  let frame = 0;
  let stopped = false;
  const cleanup = () => {
    stopped = true;
    browser.cancelAnimationFrame(frame);
    for (const type of ["wheel", "touchstart", "pointerdown"]) browser.removeEventListener(type, interrupt, true);
    browser.removeEventListener("keydown", onKey, true);
  };
  function interrupt() {
    cleanup();
    try { if (browser.sessionStorage.getItem(key) === raw) browser.sessionStorage.removeItem(key); } catch { /* Optional session memory. */ }
  }
  function onKey(event: KeyboardEvent) {
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) interrupt();
  }
  for (const type of ["wheel", "touchstart", "pointerdown"]) browser.addEventListener(type, interrupt, { capture: true, passive: true });
  browser.addEventListener("keydown", onKey, true);
  if (ready) frame = browser.requestAnimationFrame(() => {
    if (stopped) return;
    browser.scrollTo({ top, behavior: "instant" });
    interrupt();
  });
  return cleanup;
}
