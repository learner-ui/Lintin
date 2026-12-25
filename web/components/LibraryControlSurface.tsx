"use client";
import { useBackdropDismiss } from "./use-backdrop-dismiss";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Drawer } from "vaul";
import styles from "./library-control-surface.module.css";

type Props = {
  title: string;
  description: string;
  drawerBelow: number;
  desktopClassName: string;
  drawerClassName: string;
  onClose: () => void;
  children: (close: () => void) => ReactNode;
};

/** Shared lifecycle for library action dialogs; each feature owns its measured geometry. */
export function LibraryControlSurface(props: Props) {
  const query = `(max-width: ${props.drawerBelow - 1}px)`;
  const drawer = useSyncExternalStore(notify => {
    const media = matchMedia(query); media.addEventListener("change", notify);
    return () => media.removeEventListener("change", notify);
  }, () => matchMedia(query).matches, () => false);
  return drawer ? <DrawerSurface {...props} /> : <DialogSurface {...props} />;
}

function DrawerSurface({ title, description, drawerClassName, onClose, children }: Props) {
  const [open, setOpen] = useState(true);
  const previous = useRef<HTMLElement | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  const finished = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  function finishClose() {
    if (!alive.current || finished.current) return;
    finished.current = true;
    onClose();
  }
  function changeOpen(visible: boolean) {
    setOpen(visible);
    if (!visible && matchMedia("(prefers-reduced-motion: reduce)").matches) onClose();
  }
  const backdropDismiss = useBackdropDismiss(() => changeOpen(false), open);
  return <Drawer.Root open={open} onOpenChange={changeOpen} onAnimationEnd={visible => { if (!visible) finishClose(); }} closeThreshold={0.25} shouldScaleBackground={false}>
    <Drawer.Portal><Drawer.Overlay className={styles.overlay} {...backdropDismiss} /><Drawer.Content ref={content} className={`${styles.drawer} ${drawerClassName}`} onPointerDownOutside={event => event.preventDefault()} onAnimationEnd={event => { if (!open && event.target === event.currentTarget) finishClose(); }} onTransitionEnd={event => { if (!open && event.target === event.currentTarget && event.propertyName === "transform") finishClose(); }} onOpenAutoFocus={event => {
      event.preventDefault(); previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      content.current?.focus({ preventScroll: true });
    }} onCloseAutoFocus={event => { event.preventDefault(); if (previous.current?.isConnected) previous.current.focus(); }}>
      <Drawer.Title className="sr-only">{title}</Drawer.Title><Drawer.Description className="sr-only">{description}</Drawer.Description>
      {children(() => changeOpen(false))}
    </Drawer.Content></Drawer.Portal>
  </Drawer.Root>;
}

function DialogSurface({ title, description, desktopClassName, onClose, children }: Props) {
  const backdropDismiss = useBackdropDismiss(() => close());
  const dialog = useRef<HTMLDialogElement>(null);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (!closing) return;
    const timer = setTimeout(onClose, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 200);
    return () => clearTimeout(timer);
  }, [closing, onClose]);
  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    element?.showModal(); element?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => { element?.close(); document.body.style.overflow = overflow; if (previous?.isConnected) previous.focus(); };
  }, []);
  function close() {
    if (closing) return;
    setClosing(true);
  }
  return createPortal(<dialog ref={dialog} className={`${styles.dialog} ${desktopClassName}`} data-state={closing ? "closed" : "open"} aria-label={title} onCancel={event => { event.preventDefault(); close(); }} {...backdropDismiss}><p className="sr-only">{description}</p>{children(close)}</dialog>, document.body);
}
