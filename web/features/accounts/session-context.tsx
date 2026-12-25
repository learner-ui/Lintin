"use client";

/**
 * Unified local/guest/member session capability state (ADR 0001 游客预览).
 *
 * The provider resolves the hosted session once; guests keep browsing the public
 * surface instead of being pushed to the login page. Personal data requests are
 * keyed off this state, so a guest never fires them and a background 401 can
 * never evict a visitor from a public page.
 */

import { Fragment, createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { hostedMode, SESSION_EXPIRED_EVENT } from "./hosted-mode";
import { fetchSession, type SessionState, type SessionUser } from "./session";
import { sessionCapabilities } from "./session-capabilities";
import { sameSession, SessionRefresh } from "./session-refresh";
import { clearEpisodeWorkspaceCache } from "../../app/dashboard/episodes/[id]/episode-workspace-cache";
import { clearPodcastCatalogCache } from "../../app/dashboard/podcasts/[id]/podcast-catalog-cache";
import { clearPodcastDetailCache } from "../../app/dashboard/podcasts/[id]/podcast-detail-cache";
import { setRouteIntentSession } from "../navigation/web-route-intent";

export type HostedSession =
  | { mode: "loading"; user: null }
  | { mode: "guest"; user: null }
  | { mode: "member"; user: SessionUser }
  | { mode: "local"; user: null };

const SessionContext = createContext<HostedSession>(
  hostedMode ? { mode: "loading", user: null } : { mode: "local", user: null },
);

/** The shell renders immediately; only personal capabilities wait for /api/auth/me. */
export function HostedSessionProvider({ children, initial = { status: "loading" } }: { children: ReactNode; initial?: SessionState }) {
  const [state, setState] = useState<SessionState>(initial);

  useEffect(() => {
    if (!hostedMode) return;
    const checks = new SessionRefresh(
      signal => fetchSession(AbortSignal.any([signal, AbortSignal.timeout(8000)])),
      next => setState(previous => sameSession(previous, next) ? previous : next),
      error => console.error("Session check failed", error),
    );
    // A late 401 can belong to an old request. Confirm the current cookie before
    // replacing the identity and remounting the player/page subtree.
    const expire = () => { void checks.refresh(true); };
    window.addEventListener(SESSION_EXPIRED_EVENT, expire);
    const refresh = () => { void checks.refresh(); };
    refresh();
    const visible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("focus", refresh);
    window.addEventListener("online", expire);
    document.addEventListener("visibilitychange", visible);
    return () => {
      checks.dispose();
      window.removeEventListener(SESSION_EXPIRED_EVENT, expire);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", expire);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);

  const value = useMemo<HostedSession>(() => {
    if (!hostedMode) return { mode: "local", user: null };
    if (state.status === "signed-in") return { mode: "member", user: state.user };
    if (state.status === "signed-out") return { mode: "guest", user: null };
    return { mode: "loading", user: null };
  }, [state]);

  // Loading and signed-out share the same public capabilities. Preserve pending
  // guest navigation across that resolution; only a real identity change resets
  // player state and personal requests.
  const scope = value.mode === "loading" ? "guest" : value.mode;
  const identity = `${scope}:${value.user?.id ?? "none"}:${value.user?.created_at ?? ""}`;
  const cacheScope = value.user ? `${value.user.id}:${value.user.created_at}` : value.mode === "local" ? "local" : "guest";
  setRouteIntentSession({ mode: value.mode, scope: cacheScope });
  useEffect(() => () => { clearEpisodeWorkspaceCache(); clearPodcastCatalogCache(); clearPodcastDetailCache(); }, [identity]);
  return <SessionContext.Provider value={value}><Fragment key={identity}>{children}</Fragment></SessionContext.Provider>;
}

export function useHostedSession(): HostedSession {
  return useContext(SessionContext);
}

export function usePublicBrowsing(): boolean {
  return sessionCapabilities(useHostedSession().mode).publicOnly;
}

export function useMemberAccount(): SessionUser | undefined {
  const session = useHostedSession();
  return session.mode === "member" ? session.user : undefined;
}
