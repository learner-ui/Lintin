"use client";

import { AppIcon } from "../../../../components/AppIcon";
import { useLanguage } from "../../../../components/LanguageProvider";
import styles from "./podcast-detail-loading.module.css";

export function PodcastDetailLoading({ error }: { error?: string | null }) {
  const { text } = useLanguage();
  return <div className={`podcast-detail-page ${styles.page}`} data-podcast-loading="metadata" aria-busy={!error}>
    <section className={`podcast-detail-hero ${styles.hero}`} aria-hidden="true">
      <div className="podcast-detail-identity">
        <div className={`podcast-detail-cover-placeholder ${styles.block}`} />
        <div className={styles.identity}>
          <span className={`${styles.block} ${styles.title}`} />
          <span className={`${styles.block} ${styles.author}`} />
        </div>
      </div>
      <div className={`${styles.block} ${styles.description}`} />
    </section>
    <div className={styles.statusArea}>
      <div className={`${styles.block} ${styles.status}`} role={error ? "alert" : "status"}>
        {error || <><AppIcon className="podcast-search-spinner" name="loader" size={16} /><span>{text("加载中…", "Loading...")}</span></>}
      </div>
    </div>
  </div>;
}

export function PodcastEpisodesLoading() {
  const { text } = useLanguage();
  return <div className={styles.rows} data-podcast-loading="episodes" aria-busy="true" role="status">
    <span className="sr-only">{text("加载节目中", "Loading episodes")}</span>
    <div className={`${styles.block} ${styles.row}`} aria-hidden="true" />
    <div className={`${styles.block} ${styles.row}`} aria-hidden="true" />
  </div>;
}
