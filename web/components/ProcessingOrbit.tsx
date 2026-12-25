import styles from "./processing-orbit.module.css";

export function ProcessingOrbit({ className = "" }: { className?: string }) {
  return <div data-processing-orbit className={`${styles.orbit} ${className}`} aria-hidden="true"><span /><span /><span /><span /></div>;
}
