"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AppIcon, type AppIconName } from "./AppIcon";
import { useTimedPresence } from "./use-timed-presence";
import styles from "./library-membership-select.module.css";

type LibrarySelectOption<T extends string> = {
  label: string;
  value: T;
};

type LibrarySelectProps<T extends string> = {
  label: string;
  variant?: "default" | "page" | "settings" | "membership" | "sort";
  leadingIcon: AppIconName;
  value: T;
  options: readonly LibrarySelectOption<T>[];
  onChange: (value: T) => void;
  className?: string;
  disabled?: boolean;
};

export function LibrarySelect<T extends string>({
  label,
  leadingIcon,
  value,
  options,
  onChange,
  className = "",
  variant = "default",
  disabled = false,
}: LibrarySelectProps<T>) {
  const listboxId = useId();
  const optionsRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: 0, top: 0, height: 384, width: 128, side: "bottom" });
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const pendingFocusIndexRef = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [portalHost, setPortalHost] = useState<Element | null>(null);
  const [withinModal, setWithinModal] = useState(false);
  const { state, isMounted, open: mount, close: unmount } = useTimedPresence(150);
  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));
  const selected = options[selectedIndex];

  useEffect(() => {
    if (open) mount();
    else unmount();
  }, [mount, open, unmount]);

  useEffect(() => {
    if (!open) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node) && !optionsRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      pendingFocusIndexRef.current = null;
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    };
    window.addEventListener("pointerdown", closeOnOutsidePointer);
    window.addEventListener("keydown", closeOnEscape, true);
    return () => { window.removeEventListener("pointerdown", closeOnOutsidePointer); window.removeEventListener("keydown", closeOnEscape, true); };
  }, [open]);

  useEffect(() => {
    if (!open || state !== "open" || pendingFocusIndexRef.current === null) return;
    const index = pendingFocusIndexRef.current;
    const frame = window.requestAnimationFrame(() => {
      if (pendingFocusIndexRef.current !== index) return;
      pendingFocusIndexRef.current = null;
      optionsRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]')[index]?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, state]);

  useLayoutEffect(() => {
    if (!open || variant === "default") return;
    const place = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const viewport = window.visualViewport;
      const leftEdge = viewport?.offsetLeft || 0;
      const topEdge = viewport?.offsetTop || 0;
      const width = viewport?.width || document.documentElement.clientWidth;
      const bottom = topEdge + (viewport?.height || innerHeight);
      const menuWidth = variant === "settings" || variant === "membership" ? Math.min(rect.width + 2, width - 20) : 128;
      const desired = Math.min(384, options.length * (variant === "membership" ? 44 : 32) + 10);
      const above = rect.top - topEdge - 10;
      const below = bottom - rect.bottom - 10;
      const up = below < desired && above > below;
      const height = Math.max(42, Math.min(desired, up ? above : below));
      setPosition({ left: Math.max(leftEdge + 10, Math.min(rect.left, leftEdge + width - menuWidth - 10)), top: up ? rect.top - height - 4 : rect.bottom + 4, height, width: menuWidth, side: up ? "top" : "bottom" });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    window.visualViewport?.addEventListener("resize", place);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      window.visualViewport?.removeEventListener("resize", place);
    };
  }, [open, options.length, variant]);

  function closeAndRestore() {
    pendingFocusIndexRef.current = null;
    setOpen(false);
    triggerRef.current?.focus();
  }

  function openFromKeyboard(index: number | null) {
    setPortalHost(rootRef.current?.closest("dialog") || document.body);
    setWithinModal(Boolean(rootRef.current?.closest('dialog, [aria-modal="true"]')));
    pendingFocusIndexRef.current = index;
    setOpen(true);
  }

  function handleListboxKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const optionsInDom = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    const activeIndex = optionsInDom.indexOf(document.activeElement as HTMLButtonElement);
    if ((event.key === "Enter" || event.key === " ") && activeIndex >= 0) {
      event.preventDefault();
      optionsInDom[activeIndex].click();
      return;
    }
    let nextIndex: number | null = null;
    if (event.key === "ArrowDown") nextIndex = (activeIndex + 1 + optionsInDom.length) % optionsInDom.length;
    if (event.key === "ArrowUp") nextIndex = (activeIndex - 1 + optionsInDom.length) % optionsInDom.length;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = optionsInDom.length - 1;
    if (event.key === "Escape") {
      event.preventDefault();
      closeAndRestore();
      return;
    }
    if (event.key === "Tab") {
      setOpen(false);
      if (withinModal) {
        const modal = rootRef.current?.closest('dialog, [aria-modal="true"]');
        const controls = Array.from(modal?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), [tabindex="0"]') || []).filter(el => el.getClientRects().length > 0);
        const index = controls.indexOf(triggerRef.current!);
        const next = controls[(index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length];
        event.preventDefault();
        (next || triggerRef.current)?.focus({ preventScroll: true });
      }
      return;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    optionsInDom[nextIndex]?.focus();
  }

  const menu = isMounted ? <div
      ref={optionsRef}
      id={listboxId}
      className={variant === "page" ? "search-page-options" : `library-select-listbox${variant === "settings" ? " settings-select-options" : ""}${variant === "membership" ? ` ${styles.options}` : ""}${withinModal ? ` ${styles.modalOptions}` : ""}`}
      data-side={position.side}
      style={variant !== "default" ? { position: "fixed", left: position.left, top: position.top, maxHeight: position.height, width: position.width } : undefined}
      role="listbox"
      tabIndex={-1}
      data-state={state}
      aria-hidden={state === "closed"}
      aria-label={label}
      onKeyDown={handleListboxKeyDown}
    >
      {options.map((option) => <button
        key={option.value}
        type="button"
        role="option"
        aria-selected={option.value === value}
        onClick={() => {
          onChange(option.value);
          closeAndRestore();
        }}
      >
        {option.value === value ? <AppIcon name="check" size={16} /> : null}
        <span>{option.label}</span>
      </button>)}
    </div> : null;

  return <div ref={rootRef} className={`library-select ${variant === "page" ? "search-page-select" : ""} ${variant === "membership" ? styles.root : ""} ${className}`.trim()}>
    <button
      ref={triggerRef}
      className="library-select-trigger"
      type="button"
      disabled={disabled || options.length === 0}
      role="combobox"
      aria-label={label}
      aria-controls={listboxId}
      aria-expanded={open}
      aria-haspopup="listbox"
      onClick={event => { if (!open) openFromKeyboard(event.detail === 0 ? selectedIndex : null); else closeAndRestore(); }}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          openFromKeyboard(event.key === "ArrowDown" ? selectedIndex : options.length - 1);
        }
        if (event.key === "Escape" && open) {
          event.preventDefault();
          closeAndRestore();
        }
      }}
    >
      {variant === "default" || variant === "membership" || variant === "sort" ? <AppIcon name={leadingIcon} size={16} /> : null}
      <span>{selected?.label || label}</span>
      {variant !== "page" ? <AppIcon className="library-select-chevron" name="chevron-down" size={16} /> : null}
    </button>
    {variant !== "default" && menu && portalHost ? createPortal(menu, portalHost) : menu}
  </div>;
}
