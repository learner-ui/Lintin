/** Coordinates are visual-viewport CSS pixels, never device pixels. The native
 * layer is clipped to the same scroll containers and hidden behind DOM overlays. */
export function videoSurfaceGeometry(element: HTMLElement) {
  const viewport = window.visualViewport;
  const offsetX = viewport?.offsetLeft ?? 0, offsetY = viewport?.offsetTop ?? 0;
  const width = viewport?.width ?? document.documentElement.clientWidth;
  const height = viewport?.height ?? window.innerHeight;
  const box = element.getBoundingClientRect();
  let left = Math.max(box.left, offsetX), top = Math.max(box.top, offsetY);
  let right = Math.min(box.right, offsetX + width), bottom = Math.min(box.bottom, offsetY + height);
  let visible = document.visibilityState === 'visible' && element.dataset.state === 'ready';
  let radius = 0;
  for (let parent: HTMLElement | null = element; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) < 0.99 || parent.getAttribute('aria-hidden') === 'true') visible = false;
    if (parent !== element && /(hidden|clip|auto|scroll)/.test(style.overflow + style.overflowX + style.overflowY)) {
      const rect = parent.getBoundingClientRect();
      if (Math.abs(rect.left - box.left) < 1 && Math.abs(rect.width - box.width) < 1) radius = Math.max(radius, Number.parseFloat(style.borderTopLeftRadius) || 0);
      if (/(hidden|clip|auto|scroll)/.test(style.overflowX)) { left = Math.max(left, rect.left); right = Math.min(right, rect.right); }
      if (/(hidden|clip|auto|scroll)/.test(style.overflowY)) { top = Math.max(top, rect.top); bottom = Math.min(bottom, rect.bottom); }
    }
  }
  visible &&= right - left > 2 && bottom - top > 2;
  if (visible) {
    // An overlay belongs above the video, including a transparent dismiss scrim.
    const insetX = Math.min(radius + 2, (right - left) / 2), insetY = Math.min(radius + 2, (bottom - top) / 2);
    for (const [x, y] of [[left + insetX, top + insetY], [right - insetX, top + insetY], [left + insetX, bottom - insetY], [right - insetX, bottom - insetY], [(left + right) / 2, (top + bottom) / 2]]) {
      if (!element.contains(document.elementFromPoint(x, y))) { visible = false; break; }
    }
  }
  const round = (value: number) => Math.round(value * 100) / 100;
  return { visible, radius: round(radius), viewportWidth: round(width), x: round(box.left - offsetX), y: round(box.top - offsetY),
    width: round(box.width), height: round(box.height), clipX: round(left - offsetX), clipY: round(top - offsetY),
    clipWidth: round(Math.max(0, right - left)), clipHeight: round(Math.max(0, bottom - top)) };
}
