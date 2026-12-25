"use client";

import { createContext, useContext, type AnchorHTMLAttributes, type ComponentType, type ReactNode } from "react";
import type { CreditBalance } from "../features/accounts/credits";

export type ShellLinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };
export type ShellImageProps = { className?: string; src: string; alt: string; width: number; height: number; priority?: boolean };
/** Signed-in hosted account; absent in the local personal mode and on iOS (DEMO menu). */
export type ShellAccount = { email: string; role: "admin" | "member"; signOut: (signal?: AbortSignal) => void | Promise<void> };
export type ShellPlatform = {
  pathname: string;
  /** The catalog resolver borrows the destination page's loading shell. */
  catalogKind?: "episode" | "podcast";
  account?: ShellAccount;
  /** Hosted guest entry (ADR 0001 游客预览): renders a sign-in chip, never a demo identity. */
  signIn?: { href: string };
  /** undefined uses Web HTTP; null is local-only; native supplies an explicit credential-free port. */
  loadCredits?: ((signal: AbortSignal) => Promise<CreditBalance | null>) | null;
  openCheckin?: () => void;
  back: () => void;
  openHotkeys: () => void;
  Link: ComponentType<ShellLinkProps>;
  Image: ComponentType<ShellImageProps>;
  acquireOverlayKeyboard?: () => { ready: Promise<void>; release(): void };
};
const Context = createContext<ShellPlatform | null>(null);
export function useOverlayKeyboard() { return useContext(Context)?.acquireOverlayKeyboard; }
export function ShellPlatformProvider({ value, children }: { value: ShellPlatform; children: ReactNode }) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useShellPlatform() {
  const value = useContext(Context);
  if (!value) throw new Error("Shell requires a platform navigation adapter");
  return value;
}
export function ShellLink(props: ShellLinkProps) {
  const { Link } = useShellPlatform();
  return <Link {...props} />;
}
export function ShellImage(props: ShellImageProps) {
  const { Image } = useShellPlatform();
  return <Image {...props} />;
}
