"use client";

import type { ComponentType } from "react";
import type { ShellLinkProps } from "../../../../components/ShellPlatform";
import styles from "./episode-action-notice.module.css";
import { useLanguage } from "../../../../components/LanguageProvider";
import { useEffect, useState } from "react";
import { AppIcon } from "../../../../components/AppIcon";

export type EpisodeActionNoticeState = {
  id: number;
  kind: "status" | "error";
  message: string;
  description?: string;
  clipId?: string;
};

export function EpisodeActionNoticeSurface({
  Link,
  notice,
  onDismiss,
}: {
  Link: ComponentType<ShellLinkProps>;
  notice: EpisodeActionNoticeState | null;
  onDismiss: () => void;
}) {
  const { text } = useLanguage();
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (!notice || paused) return;
    const timer = window.setTimeout(onDismiss, notice.clipId || notice.kind === "error" ? 5000 : 2400);
    return () => window.clearTimeout(timer);
  }, [notice, onDismiss, paused]);

  if (!notice) return null;
  return (
    <div
      className={"episode-action-notice is-" + notice.kind + " " + (notice.clipId ? styles.clipNotice : "")}
      onPointerEnter={() => setPaused(true)} onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}
      role={notice.kind === "error" ? "alert" : "status"}
    >
      {notice.clipId ? <svg className={styles.icon} viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><circle cx="10" cy="10" r="9" fill="currentColor" /><path d="m5.8 10 2.6 2.6 5.8-6" fill="none" stroke="var(--surface-paper)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg> : <AppIcon name={notice.kind === "error" ? "info" : "check"} size={20} />}
      <div className={styles.copy}><span>{notice.message}</span>{notice.description ? <p>{notice.description}</p> : null}</div>
      {notice.clipId ? <Link className={styles.view} href={"/dashboard/clips/" + encodeURIComponent(notice.clipId)} onClick={onDismiss}>{text("查看", "View")}</Link> : null}
    </div>
  );
}
