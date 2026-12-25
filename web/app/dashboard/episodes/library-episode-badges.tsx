import { BookOpenCheck, CircleCheckBig, Headphones, ListVideo, Sparkles } from "lucide-react";
import styles from "./library-episode-status.module.css";

type Text = (zh: string, en: string) => string;

export function LibraryReadingBadges({ read, queued, text }: { read: boolean; queued: boolean; text: Text }) {
  return <>
    {read ? <span className={styles.pill} data-episode-status="read"><BookOpenCheck size={12} aria-hidden="true" /><span className={styles.responsiveLabel}>{text("已读", "Read")}</span></span> : null}
    {queued ? <span className={styles.pill} data-episode-status="queued"><ListVideo size={12} aria-hidden="true" /><span className={styles.responsiveLabel}>{text("队列中", "In Queue")}</span></span> : null}
  </>;
}

export function LibraryListeningBadge({ started, finished, progress, text }: { started: boolean; finished: boolean; progress: number; text: Text }) {
  if (!started) return null;
  if (finished) return <span className={styles.pill} data-episode-status="listened"><CircleCheckBig size={12} aria-hidden="true" /><span className={styles.hiddenLabel}>{text("已听完", "Complete")}</span></span>;
  return <span className={styles.pill} data-episode-status="listening">
    <Headphones size={12} aria-hidden="true" />
    <span className={styles.hiddenLabel}>{text("收听进度", "Listening progress")}{` ${Math.round(progress * 100)}%`}</span>
    <span className={styles.track} aria-hidden="true"><span style={{ width: `${progress * 100}%` }} /></span>
  </span>;
}

export function LibraryReadyStatus({ ready, text }: { ready: boolean; text: Text }) {
  return ready ? <span className={styles.ready} data-episode-status="ready"><Sparkles aria-hidden="true" /><span>{text("就绪", "Ready")}</span></span> : null;
}
