"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { LibraryConfirmationDialog } from "../../components/LibraryConfirmationDialog";
import { useLanguage } from "../../components/LanguageProvider";
import { loginUrl } from "./hosted-mode";
import { useHostedSession } from "./session-context";
import { setRouteIntentSampleChecker } from "../navigation/web-route-intent";
import type { PublicSampleCard } from "../../lib/public-view";

const Context = createContext<(target?: string) => boolean>(() => true);
type EpisodeAccess = { known: (id: number) => boolean | undefined; check: (id: number, href: string) => Promise<boolean> };
const EpisodeContext = createContext<EpisodeAccess | null>(null);

/** Same action controls for every visitor; only the ability to execute changes. */
export function MemberActionProvider({ children }: { children: ReactNode }) {
  const session = useHostedSession();
  const pathname = usePathname();
  const { text } = useLanguage();
  const [prompt, setPrompt] = useState<{ from: string; next: string } | null>(null);
  const [readError, setReadError] = useState<{ from: string; next: string } | null>(null);
  const sampleState = useRef<{ ids?: Set<number>; pending?: Promise<Set<number>>; controller?: AbortController }>({});
  const intent = useRef(0);
  const eagerGuestSamples = session.mode === "guest";
  const loadSamples = useCallback(() => {
    if (sampleState.current.ids) return Promise.resolve(sampleState.current.ids);
    if (sampleState.current.pending && !sampleState.current.controller?.signal.aborted) return sampleState.current.pending;
    const controller = new AbortController(); sampleState.current.controller = controller;
    const pending = fetch('/api/public/samples', { signal: controller.signal, cache: 'no-store' })
      .then(async response => { if (!response.ok) throw new Error('Public samples unavailable'); return await response.json() as PublicSampleCard[]; })
      .then(samples => { controller.signal.throwIfAborted(); const ids = new Set(samples.map(sample => sample.id)); sampleState.current.ids = ids; return ids; })
      .finally(() => { if (sampleState.current.pending === pending) sampleState.current.pending = undefined; });
    sampleState.current.pending = pending;
    return pending;
  }, []);
  const cancelReads = useCallback(() => { intent.current++; sampleState.current.controller?.abort(); }, []);
  useEffect(() => {
    setRouteIntentSampleChecker((id) => sampleState.current.ids?.has(id) === true);
    if (eagerGuestSamples) void loadSamples().catch(() => { /* A link retries this public read and shows an explicit error. */ });
    return () => {
      setRouteIntentSampleChecker(null);
      cancelReads();
    };
  }, [eagerGuestSamples, loadSamples, cancelReads]);
  const requireMember = useCallback((target?: string) => {
    if (session.mode === "local" || session.mode === "member") return true;
    setPrompt({ from: window.location.pathname, next: target || `${window.location.pathname}${window.location.search}` });
    return false;
  }, [session.mode]);
  const episodeAccess = useMemo<EpisodeAccess>(() => ({
    known: id => sampleState.current.ids?.has(id),
    check: async (id, href) => {
      const version = ++intent.current;
      const from = `${window.location.pathname}${window.location.search}`;
      try {
        const samples = await loadSamples();
        if (version !== intent.current || from !== `${window.location.pathname}${window.location.search}`) return false;
        if (samples.has(id)) return true;
        requireMember(href); return false;
      } catch {
        if (version === intent.current && from === `${window.location.pathname}${window.location.search}`) setReadError({ from: window.location.pathname, next: href });
        return false;
      }
    },
  }), [loadSamples, requireMember]);
  return <Context.Provider value={requireMember}><EpisodeContext.Provider value={episodeAccess}>
    {children}
    {prompt && prompt.from === pathname && <LibraryConfirmationDialog
      title={text("登录后继续", "Sign in to continue")}
      description={text("登录或注册后即可使用此功能，并保存到你的账户。", "Sign in or create an account to use this feature and save it to your account.")}
      confirmLabel={text("登录 / 注册", "Sign in / Register")}
      pendingLabel={text("正在打开…", "Opening…")}
      onClose={() => setPrompt(null)}
      onConfirm={async () => { window.location.assign(loginUrl(prompt.next)); }} />}
    {readError && readError.from === pathname && <LibraryConfirmationDialog title={text("暂时无法打开", "Unable to open")}
      description={text("无法读取节目访问状态，请检查网络后重试。", "Could not check episode access. Check your connection and retry.")}
      confirmLabel={text("重试", "Retry")} pendingLabel={text("正在打开…", "Opening…")} onClose={() => setReadError(null)}
      onConfirm={async () => { window.location.assign(readError.next); }} />}
  </EpisodeContext.Provider></Context.Provider>;
}

export const useRequireMember = () => useContext(Context);
export const useEpisodeLinkAccess = () => useContext(EpisodeContext);
