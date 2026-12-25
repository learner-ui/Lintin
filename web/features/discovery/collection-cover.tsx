import styles from "./collection-cover.module.css";

export function CollectionCover({ name, description, index }: {
  name: string; description?: string | null; index: number;
}) {
  return <span data-collection-cover className={`${styles.cover} ${["", styles.violet, styles.umber][index % 3]}`}>
    <strong data-collection-title className={styles.title}>{name}</strong>
    {description ? <span data-collection-description className={styles.description}>{description}</span> : null}
  </span>;
}
