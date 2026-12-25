"use client";

import { useRef, type MouseEvent, type PointerEvent } from "react";

function isBackdrop(event: MouseEvent<HTMLElement> | PointerEvent<HTMLElement>) {
  if (event.target !== event.currentTarget) return false;
  // Native dialog ::backdrop targets the dialog itself, including its padding.
  // Only coordinates outside the border box belong to the backdrop.
  if (event.currentTarget.tagName !== "DIALOG") return true;
  const rect = event.currentTarget.getBoundingClientRect();
  return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
}

/** A backdrop owns the whole gesture; its exiting layer must stay hit-testable until unmounted. */
export function useBackdropDismiss(onDismiss: () => void, enabled = true) {
  const startedOutside = useRef(false);
  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      // WebKit needs the default pointer sequence to emit the later touch click.
      startedOutside.current = isBackdrop(event) && event.button === 0 && event.isPrimary;
    },
    onPointerCancel() { startedOutside.current = false; },
    onClick(event: MouseEvent<HTMLElement>) {
      if (!isBackdrop(event)) { startedOutside.current = false; return; }
      event.preventDefault();
      event.stopPropagation();
      const outsideClick = startedOutside.current || event.detail === 0;
      startedOutside.current = false;
      if (enabled && outsideClick) onDismiss();
    },
  };
}
