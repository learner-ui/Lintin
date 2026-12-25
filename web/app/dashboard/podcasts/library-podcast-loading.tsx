import styles from "./library-podcast-loading.module.css";

export function LibraryPodcastLoading({ label }: { label: string }) {
  return <div className={styles.rows} role="status" aria-label={label} data-library-loading="podcasts">
    <div aria-hidden="true" /><div aria-hidden="true" />
  </div>;
}
