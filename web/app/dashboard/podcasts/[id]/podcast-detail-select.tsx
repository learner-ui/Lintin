"use client";

import { useEffect, useId, useRef } from "react";
import { AppIcon, type AppIconName } from "../../../../components/AppIcon";
import { useTimedPresence } from "../../../../components/use-timed-presence";

type Option<T extends string> = {
  label: string;
  value: T;
};

type Props<T extends string> = {
  label: string;
  disabled?: boolean;
  leadingIcon: AppIconName;
  value: T;
  options: readonly Option<T>[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (value: T) => void;
};

export function PodcastDetailSelect<T extends string>({
  label,
  disabled = false,
  leadingIcon,
  value,
  options,
  open,
  onOpenChange,
  onChange,
}: Props<T>) {
  const listboxId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const pendingFocusIndexRef = useRef<number | null>(null);
  const {
    state: presenceState,
    isMounted: presenceIsMounted,
    open: openPresence,
    close: closePresence,
  } = useTimedPresence(150);
  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));
  const selected = options[selectedIndex];

  useEffect(() => {
    if (open) openPresence();
    else closePresence();
  }, [closePresence, open, openPresence]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) onOpenChange(false);
    };
    window.addEventListener("pointerdown", dismiss);
    return () => window.removeEventListener("pointerdown", dismiss);
  }, [onOpenChange, open]);

  useEffect(() => {
    if (!open || presenceState !== "open" || pendingFocusIndexRef.current === null) return;
    const index = pendingFocusIndexRef.current;
    pendingFocusIndexRef.current = null;
    window.requestAnimationFrame(() => {
      rootRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]')[index]?.focus();
    });
  }, [open, presenceState]);

  function restoreTriggerFocus() {
    window.requestAnimationFrame(() => triggerRef.current?.focus());
  }

  function closeAndRestore() {
    onOpenChange(false);
    restoreTriggerFocus();
  }

  function openFromKeyboard(index: number) {
    pendingFocusIndexRef.current = index;
    onOpenChange(true);
  }

  function moveOptionFocus(event: React.KeyboardEvent<HTMLDivElement>) {
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    const activeIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    let nextIndex: number | null = null;
    if (event.key === "ArrowDown") nextIndex = (activeIndex + 1 + items.length) % items.length;
    if (event.key === "ArrowUp") nextIndex = (activeIndex - 1 + items.length) % items.length;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = items.length - 1;
    if (event.key === "Escape") {
      event.preventDefault();
      closeAndRestore();
      return;
    }
    if (event.key === "Tab") {
      onOpenChange(false);
      return;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    items[nextIndex]?.focus();
  }

  return <div ref={rootRef} className="podcast-detail-select">
    <button
      ref={triggerRef}
      className="podcast-detail-select-trigger"
      type="button"
      disabled={disabled}
      role="combobox"
      aria-label={label}
      aria-controls={listboxId}
      aria-expanded={open}
      aria-haspopup="listbox"
      onClick={() => onOpenChange(!open)}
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
      <AppIcon name={leadingIcon} size={16} />
      <span>{selected.label}</span>
      <AppIcon className="podcast-detail-select-chevron" name="chevron-down" size={16} />
    </button>
    {presenceIsMounted ? <div
      id={listboxId}
      className="podcast-detail-select-listbox"
      role="listbox"
      tabIndex={-1}
      data-state={presenceState}
      aria-label={label}
      onKeyDown={moveOptionFocus}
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
    </div> : null}
  </div>;
}
