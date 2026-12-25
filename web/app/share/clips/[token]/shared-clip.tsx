"use client";
import { useEffect, useState } from "react";
import { api } from "../../../../lib/api";
import { useLanguage } from "../../../../components/LanguageProvider";
import { ClipShareCard, type ShareClip } from "../../../dashboard/clips/[id]/clip-share-card";
import styles from "../../../dashboard/clips/[id]/clip-share.module.css";

export function SharedClip({ token }: { token: string }) {
  const { text } = useLanguage();
  const [data, setData] = useState<ShareClip | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    api<ShareClip>(`/api/shared/clips/${encodeURIComponent(token)}`, { signal: controller.signal }).then(value => { if (!controller.signal.aborted) setData(value); }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [token]);
  return <main className={styles.public}>{error ? <p role="alert">{text("分享链接不存在或已关闭。", "This share is unavailable or has been disabled.")}</p> : data ? <ClipShareCard clip={data} /> : <p role="status">{text("正在加载…", "Loading…")}</p>}</main>;
}
