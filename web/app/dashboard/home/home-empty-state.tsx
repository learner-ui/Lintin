import styles from './home-empty-state.module.css';

/** Home's plain two-line empty state; it is content, not an add/import control. */
export function HomeEmptyState({ title, description, pending = false }: { title: string; description?: string; pending?: boolean }) {
  return <div className={styles.empty} data-home-empty-state="" role={pending ? 'status' : undefined}>
    <div>{title}</div>
    {description ? <div>{description}</div> : null}
  </div>;
}
