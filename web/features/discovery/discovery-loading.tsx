import styles from "./discovery-transition.module.css";

export function DiscoveryLoading({ label, collections = false, detail = false }: { label: string; collections?: boolean; detail?: boolean }) {
  if (collections) return <div className={styles.collections} role="status" aria-label={label} data-discovery-loading="collections">
    {Array.from({ length: 4 }, (_, index) => <div className={styles.skeleton} key={index} aria-hidden="true" />)}
  </div>;
  return <div className={`${styles.panel} ${detail ? styles.detail : ""}`} role="status" data-discovery-loading="panel">{label}</div>;
}

export function HomeLoading({ label }: { label: string }) {
  return <div className={styles.homePending} role="status" aria-label={label} data-discovery-loading="home">
    <span className={styles.homeIndicator}><span className={styles.spinner} aria-hidden="true" />{label}</span>
  </div>;
}
