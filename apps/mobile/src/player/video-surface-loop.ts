/** How long frame-by-frame tracking continues after the last change or wake-up event. */
export const SURFACE_ACTIVE_MS = 600;
/** Safety re-check while nothing moves, for layout changes no observed event reports. */
export const SURFACE_IDLE_MS = 500;

export type SurfaceLoopDependencies = {
  /** Measure the frame and push changed geometry; true when it changed (or a push is still in flight). */
  tick(): boolean;
  requestFrame(callback: () => void): unknown;
  cancelFrame(handle: unknown): void;
  setTimer(callback: () => void, milliseconds: number): unknown;
  clearTimer(handle: unknown): void;
  now(): number;
};

/**
 * Tracks the native video surface every frame only while something can move it (scroll,
 * resize, overlay, transition, touch, or geometry still changing). A still page falls back to
 * a slow re-check, so an idle player no longer measures the DOM 60–120 times per second.
 * Exactly one callback is pending at any time.
 */
export function createSurfaceLayoutLoop(deps: SurfaceLoopDependencies) {
  let frame: unknown = null, timer: unknown = null;
  let activeUntil = 0, stopped = false;

  function step() {
    frame = null; timer = null;
    if (stopped) return;
    if (deps.tick()) activeUntil = deps.now() + SURFACE_ACTIVE_MS;
    if (deps.now() < activeUntil) frame = deps.requestFrame(step);
    else timer = deps.setTimer(step, SURFACE_IDLE_MS);
  }

  return {
    /** Measure now (the surface just attached) and keep tracking; replaces any pending check. */
    start() {
      if (stopped) return;
      if (frame != null) deps.cancelFrame(frame);
      if (timer != null) deps.clearTimer(timer);
      activeUntil = deps.now() + SURFACE_ACTIVE_MS;
      step();
    },
    /** Something may have moved the frame: track every frame for a short burst. */
    wake() {
      if (stopped) return;
      activeUntil = deps.now() + SURFACE_ACTIVE_MS;
      if (frame != null) return;
      if (timer != null) { deps.clearTimer(timer); timer = null; }
      frame = deps.requestFrame(step);
    },
    /** Suspend idle/active timers while the document is hidden; wake() resumes immediately. */
    pause() {
      if (stopped) return;
      activeUntil = 0;
      if (frame != null) deps.cancelFrame(frame);
      if (timer != null) deps.clearTimer(timer);
      frame = null; timer = null;
    },
    stop() {
      stopped = true;
      if (frame != null) deps.cancelFrame(frame);
      if (timer != null) deps.clearTimer(timer);
      frame = null; timer = null;
    },
  };
}
