"use client";

import { useEffect, useRef } from "react";
import styles from "./podcast-catalog-footer.module.css";

export function PodcastCatalogSpinner({ size = 20, label }: { size?: number; label: string }) {
  return <svg className={styles.spinner} style={{ width: size, height: size }} viewBox="0 0 24 24" role="status" aria-label={label}>
    <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="4" opacity=".25" />
    <path fill="currentColor" opacity=".75" d="M4 12a8 8 0 0 1 8-8V0C5.373 0 0 5.373 0 12h4Z" />
  </svg>;
}

export function PodcastCatalogFooter({ hasMore, busy, error, onMore, text, manual = false, limited = false }: {
  manual?: boolean; limited?: boolean;
  hasMore: boolean; busy: boolean; error: string | null; onMore: () => Promise<void>;
  text: (zh: string, en: string) => string;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!hasMore || busy || error || manual || !anchor.current) return;
    // Podcast Detail registers window as its Scroll Chrome owner. No early prefetch margin.
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void onMore();
    });
    observer.observe(anchor.current);
    return () => observer.disconnect();
  }, [hasMore, busy, error, manual, onMore]);
  if (!hasMore && !busy && !limited) return null;
  return <div ref={anchor} className={styles.footer} data-catalog-footer="" aria-busy={busy}>
    {busy ? <PodcastCatalogSpinner label={text("加载更多节目", "Loading more episodes")} /> : null}
    {limited && !busy ? <span role="status">{text("当前来源暂未提供更多历史节目", "This source has no further accessible history")}</span> : null}
    {manual && !busy && !error ? <button type="button" onClick={() => void onMore()}>{text("继续加载", "Load more")}</button> : null}
    {error ? <div role="alert">{error} <button type="button" onClick={() => void onMore()}>{text("重试", "Retry")}</button></div> : null}
  </div>;
}
