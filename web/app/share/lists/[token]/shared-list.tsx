"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "../../../../lib/api";
import { useLanguage } from "../../../../components/LanguageProvider";
import { ListIcon } from "../../../dashboard/lists/list-icon";
import styles from "./shared-list.module.css";

type Member = { id: number | string; title: string; podcast_title?: string; author?: string; episode_title?: string; image_url?: string; episode_image_url?: string; podcast_image_url?: string };
type Data = { name: string; description?: string; icon?: string; episodes: Member[]; podcasts: Member[]; clips: Member[] };
export function SharedList({ token }: { token: string }) {
  const { text } = useLanguage();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    api<Data>(`/api/shared/lists/${encodeURIComponent(token)}`, { signal: controller.signal }).then(value => { if (!controller.signal.aborted) setData(value); }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [token]);
  return <main className={styles.page}>
    <Link className={styles.brand} href="/">{text("聆听", "Lintin")}</Link>
    {error ? <p role="alert">{text("分享链接不存在或已关闭。", "This share is unavailable or has been disabled.")}</p> : !data ? <p role="status">{text("正在加载…", "Loading…")}</p> : <>
      <header><ListIcon name={data.icon} size={28} /><h1>{data.name}</h1>{data.description ? <p>{data.description}</p> : null}</header>
      {(["episodes", "podcasts", "clips"] as const).map(kind => data[kind].length ? <section key={kind} aria-label={kind}>{data[kind].map(item => {
        const image = item.episode_image_url || item.image_url || item.podcast_image_url;
        return <a className={styles.card} key={`${kind}-${item.id}`} href={`/dashboard/${kind}/${encodeURIComponent(item.id)}`}>
          {image ? <img src={image} alt="" /> : <ListIcon name={data.icon} />}
          <span><strong>{item.title}</strong><small>{item.podcast_title || item.author || item.episode_title}</small></span>
        </a>;
      })}</section> : null)}
      {!data.episodes.length && !data.podcasts.length && !data.clips.length ? <p>{text("空列表。", "Empty list.")}</p> : null}
    </>}
  </main>;
}
