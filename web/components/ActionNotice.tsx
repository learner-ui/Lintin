"use client";

import "./action-notice.css";

import { useEffect, useState } from "react";
import { useTimedPresence } from "./use-timed-presence";

export function ActionNotice({ message, sequence = 0, success = false }: { message: string; sequence?: number; success?: boolean }) {
  const { state, isMounted, open, close } = useTimedPresence(400);
  const [visibleMessage, setVisibleMessage] = useState("");
  useEffect(() => {
    if (!message) { close(); return; }
    const frame = window.requestAnimationFrame(() => { setVisibleMessage(message); open(); });
    const timer = window.setTimeout(close, 4000);
    return () => { window.cancelAnimationFrame(frame); window.clearTimeout(timer); };
  }, [message, sequence, open, close]);
  return isMounted ? <p className="action-notice" data-state={state} role="status">{success ? <span className="action-notice-icon" aria-hidden="true"><svg viewBox="0 0 20 20" width="20" height="20"><circle cx="10" cy="10" r="8" fill="currentColor" /><path d="m6 10 3 3 5-6" fill="none" stroke="var(--surface-paper)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg></span> : null}<span>{visibleMessage}</span></p> : null;
}
