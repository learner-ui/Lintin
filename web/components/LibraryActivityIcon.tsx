import { RefreshCcw, Search } from "lucide-react";
import styles from "./library-activity-icon.module.css";

/** The icon follows real request state, never a cosmetic timeout. */
export function LibraryActivityIcon({ kind, busy, size = 16 }: {
  kind: "refresh" | "search"; busy: boolean; size?: number;
}) {
  if (kind === "search" && busy) return <svg className={styles.spinning} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="4" opacity=".25" />
    <path fill="currentColor" opacity=".75" d="M4 12a8 8 0 0 1 8-8V0C5.373 0 0 5.373 0 12h4Z" />
  </svg>;
  const Icon = kind === "refresh" ? RefreshCcw : Search;
  return <Icon size={size} aria-hidden="true" className={busy ? styles.spinning : undefined} />;
}
