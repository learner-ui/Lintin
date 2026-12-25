import { useEffect } from 'react';
import { Capacitor } from '@capacitor/core';
import { Keyboard } from '@capacitor/keyboard';

/** Keep the active field and, when they fit, its successor above persistent chrome. */
export function uploadFocusScrollDelta(activeTop: number, activeBottom: number, nextBottom: number,
  visibleTop: number, visibleBottom: number): number {
  if (![activeTop, activeBottom, nextBottom, visibleTop, visibleBottom].every(Number.isFinite)
    || visibleBottom <= visibleTop) return 0;
  if (activeTop < visibleTop) return activeTop - visibleTop;
  return Math.min(Math.max(0, Math.max(activeBottom, nextBottom) - visibleBottom), activeTop - visibleTop);
}

/** Native-only viewport adaptation; original form, fixed player and Web CSS stay unchanged. */
export function useUploadKeyboardViewport() {
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const viewport = window.visualViewport;
    let frame = 0;
    let remaining = 0;
    let keyboardVisible = false;
    let disposed = false;
    const cancelFrame = () => { cancelAnimationFrame(frame); frame = 0; };
    const cancel = () => { cancelFrame(); remaining = 0; };
    const align = (active: Element | null = document.activeElement) => {
      if (!(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement)
        || !active.matches('.upload-field > input, .upload-field > textarea')) return;
      const form = active.closest('.audio-upload-form');
      if (!form || !viewport || viewport.scale !== 1) return;
      // A hardware keyboard / ordinary focus must not add a second scroll policy.
      if (!keyboardVisible) return;
      const fields = [...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('.upload-field > input, .upload-field > textarea')];
      const next = fields[fields.indexOf(active) + 1];
      const activeRect = active.getBoundingClientRect();
      const stage = document.querySelector('.main-stage');
      const safeTop = stage ? Number.parseFloat(getComputedStyle(stage).paddingTop) || 0 : 0;
      const topbar = document.querySelector('.dashboard-topbar');
      const top = Math.max(safeTop, topbar?.getBoundingClientRect().bottom ?? 0) + 12;
      const overlays = [...document.querySelectorAll('.global-player, .mobile-nav')]
        .filter(element => getComputedStyle(element).visibility !== 'hidden')
        .map(element => element.getBoundingClientRect()).filter(rect => rect.height > 0 && rect.bottom > 0);
      // In the installed WKWebView, keyboard-panned DOM rects already use the visible
      // screen origin. Adding visualViewport.offsetTop again excludes the nav and
      // makes the visible interval inverted (observed offsetTop=404, height=470).
      const bottom = Math.min(viewport.height, ...overlays.map(rect => rect.top)) - 12;
      const delta = uploadFocusScrollDelta(activeRect.top, activeRect.bottom,
        next?.getBoundingClientRect().bottom ?? activeRect.bottom, top, bottom);
      if (Math.abs(delta) >= 1 && remaining > 0) {
        remaining -= 1;
        window.scrollBy({ top: delta, behavior: 'instant' });
      }
    };
    const schedule = () => {
      cancelFrame();
      if (remaining === 0) return;
      // WebKit can pan again after focus layout. Follow only this bounded focus transition.
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => align()); });
    };
    const begin = () => {
      if (disposed) return;
      if (!document.activeElement?.matches('.upload-field > input, .upload-field > textarea')) {
        cancel();
        return;
      }
      remaining = 3;
      // Start in the focus event; RAF follows subsequent viewport layout.
      align();
      schedule();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (['Escape', 'PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown'].includes(event.key)) cancel();
    };
    const beforeFocusChange = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Element) {
        remaining = 3;
        align(event.relatedTarget);
      }
    };
    // Native form navigation snapshots the new field before its focusin event.
    document.addEventListener('focusout', beforeFocusChange, true);
    document.addEventListener('focusin', begin);
    // Editing can make WebKit pan the caret after focus has already settled.
    document.addEventListener('input', begin);
    viewport?.addEventListener('resize', begin);
    viewport?.addEventListener('scroll', schedule);
    window.addEventListener('pointerdown', cancel, true);
    window.addEventListener('wheel', cancel, true);
    window.addEventListener('touchmove', cancel, true);
    window.addEventListener('keydown', onKeyDown, true);
    const subscriptions = [
      Keyboard.addListener('keyboardDidShow', () => { keyboardVisible = true; begin(); })
        .catch(() => { console.warn('Upload keyboard show listener unavailable.'); }),
      Keyboard.addListener('keyboardWillHide', () => { keyboardVisible = false; cancel(); })
        .catch(() => { console.warn('Upload keyboard hide listener unavailable.'); }),
    ];
    return () => {
      disposed = true;
      cancel();
      document.removeEventListener('focusin', begin);
      document.removeEventListener('focusout', beforeFocusChange, true);
      document.removeEventListener('input', begin);
      viewport?.removeEventListener('resize', begin);
      viewport?.removeEventListener('scroll', schedule);
      window.removeEventListener('pointerdown', cancel, true);
      window.removeEventListener('wheel', cancel, true);
      window.removeEventListener('touchmove', cancel, true);
      window.removeEventListener('keydown', onKeyDown, true);
      for (const subscription of subscriptions) {
        void subscription.then(handle => handle?.remove()).catch(() => console.warn('Upload keyboard listener cleanup failed.'));
      }
    };
  }, []);
}
