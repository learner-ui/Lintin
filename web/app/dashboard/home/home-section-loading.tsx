import styles from "./home-section-loading.module.css";

export function HomeSectionLoading({ kind, label, count, rows }: { kind: "collections" | "podcasts" | "episodes"; label: string; count?: number; rows?: number }) {
  return <div className={`${styles.rail} ${styles[kind]}`} style={rows ? { gridTemplateRows: `repeat(${rows}, auto)` } : undefined} role="status" aria-label={label} data-home-skeleton={kind}>
    {Array.from({ length: count ?? (kind === "episodes" ? 6 : 5) }, (_, index) => <div className={styles.item} key={index} aria-hidden="true">
      <div className={styles.cover} />
      {kind !== "collections" ? <div className={styles.copy}><div className={styles.line} /><div className={styles.short} /></div> : null}
    </div>)}
  </div>;
}
