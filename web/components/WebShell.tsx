"use client";

import Link from "../features/accounts/episode-link";
import Image from "next/image";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { Shell } from "./Shell";
import { ShellPlatformProvider } from "./ShellPlatform";
import { usePlayerControl } from "./PlayerProvider";
import { BetaReadOnlyContent } from "../features/beta/BetaReadOnlyContent";
import { useHostedSession } from "../features/accounts/session-context";
import { loginUrl } from "../features/accounts/hosted-mode";
import { signOut, type SessionUser } from "../features/accounts/session";

/** Next navigation and Web playback remain outside the shared product shell. */
export function WebShell({ children }: { children: ReactNode }) {
  const session = useHostedSession();
  const pathname = usePathname();
  return (session.mode !== "member" && session.mode !== "local") || pathname === "/dashboard/catalog/open"
    ? <Suspense fallback={<div className="hosted-session-pending" aria-busy="true" />}><QueryWebShell>{children}</QueryWebShell></Suspense>
    : <WebShellContent>{children}</WebShellContent>;
}

function QueryWebShell({ children }: { children: ReactNode }) {
  const params = useSearchParams();
  return <WebShellContent guestSearch={params.size ? `?${params.toString()}` : ""}>{children}</WebShellContent>;
}

function WebShellContent({ children, guestSearch = "" }: { children: ReactNode; guestSearch?: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const { openHotkeys } = usePlayerControl();
  const session = useHostedSession();
  const back = () => {
    if (pathname === "/dashboard/settings" && window.matchMedia("(max-width: 900px)").matches && new URLSearchParams(window.location.search).has("section")) {
      window.history.pushState({}, "", "/dashboard/settings");
      window.dispatchEvent(new PopStateEvent("popstate"));
      window.scrollTo(0, 0);
    } else router.back();
  };
  const user: SessionUser | null = session.mode === "member" ? session.user : null;
  const account = user ? {
    email: user.email,
    role: user.role,
    signOut: (signal?: AbortSignal) => signOut(`${window.location.pathname}${window.location.search}`, signal),
  } : undefined;
  // Guests keep browsing with a sign-in entry instead of an account or demo
  // identity; no personal request is made on their behalf (ADR 0001 游客预览).
  const publicOnly = session.mode !== "member" && session.mode !== "local";
  const signIn = publicOnly
    ? { href: loginUrl(`${pathname}${guestSearch}`) }
    : undefined;
  // Hosted builds render nothing personal until the server confirms the session,
  // so a loading visitor never sees the local DEMO identity (ADR 0001 游客预览).
  const catalogKind = pathname === "/dashboard/catalog/open" ? (new URLSearchParams(guestSearch).get("kind") === "podcast" ? "podcast" : "episode") : undefined;
  return <ShellPlatformProvider value={{ pathname, catalogKind, back, openHotkeys, Link, Image, account, signIn,
    loadCredits: publicOnly ? null : undefined }}><Shell><BetaReadOnlyContent>{children}</BetaReadOnlyContent></Shell></ShellPlatformProvider>;
}
