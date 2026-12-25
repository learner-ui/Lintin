"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/** Modal lifecycle stays independent of drag updates so focus never jumps mid-drag. */
export function useHomeCustomizeDialog(
  dialog: RefObject<HTMLElement | null>, activeId: string | null, onCancel: () => void,
) {
  const [closing, setClosing] = useState(false);
  const pending = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const state = useRef({ activeId, onCancel });
  useEffect(() => { state.current = { activeId, onCancel }; }, [activeId, onCancel]);

  const close = useCallback((action: () => void) => {
    if (pending.current) return;
    pending.current = true;
    setClosing(true);
    const delay = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 300;
    timer.current = setTimeout(action, delay);
  }, []);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.current?.querySelector<HTMLElement>(".podwise-home-drag-handle")?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !state.current.activeId) {
        event.preventDefault();
        close(state.current.onCancel);
      }
      if (event.key !== "Tab") return;
      const elements = [...(dialog.current?.querySelectorAll<HTMLElement>(
        "button:not(:disabled), [href], [tabindex]:not([tabindex='-1'])",
      ) ?? [])];
      const first = elements[0], last = elements.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault(); last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first?.focus();
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      if (timer.current) clearTimeout(timer.current);
      document.body.style.overflow = overflow;
      document.removeEventListener("keydown", keydown);
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [dialog, close]);
  return { closing, close };
}
